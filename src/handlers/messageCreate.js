import { isExempt, enforce } from '../moderation/handleMessage.js';
import { scanMessage } from '../detection/scan.js';
import { maybeAutoRespond } from '../services/autorespond.js';
import { grantXp } from '../services/levels.js';
import { licenseState } from '../licensing.js';
import { relayStaffMessage, relayUserMessage } from '../services/modmail.js';
import {
  handleChannelAutomations,
  handleSticky,
  runMessageAutomations,
} from '../automation/message.js';

export async function onMessageCreate(client, message) {
  if (message.author.bot || message.system) return;

  // Direct messages are ModMail. A DM never touches moderation: there is no
  // guild to moderate.
  if (!message.inGuild()) {
    if (!message.content && message.attachments.size === 0) return;
    await relayUserMessage(client, message).catch(() => {});
    return;
  }

  // Staff answering a ModMail conversation type in the private channel rather
  // than running /mm-reply. That has to work before anything else.
  if (client.store.findModmailByChannel(message.channelId)) {
    await relayStaffMessage(client, message).catch(() => {});
    return;
  }

  if (!message.content && message.attachments.size === 0) return;

  const config = client.store.getGuild(message.guildId);

  // Inert until the owner activates the server: no scanning, no points, no
  // auto-responders, and no case stored.
  if (!licenseState(config).active) return;

  // Public automations run first. A handled message stops here so a deleted
  // message is never also scanned.
  const handled = await runMessageAutomations(client, message, config).catch(() => false);
  if (handled) return;

  await handleChannelAutomations(client, message, config).catch(() => {});
  await handleSticky(client, message, config).catch(() => {});

  if (config.modules.spark !== false) {
    await maybeAutoRespond(message, config);
  }

  // Custom commands have their own switch (`customCommandsEnabled`) rather than
  // riding on the autoresponder module: a server may want canned answers without
  // a prefix parser watching every message.
  if (config.customCommandsEnabled) {
    const { runCustomCommand } = await import('../services/customCommands.js');
    await runCustomCommand(message, config).catch(() => null);
  }

  // The counting game. The configured channel id is the switch, and a handled
  // message stops here: a number that was deleted must not also be scanned and
  // answered.
  if (config.counting?.channelId === message.channelId) {
    const { handleCounting } = await import('../services/counting.js');
    const counted = await handleCounting(message, config).catch(() => ({ handled: false }));
    if (counted.handled) {
      client.store.touchGuild(message.guildId);
      return;
    }
  }

  // Suggestions. A collected message is deleted and reposted as an embed, so the
  // original is gone and there is nothing left to scan.
  if (config.suggestions?.channelId === message.channelId) {
    const { collectSuggestion } = await import('../services/suggestions.js');
    const collected = await collectSuggestion(message, config).catch(() => ({ collected: false }));
    if (collected.collected) return;
  }

  if (config.modules.pulse && !message.author.bot) {
    const result = grantXp(client.store, message.guildId, message.author.id);
    if (result.leveledUp) {
      message.channel
        .send({ content: `🎉 <@${message.author.id}> reached level **${result.level}**!`, allowedMentions: { users: [message.author.id] } })
        .catch(() => {});

      // The role ladder is the part people actually care about: a level that
      // grants nothing is a number. A failure here must not swallow the
      // announcement above, so it is reported separately and quietly.
      if (config.levels?.enabled !== false && config.levels?.roles?.length) {
        const member =
          message.member ?? (await message.guild.members.fetch(message.author.id).catch(() => null));
        if (member) {
          const { applyLevelRoles } = await import('../services/levels.js');
          const applied = await applyLevelRoles(member, config, result.level).catch(() => null);
          if (applied?.errors?.length) {
            const { error: logError } = await import('../util/log.js');
            logError(
              `Level roles failed in ${message.guildId} for ${message.author.id}`,
              applied.errors.map((entry) => entry.message).join('; '),
            );
          }
        }
      }
    }
  }

  if (!config.enabled || config.modules.shield === false) return;

  const member =
    message.member ?? (await message.guild.members.fetch(message.author.id).catch(() => null));
  if (!member) return;

  if (isExempt(message, member, config)) return;

  const raid = client.raid.record(message);
  const findings = scanMessage(message, { config, raid });
  if (!findings.length) return;

  await enforce({ client, message, member, findings, config });
}
