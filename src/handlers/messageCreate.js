import { isExempt, enforce } from '../moderation/handleMessage.js';
import { scanMessage } from '../detection/scan.js';
import { maybeAutoRespond } from '../services/autorespond.js';
import { grantXp } from '../services/levels.js';
import { licenseState } from '../licensing.js';

export async function onMessageCreate(client, message) {
  if (!message.inGuild() || message.author.bot || message.system) return;
  if (!message.content && message.attachments.size === 0) return;

  const config = client.store.getGuild(message.guildId);

  // Inert until the owner activates the server: no scanning, no points, no
  // auto-responders, and no case stored.
  if (!licenseState(config).active) return;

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
