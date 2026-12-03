import { scanName } from '../detection/username.js';
import { enforceUsername } from '../moderation/usernameEnforce.js';
import { licenseState } from '../licensing.js';

export async function onGuildMemberUpdate(client, oldMember, newMember) {
  if (oldMember.nickname === newMember.nickname) return;
  if (!newMember.nickname) return;

  const guild = newMember.guild;
  const config = client.store.getGuild(guild.id);
  if (!licenseState(config).active) return;
  const filter = config.usernameFilter;
  if (!filter.enabled) return;

  const scan = scanName(newMember.nickname, filter);
  if (scan.score < (filter.threshold ?? 3)) return;

  await enforceUsername({ client, guild, member: newMember, scan, config, mode: 'nickname' });
}
