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
 * Decimal-milliseconds regex — accepts `"600000"` or `"6.0e5"` style numbers
 * but rejects hex (`0x927c0`), octal (`0o2235010`), and binary literals that
 * `Number()` would otherwise quietly accept. Operators should configure the
 * timeout in plain decimal milliseconds; anything else is treated as junk.
 */
const DECIMAL_MS_RE = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/;

/**
 * Resolve the effective Claude CLI timeout from the supplied env. Reads
 * `CLAUDE_CLI_TIMEOUT_MS` and clamps invalid or out-of-range values back to
 * {@link DEFAULT_CLI_TIMEOUT_MS}, logging a WARN through `logger` so the
 * operator notices a misconfiguration in the live job feed.
 *
 * Sanitization rules:
 *   - missing / empty → default (no warn — common case)
 *   - non-decimal-numeric (junk text, hex/octal literals) → default + WARN
 *   - finite number < {@link MIN_CLI_TIMEOUT_MS} → default + WARN
 *   - finite number > {@link MAX_CLI_TIMEOUT_MS} → default + WARN
 *   - otherwise → the parsed integer milliseconds (fractional values floored)
 */
export function resolveCliTimeoutMs(
  env: Readonly<Record<string, string | undefined>>,
  logger?: CliRuntimeLogger,
): number {
  const raw = env.CLAUDE_CLI_TIMEOUT_MS;
  if (raw === undefined || raw === null) return DEFAULT_CLI_TIMEOUT_MS;
  const trimmed = String(raw).trim();
  if (trimmed.length === 0) return DEFAULT_CLI_TIMEOUT_MS;
  // Reject non-decimal forms (hex / octal / junk text) BEFORE Number()
  // touches them — otherwise `0x927c0` would parse to 600000 silently.
  if (!DECIMAL_MS_RE.test(trimmed)) {
    logger?.warn(
      `CLAUDE_CLI_TIMEOUT_MS="${trimmed}" is not a decimal number — falling back to ${DEFAULT_CLI_TIMEOUT_MS}ms`,
    );
    return DEFAULT_CLI_TIMEOUT_MS;
  }
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) {
    logger?.warn(
      `CLAUDE_CLI_TIMEOUT_MS="${trimmed}" is not a finite number — falling back to ${DEFAULT_CLI_TIMEOUT_MS}ms`,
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
  /**
   * Notify the heartbeat that the child process emitted stdout/stderr.
   * Per spec the heartbeat stops the moment the CLI starts talking, so
   * `touch()` is an alias for {@link CliHeartbeat.stop} — once Claude
   * has output anything, the operator no longer needs the synthetic
   * "still working" line and the heartbeat is permanently retired.
   * Idempotent.
   */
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
 * Behaviour (per spec — see the original job-log gap this addresses):
 *   - Logs `"claude still working — Nm Xs elapsed"` at INFO level every
 *     `intervalMs` while no output has been observed. The elapsed clock
 *     counts from heartbeat creation.
 *   - The moment `touch()` is called (CLI started talking) OR `stop()` is
 *     called (process closed/errored), the heartbeat is permanently
 *     retired — no further INFO rows are emitted. `touch()` is just an
 *     alias for `stop()` so the call site at the stdout/stderr handler
 *     reads naturally.
 *   - Both `touch()` and `stop()` are idempotent — safe to call from both
 *     the close handler and a `finally` block.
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
  let stopped = false;

  const timer = setIv(() => {
    if (stopped) return;
    const t = now();
    options.logger.info(
      `claude still working — ${formatElapsed(t - startedAt)} elapsed`,
    );
  }, intervalMs);
  // Don't keep the event loop alive just for the heartbeat — same trick
  // job-log.ts uses for its periodic flush.
  if (typeof (timer as { unref?: () => void }).unref === "function") {
    (timer as { unref: () => void }).unref();
  }

  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    clearIv(timer);
  };

  return {
    // touch === stop per spec: once the CLI starts talking, the heartbeat
    // is retired and never resumes, even if Claude goes quiet again later.
    touch: stop,
    stop,
  };
}
