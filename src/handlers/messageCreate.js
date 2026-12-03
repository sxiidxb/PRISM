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

  if (config.modules.pulse && !message.author.bot) {
    const result = grantXp(client.store, message.guildId, message.author.id);
    if (result.leveledUp) {
      message.channel
        .send({ content: `🎉 <@${message.author.id}> reached level **${result.level}**!`, allowedMentions: { users: [message.author.id] } })
        .catch(() => {});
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
