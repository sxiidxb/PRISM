/**
 * Decide what happens to a member.
 *
 * The ladder the owner asked for, in one place:
 *
 *   1. CSAM (codewords like "cheese pizza") and NSFW spam are a straight ban.
 *      This is a floor, not a setting: the dashboard cannot lower it.
 *   2. Anything else uses the per-severity action from the dashboard.
 *   3. On the third case inside a week ("more than 2 times"), the account is
 *      escalated:
 *        - an account younger than `newAccountDays` (2-3 months) is kicked,
 *          unless its profile looks unused (no picture, no banner, a random
 *          handle), in which case it is banned outright
 *        - an older account gets a long timeout
 *
 * Nothing here calls Discord. It only returns a decision, so it can be tested
 * without a live guild.
 */
import { checkProfile } from '../util/profile.js';

const VALID = new Set(['none', 'delete', 'warn', 'timeout', 'kick', 'ban']);
const TIMEOUT_CAPABLE = new Set(['timeout', 'kick', 'ban']);

/** Categories that are never downgraded by configuration. */
const ALWAYS_BAN = new Set(['csam']);

/**
 * @param {object} input
 * @param {'critical'|'high'|'medium'|'low'} input.severity
 * @param {string} [input.category]      the rule category, e.g. 'csam', 'nsfw'
 * @param {number} input.strikes        prior cases for this member in the window
 * @param {number} input.accountAgeDays
 * @param {{ bare: boolean, reasons: string[] }} [input.profile]
 * @param {object} input.config         the guild config
 */
export function resolvePenalty({ severity, category = null, strikes, accountAgeDays, profile = null, config }) {
  const escalation = config.escalation ?? {};
  const nextStrike = strikes + 1;

  // --- 1. The floor. Suspected CSAM is always a ban, whatever the form says.
  if (ALWAYS_BAN.has(category)) {
    return {
      action: 'ban',
      minutes: 0,
      escalated: false,
      strikes: nextStrike,
      reason: 'csam-floor',
    };
  }

  const baseAction = VALID.has(config.actions?.[severity]) ? config.actions[severity] : 'delete';
  const baseMinutes = config.timeoutMinutes?.[severity] ?? 60;

  // A rule the dashboard already settles as a ban needs no ladder. This is how
  // NSFW spam lands: severity high, action ban.
  if (baseAction === 'ban' || baseAction === 'none') {
    return { action: baseAction, minutes: 0, escalated: false, strikes: nextStrike, reason: 'base' };
  }

  const threshold = Math.max(2, escalation.threshold ?? 3);
  const shouldEscalate =
    escalation.enabled !== false && nextStrike >= threshold && baseAction !== 'warn' && baseAction !== 'delete';

  if (!shouldEscalate) {
    return {
      action: baseAction,
      minutes: baseAction === 'timeout' ? baseMinutes : 0,
      escalated: false,
      strikes: nextStrike,
      reason: 'base',
    };
  }

  // --- 3. Repeat offence inside the window.
  if (accountAgeDays < (escalation.newAccountDays ?? 90)) {
    // A brand-new account is kicked. A brand-new account that also has no
    // picture and no banner has the shape of a throwaway, so it is banned.
    const bare = profile?.bare ?? false;
    const chosen = bare ? (escalation.bareProfileAction ?? 'ban') : (escalation.newAccountAction ?? 'kick');
    const action = TIMEOUT_CAPABLE.has(chosen) ? chosen : 'kick';
    return {
      action,
      minutes: action === 'timeout' ? (escalation.veteranTimeoutMinutes ?? 10080) : 0,
      escalated: true,
      strikes: nextStrike,
      reason: bare ? 'young-and-bare' : 'young-account',
      profileReasons: profile?.reasons ?? [],
    };
  }

  const chosen = escalation.veteranAction ?? 'timeout';
  const action = TIMEOUT_CAPABLE.has(chosen) ? chosen : 'timeout';
  return {
    action,
    minutes: action === 'timeout' ? (escalation.veteranTimeoutMinutes ?? 10080) : 0,
    escalated: true,
    strikes: nextStrike,
    reason: 'older-account',
  };
}

/** Exposed for the dashboard preview, so the ladder can be explained in words. */
export function describeLadder(config) {
  const e = config.escalation ?? {};
  const profile = checkProfile(null);
  return {
    threshold: Math.max(2, e.threshold ?? 3),
    windowDays: e.windowDays ?? 7,
    newAccountDays: e.newAccountDays ?? 90,
    profile,
  };
}
