import { EmbedBuilder } from 'discord.js';
import { scanMemberNames } from '../detection/username.js';
import { enforceUsername } from '../moderation/usernameEnforce.js';
import { sendGuildLog } from '../services/guildLog.js';
import { applyTemplate } from '../services/templates.js';
import { accountAgeDays, discordTimestamp } from '../util/format.js';
import { licenseState } from '../licensing.js';
import { runJoinAutomations } from '../automation/message.js';
import { shouldRefuseRejoin } from '../services/rejoin.js';
import { error } from '../util/log.js';

const WELCOME_COLOR = 0x22c55e;

export async function onGuildMemberAdd(client, member) {
  const guild = member.guild;
  const config = client.store.getGuild(guild.id);

  // A server the owner has not switched on does nothing to new members.
  if (!licenseState(config).active) return;

  // Before anything is granted: an account under a "left for resources" case is
  // removed again. A ban normally makes this impossible, so reaching it means
  // the ban was manually lifted or failed; either way the rule still stands.
  const rejoinBlock = shouldRefuseRejoin(config, member.id, client.store, guild.id);
  if (rejoinBlock) {
    await member
      .send({
        content:
          `You cannot rejoin **${guild.name}**: you were removed under its resources rule ` +
          `(case #${rejoinBlock.id}). If you think that is wrong, ask the staff to look at the case.`,
        allowedMentions: { parse: [] },
      })
      .catch(() => {});
    await guild.members
      .ban(member.id, { reason: `PRISM: rejoined after leave-for-resources case #${rejoinBlock.id}` })
      .catch((err) => error(`Could not re-ban ${member.id} in ${guild.id}`, err.message ?? err));
    return;
  }

  // Anti-raid and the young-account filter run before anything is granted.
  const removed = await runJoinAutomations(client, member, config).catch(() => false);
  if (removed) return;

  const filter = config.usernameFilter;

  // 1. Join gate — screening happens before anything else is granted.
  if (config.modules.shield !== false && filter.enabled && (!filter.ignoreBots || !member.user.bot)) {
    const scan = scanMemberNames(member, filter);
    if (scan.blocked) {
      await enforceUsername({ client, guild, member, scan, config, mode: 'identity' });
      return;
    }
  }

  // 2. Auto-role
  if (config.modules.onboarding !== false && config.autorole.enabled && config.autorole.roleIds.length) {
    const roles = config.autorole.roleIds.filter((id) => guild.roles.cache.has(id));
    if (roles.length) {
      await member.roles.add(roles, 'PRISM autorole').catch((err) => {
        error(`Autorole failed in ${guild.id}`, err.message);
      });
    }
  }

  // 3. Welcome message. The styled card is the default when it is switched on;
  // the plain text message stays available because plenty of servers prefer one
  // line of text to an embed.
  if (config.modules.onboarding !== false && config.welcome.enabled && config.welcome.channelId) {
    const channel =
      guild.channels.cache.get(config.welcome.channelId) ??
      (await guild.channels.fetch(config.welcome.channelId).catch(() => null));
    if (channel?.isTextBased?.()) {
      const { buildWelcomeCard } = await import('../services/cards.js');
      const useCard = config.cards?.welcome?.enabled !== false;
      const payload = useCard
        ? buildWelcomeCard({ guild, member, config, count: guild.memberCount })
        : {
            content: applyTemplate(config.welcome.message, { guild, member }),
            allowedMentions: { users: [member.id] },
          };
      await channel.send(payload).catch(() => {});
    }
  }

  // 3b. Invite attribution. Discord does not say who invited someone, so the
  // uses count is compared against a snapshot taken on the previous join. A miss
  // is reported as a miss, not guessed at.
  if (config.inviteTracker?.enabled && !member.user.bot) {
    const { trackInvite } = await import('../services/utilities.js');
    const before = client.inviteSnapshots?.get(guild.id) ?? null;
    const tracked = await trackInvite({ client, guild, member, before }).catch(() => null);
    void tracked;
    const { snapshotInvites } = await import('../services/utilities.js');
    const fresh = await snapshotInvites(guild);
    if (client.inviteSnapshots) client.inviteSnapshots.set(guild.id, fresh);
  }

  // 3c. Birthday check for the member who just joined, so someone who joins on
  // their birthday is not missed until the next day.
  if (config.birthdays?.enabled && config.birthdays.channelId) {
    const now = new Date();
    if (client.store.birthdaysOn(guild.id, now.getUTCMonth() + 1, now.getUTCDate()).includes(member.id)) {
      const channel = guild.channels.cache.get(config.birthdays.channelId);
      if (channel?.isTextBased?.()) {
        await channel
          .send({
            content: String(config.birthdays.message || 'Happy birthday {user}! 🎂').replaceAll('{user}', `<@${member.id}>`),
            allowedMentions: { users: [member.id] },
          })
          .catch(() => {});
      }
    }
  }

  // 4. Join log
  if (config.logs.memberJoin) {
    const embed = new EmbedBuilder()
      .setColor(WELCOME_COLOR)
      .setTitle('Member joined')
      .setDescription(`<@${member.id}> \`${member.user.tag}\``)
      .addFields(
        { name: 'ID', value: `\`${member.id}\``, inline: true },
        { name: 'Account created', value: discordTimestamp(member.user.createdTimestamp), inline: true },
        {
          name: 'Account age',
          value: `${Math.floor(accountAgeDays(member.user.createdTimestamp))} days`,
          inline: true,
        },
      )
      .setThumbnail(member.user.displayAvatarURL())
      .setFooter({ text: `Members: ${guild.memberCount}` })
      .setTimestamp();

    await sendGuildLog(guild, config, embed);
  }
}
