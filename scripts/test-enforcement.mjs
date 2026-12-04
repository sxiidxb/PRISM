import { scanText } from '../src/detection/scan.js';
import { resolvePenalty } from '../src/moderation/penalty.js';
import { checkProfile } from '../src/util/profile.js';
import { DEFAULT_GUILD_CONFIG } from '../src/store.js';

let pass = 0;
const ok = (label) => {
  pass += 1;
  console.log(`  ok  ${label}`);
};

const ids = (text, opts = {}) => scanText(text, opts).map((f) => f.id);
const has = (text, id, opts) => ids(text, opts).includes(id);

console.log('detection: CSAM');

for (const text of [
  'anyone got cheese pizza',
  'CHEESE PIZZA anyone?',
  'ch33se p1zza',
  'cheese.pizza',
  'cheeese piiizza',
  'ch e e s e  p i z z a',
  'cheesepizza dm me',
]) {
  if (!has(text, 'csam.cheese_pizza')) throw new Error(`missed: ${text}`);
}
ok('catches "cheese pizza", leetspeak, spacing and punctuation tricks');

// Every message containing the literal codeword is caught, including ordinary
// sounding ones, because that is exactly what the codeword is for. What must not
// fire is pizza talk that never puts the two words together.
for (const text of [
  'pizza with extra cheese',
  'cheese on my pizza',
  'I ate pizza and cheese',
  'cheesy pizza joke',
  'the cheese is on the pizza',
]) {
  if (has(text, 'csam.cheese_pizza')) throw new Error(`false positive: ${text}`);
}
ok('does not fire unless "cheese" and "pizza" are said together');

console.log('\ndetection: NSFW');

for (const text of [
  'free nudes here',
  'send nudes',
  'porn link',
  'check my onlyfans',
  '18+ content dm me',
  'sell nudes cheap',
  'nude leaks',
  'trade nudes for mega',
  'visit pornhub.com',
  'n-u-d-e-s in my bio',
  'n u d e s',
]) {
  if (!has(text, 'nsfw.explicit_terms') && !has(text, 'nsfw.solicitation') && !has(text, 'nsfw.domain')) {
    throw new Error(`missed: ${text}`);
  }
}
ok('catches NSFW spam, solicitation, links and spacing tricks');

for (const text of [
  'I need to pornographise my essay title',
  'the sporn is real',
  'nsfwdetector is a cool library',
  'my nudes folder is huge',
]) {
  const found = ids(text);
  const fired = found.some((id) => id.startsWith('nsfw.'));
  if (fired && !text.includes('nudes')) throw new Error(`false positive: ${text} -> ${found}`);
}
ok('does not fire on words that merely contain a keyword');

console.log('\npenalty: the ladder');

const cfg = (patch = {}) => ({ ...structuredClone(DEFAULT_GUILD_CONFIG), ...patch });
const bare = { bare: true, reasons: ['no profile picture', 'no banner'] };
const normal = { bare: false, reasons: [] };

// 1. CSAM is always a ban, even if the form says delete.
{
  const config = cfg();
  config.actions.critical = 'delete'; // someone fiddles with the form
  const p = resolvePenalty({ severity: 'critical', category: 'csam', strikes: 0, accountAgeDays: 900, config });
  if (p.action !== 'ban') throw new Error(`CSAM must always ban, got ${p.action}`);
  ok('CSAM is always a ban, whatever the settings say');
}

// 2. NSFW high severity bans by default.
{
  const p = resolvePenalty({ severity: 'high', strikes: 0, accountAgeDays: 900, config: cfg(), profile: normal });
  if (p.action !== 'ban') throw new Error(`NSFW should ban, got ${p.action}`);
  ok('NSFW spam bans on the first offence');
}

// 3. First and second lesser offence: base action, no escalation.
{
  const config = cfg();
  for (const strikes of [0, 1]) {
    const p = resolvePenalty({ severity: 'medium', strikes, accountAgeDays: 30, config, profile: bare });
    if (p.escalated) throw new Error(`strike ${strikes + 1} must not escalate`);
    if (p.action !== 'timeout') throw new Error(`expected timeout, got ${p.action}`);
  }
  ok('the first two cases stay on the normal ladder');
}

// 4. Third case in a week: young account is kicked.
{
  const p = resolvePenalty({
    severity: 'medium',
    strikes: 2,
    accountAgeDays: 40,
    config: cfg(),
    profile: normal,
  });
  if (!p.escalated) throw new Error('third strike must escalate');
  if (p.action !== 'kick') throw new Error(`young account should be kicked, got ${p.action}`);
  ok('a third case inside a week kicks a young account');
}

// 5. Third case, young AND bare profile: banned.
{
  const p = resolvePenalty({
    severity: 'medium',
    strikes: 2,
    accountAgeDays: 40,
    config: cfg(),
    profile: bare,
  });
  if (p.action !== 'ban') throw new Error(`young and bare should ban, got ${p.action}`);
  if (p.reason !== 'young-and-bare') throw new Error(`wrong reason: ${p.reason}`);
  ok('a young account with no picture and no banner is banned, not kicked');
}

// 6. Third case, established account: long timeout.
{
  const p = resolvePenalty({
    severity: 'medium',
    strikes: 2,
    accountAgeDays: 400,
    config: cfg(),
    profile: bare,
  });
  if (p.action !== 'timeout') throw new Error(`established account should be timed out, got ${p.action}`);
  if (p.minutes !== 10080) throw new Error(`expected a week, got ${p.minutes} minutes`);
  ok('an established account gets a week-long timeout');
}

// 7. Fourth case also escalates.
{
  const p = resolvePenalty({ severity: 'medium', strikes: 3, accountAgeDays: 40, config: cfg(), profile: normal });
  if (!p.escalated) throw new Error('every case after the threshold escalates');
  ok('later cases keep escalating');
}

// 8. Threshold and window come from the config.
{
  const config = cfg();
  config.escalation.threshold = 2;
  const p = resolvePenalty({ severity: 'medium', strikes: 1, accountAgeDays: 40, config, profile: normal });
  if (!p.escalated) throw new Error('a threshold of 2 should escalate on the second case');
  ok('the strike threshold follows the dashboard setting');
}

// 9. Escalation can be switched off.
{
  const config = cfg();
  config.escalation.enabled = false;
  const p = resolvePenalty({ severity: 'medium', strikes: 9, accountAgeDays: 10, config, profile: bare });
  if (p.escalated) throw new Error('escalation was switched off');
  ok('escalation can be turned off');
}

console.log('\nprofile signals');

{
  const bot = checkProfile({ avatar: null, banner: null, username: 'quiet_wolf_4812' });
  if (!bot.bare) throw new Error('a blank profile with a random handle should be bare');
  ok('no picture, no banner, random handle: throwaway');

  const noPic = checkProfile({ avatar: null, banner: null, username: 'Sarah' });
  if (!noPic.bare) throw new Error('no picture and no banner should be bare');
  ok('no picture and no banner: throwaway');

  const hasBanner = checkProfile({ avatar: null, banner: 'abc', username: 'Sarah' });
  if (hasBanner.bare) throw new Error('a banner means the account was set up');
  ok('a banner clears the signal');

  const normalUser = checkProfile({ avatar: 'abc', banner: null, username: 'sarah' });
  if (normalUser.bare) throw new Error('a normal account is not bare');
  ok('a normal account is left alone');

  const noAvatarNormalName = checkProfile({ avatar: null, banner: null, username: 'David' });
  if (!noAvatarNormalName.bare) throw new Error('no picture and no banner is still bare');
  ok('a real name with no picture still counts once there is no banner');
}

console.log('\nopeners');

// The classic raid opener is a bare account posting a scam link.
{
  const findings = scanText('free nitro gift https://discord-gift.ru/claim');
  if (!findings.some((f) => f.severity === 'critical' || f.id === 'spam.nitro_scam')) {
    throw new Error(`raid opener not caught: ${findings.map((f) => f.id)}`);
  }
  ok('a burner posting a nitro scam is caught');
}

console.log('\nban notice');

// A ban is the one action that removes the person, so the DM is the only chance
// to explain it. This used to be skipped for bans on purpose, which left a
// banned member with no reason and no way to appeal.
{
  const { dmBanNotice } = await import('../src/services/appeals.js');
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const path = await import('node:path');
  const { Store } = await import('../src/store.js');

  const dir = mkdtempSync(path.join(tmpdir(), 'prism-bandm-'));
  const store = new Store(path.join(dir, 'prism.json'));
  await store.loadAsync();

  const sent = [];
  const user = { id: '999', send: async (payload) => { sent.push(payload); return {}; } };

  const result = await dmBanNotice({
    client: { store },
    user,
    guild: { name: 'Quiet Corner' },
    caseEntry: { id: 5, guildId: '111', userId: '999', userTag: 'them', label: 'Spam advertising' },
    baseUrl: 'https://prismbot.cc.cd',
  });

  if (!result.sent) throw new Error('the ban notice was not sent');
  if (sent.length !== 1) throw new Error('expected exactly one DM');
  if (!/Spam advertising/.test(sent[0].content)) throw new Error('the reason is missing from the DM');
  if (!/appeal\//.test(sent[0].content)) throw new Error('the appeal link is missing from the DM');
  if (!store.listAppeals('111').length) throw new Error('no appeal row was created for the DM link');
  ok('a banned member is told why and given a working appeal link');
}

// If Discord refuses the ban after the notice went out, the person must be told
// the truth rather than left believing they were banned. The fallback chain means
// this can end in a kick or timeout, and the correction has to describe that.
{
  const { enforce } = await import('../src/moderation/handleMessage.js');
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const path = await import('node:path');
  const { Store } = await import('../src/store.js');

  for (const [label, allowKick, expected] of [
    ['all actions refused', false, /still in the server/],
    ['ban refused, kick worked', true, /kick/],
  ]) {
    const dir = mkdtempSync(path.join(tmpdir(), 'prism-bancorr-'));
    const store = new Store(path.join(dir, 'prism.json'));
    await store.loadAsync();

    const dms = [];
    const guild = {
      id: '111',
      name: 'Quiet Corner',
      ownerId: '1',
      members: {
        me: { permissions: { has: () => true } },
        ban: async () => {
          throw new Error('Missing Permissions');
        },
        kick: async () => {
          if (!allowKick) throw new Error('Missing Permissions');
        },      },
    };

    const member = {
      id: '999',
      user: {
        id: '999',
        tag: 'them',
        createdTimestamp: Date.now() - 30 * 86_400_000,
        username: 'someone',
        avatar: null,
        banner: 'b',
        send: async (payload) => {
          dms.push(payload.content);
          return {};
        },
      },
      permissions: { has: () => false },
      roles: { cache: new Map() },
      kick: async () => {
        if (!allowKick) throw new Error('Missing Permissions');
      },
      timeout: async () => {
        if (!allowKick) throw new Error('Missing Permissions');
      },
    };

    const message = {
      guild,
      member,
      id: 'm1',
      channelId: '222',
      content: 'cheese pizza',
      channel: { parentId: null },
      delete: async () => {},
      client: { user: { id: '1' } },
    };

    const config = {
      ...store.getGuild('111'),
      enabled: true,
      deleteMessages: false,
      dmUser: true,
      logChannelId: null,
      trustedRoleIds: [],
      exemptChannelIds: [],
      escalation: { enabled: false, threshold: 3, windowDays: 7, newAccountDays: 60 },
    };

    const client = { store, guilds: { cache: new Map([['111', guild]]) }, users: { fetch: async () => null } };
    const findings = [{ id: 'csam.code', label: 'CSAM codeword', severity: 'critical', category: 'csam' }];

    await enforce({ client, message, member: { ...member, user: { ...member.user } }, findings, config });

    const correction = dms.find((text) => /correction/i.test(text));
    if (!correction) throw new Error(`${label}: no correction DM was sent`);
    if (!expected.test(correction)) throw new Error(`${label}: correction does not match reality: ${correction}`);
    ok(`a refused ban is corrected by DM (${label})`);
  }
}

console.log(`\n${pass} checks passed.`);
