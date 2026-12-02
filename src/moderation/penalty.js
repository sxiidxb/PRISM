/**
 * Decide what happens to a member.
 *
 * Base action comes from per-severity config. Repeat offenders inside the
 * strike window escalate:
 *   - accounts younger than `newAccountDays` get kicked (default) or banned
 *   - older accounts get a long timeout (default) or a ban
 *
 * This is the "more than 2 times in a week" behaviour, made configurable.
 */

const TIMEOUT_CAPABLE = new Set(['timeout', 'kick', 'ban']);

export function resolvePenalty({ severity, strikes, accountAgeDays, config }) {
  const baseAction = config.actions?.[severity] ?? 'delete';
  const baseMinutes = config.timeoutMinutes?.[severity] ?? 60;
  const escalation = config.escalation ?? {};

  const nextStrike = strikes + 1;
  const shouldEscalate =
    escalation.enabled !== false &&
    severity !== 'critical' &&
    baseAction !== 'ban' &&
    baseAction !== 'none' &&
    nextStrike >= (escalation.threshold ?? 3);

  if (!shouldEscalate) {
    return {
      action: baseAction,
      minutes: baseAction === 'timeout' ? baseMinutes : 0,
      escalated: false,
      strikes: nextStrike,
    };
  }

  if (accountAgeDays < (escalation.newAccountDays ?? 90)) {
    const action = escalation.newAccountAction ?? 'kick';
    return {
      action: TIMEOUT_CAPABLE.has(action) ? action : 'kick',
      minutes: action === 'timeout' ? escalation.veteranTimeoutMinutes ?? 10080 : 0,
      escalated: true,
      strikes: nextStrike,
    };
  }

  const action = escalation.veteranAction ?? 'timeout';
  return {
    action: TIMEOUT_CAPABLE.has(action) ? action : 'timeout',
    minutes: action === 'timeout' ? escalation.veteranTimeoutMinutes ?? 10080 : 0,
    escalated: true,
    strikes: nextStrike,
  };
}
