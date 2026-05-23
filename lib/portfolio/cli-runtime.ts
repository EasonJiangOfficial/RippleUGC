/**
 * Portfolio CLI runtime helpers — pure, side-effect-free utilities used by
 * `worker/portfolio.ts` to drive the headless Claude Code CLI.
 *
 * Lives outside the worker module so it can be unit-tested without booting
 * BullMQ or the cron schedule. Two responsibilities:
 *
 *   1. {@link resolveCliTimeoutMs} — read + sanitize CLAUDE_CLI_TIMEOUT_MS,
 *      clamping out-of-range values back to the 25-minute default and logging
 *      a WARN through the supplied logger.
 *   2. {@link createCliHeartbeat} — periodic "still working" log emitter so
 *      the admin/creator UI sees activity during the legitimate 10-15 minute
 *      silent generation window. `touch()` resets the silence clock the
 *      moment any stdout/stderr chunk arrives; `stop()` clears the timer.
 */

/** Default Claude CLI timeout — 25 minutes. */
export const DEFAULT_CLI_TIMEOUT_MS = 25 * 60 * 1000;
/** Lower bound for a configured timeout — 60 seconds. */
export const MIN_CLI_TIMEOUT_MS = 60 * 1000;
/** Upper bound for a configured timeout — 60 minutes. */
export const MAX_CLI_TIMEOUT_MS = 60 * 60 * 1000;
/** Default cadence for the "still working" heartbeat — 60 seconds. */
export const DEFAULT_HEARTBEAT_INTERVAL_MS = 60 * 1000;

/** Minimal logger surface required by these helpers — matches `JobLogger`. */
export interface CliRuntimeLogger {
  info: (message: string) => void;
  warn: (message: string) => void;
}

/**
 * Resolve the effective Claude CLI timeout from the supplied env. Reads
 * `CLAUDE_CLI_TIMEOUT_MS` and clamps invalid or out-of-range values back to
 * {@link DEFAULT_CLI_TIMEOUT_MS}, logging a WARN through `logger` so the
 * operator notices a misconfiguration in the live job feed.
 *
 * Sanitization rules:
 *   - missing / empty / non-numeric → default (no warn — common case)
 *   - finite number < {@link MIN_CLI_TIMEOUT_MS} → default + WARN
 *   - finite number > {@link MAX_CLI_TIMEOUT_MS} → default + WARN
 *   - otherwise → the parsed integer milliseconds
 */
export function resolveCliTimeoutMs(
  env: Readonly<Record<string, string | undefined>>,
  logger?: CliRuntimeLogger,
): number {
  const raw = env.CLAUDE_CLI_TIMEOUT_MS;
  if (raw === undefined || raw === null) return DEFAULT_CLI_TIMEOUT_MS;
  const trimmed = String(raw).trim();
  if (trimmed.length === 0) return DEFAULT_CLI_TIMEOUT_MS;
  // Number() accepts both "1500000" and "1.5e6"; reject NaN explicitly.
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) {
    logger?.warn(
      `CLAUDE_CLI_TIMEOUT_MS="${trimmed}" is not a number — falling back to ${DEFAULT_CLI_TIMEOUT_MS}ms`,
    );
    return DEFAULT_CLI_TIMEOUT_MS;
  }
  // Drop any fractional part so callers can rely on integer ms.
  const ms = Math.floor(parsed);
  if (ms < MIN_CLI_TIMEOUT_MS) {
    logger?.warn(
      `CLAUDE_CLI_TIMEOUT_MS=${ms}ms is below the ${MIN_CLI_TIMEOUT_MS}ms floor — falling back to ${DEFAULT_CLI_TIMEOUT_MS}ms`,
    );
    return DEFAULT_CLI_TIMEOUT_MS;
  }
  if (ms > MAX_CLI_TIMEOUT_MS) {
    logger?.warn(
      `CLAUDE_CLI_TIMEOUT_MS=${ms}ms is above the ${MAX_CLI_TIMEOUT_MS}ms ceiling — falling back to ${DEFAULT_CLI_TIMEOUT_MS}ms`,
    );
    return DEFAULT_CLI_TIMEOUT_MS;
  }
  return ms;
}

/** Human-friendly compact duration like "25m" or "2m 30s". */
export function formatTimeoutShort(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes === 0) return `${seconds}s`;
  if (seconds === 0) return `${minutes}m`;
  return `${minutes}m ${seconds}s`;
}

/**
 * Format an elapsed duration for the heartbeat message — always renders as
 * "Nm Xs" so the operator can read "still working" at a glance even when the
 * minutes count is 0.
 */
function formatElapsed(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}m ${seconds}s`;
}

/** Public handle returned by {@link createCliHeartbeat}. */
export interface CliHeartbeat {
  /** Mark "we just saw output" — resets the silence clock. */
  touch: () => void;
  /** Stop the heartbeat timer permanently. Idempotent. */
  stop: () => void;
}

/** Options for {@link createCliHeartbeat}. */
export interface CliHeartbeatOptions {
  /** Logger used to emit the periodic INFO row. */
  logger: CliRuntimeLogger;
  /** Cadence in ms — defaults to {@link DEFAULT_HEARTBEAT_INTERVAL_MS}. */
  intervalMs?: number;
  /** Now-provider override (defaults to `Date.now`) — test seam. */
  now?: () => number;
  /**
   * setInterval/clearInterval override — test seam. Both must be supplied
   * together or both omitted. Defaults to the global timers.
   */
  setInterval?: typeof setInterval;
  clearInterval?: typeof clearInterval;
}

/**
 * Create a "still working" heartbeat for a long-running child process.
 *
 * Behaviour:
 *   - Logs `"claude still working — Nm Xs elapsed"` at INFO level every
 *     `intervalMs` *while no `touch()` has been called within the last
 *     `intervalMs`*. The elapsed clock counts from heartbeat creation.
 *   - The moment `touch()` is called, the silence window is reset; the next
 *     heartbeat will only fire if another full `intervalMs` of silence passes.
 *   - `stop()` is idempotent — safe to call from both the close handler and a
 *     `finally` block.
 *
 * The heartbeat output is its own log line (`logger.info`); callers must NOT
 * append it to a stdout/stderr buffer.
 */
export function createCliHeartbeat(options: CliHeartbeatOptions): CliHeartbeat {
  const intervalMs = options.intervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS;
  const now = options.now ?? Date.now;
  const setIv = options.setInterval ?? setInterval;
  const clearIv = options.clearInterval ?? clearInterval;
  const startedAt = now();
  // The last time we saw activity — initialised to "now" so the first
  // heartbeat fires exactly `intervalMs` from creation if no output arrives.
  let lastTouchAt = startedAt;
  let stopped = false;

  const timer = setIv(() => {
    if (stopped) return;
    const t = now();
    if (t - lastTouchAt < intervalMs) {
      // Output arrived during this tick — quiet window not reached yet.
      return;
    }
    options.logger.info(
      `claude still working — ${formatElapsed(t - startedAt)} elapsed`,
    );
  }, intervalMs);
  // Don't keep the event loop alive just for the heartbeat — same trick
  // job-log.ts uses for its periodic flush.
  if (typeof (timer as { unref?: () => void }).unref === "function") {
    (timer as { unref: () => void }).unref();
  }

  return {
    touch: () => {
      if (stopped) return;
      lastTouchAt = now();
    },
    stop: () => {
      if (stopped) return;
      stopped = true;
      clearIv(timer);
    },
  };
}
