/**
 * Detect Meta/session-invalidated publish failures in post activity logs.
 */
export interface PostLogLike {
  level: string;
  message: string;
}

const SESSION_INVALIDATED =
  /session has been invalidated|Error validating access token/i;

export function isSessionInvalidatedMessage(message: string): boolean {
  return SESSION_INVALIDATED.test(message);
}

export function postNeedsAccountReconnect(logs: readonly PostLogLike[]): boolean {
  return logs.some((l) => l.level === "ERROR" && isSessionInvalidatedMessage(l.message));
}

/** Platforms mentioned in recovery logs for a session-invalidated failure. */
export function reconnectPlatformsFromLogs(logs: readonly PostLogLike[]): string[] {
  const platforms = new Set<string>();
  for (const log of logs) {
    if (!isSessionInvalidatedMessage(log.message)) continue;
    const match = log.message.match(/Recovered stuck ([A-Z]+)/);
    if (match) platforms.add(match[1].toLowerCase());
  }
  return [...platforms];
}
