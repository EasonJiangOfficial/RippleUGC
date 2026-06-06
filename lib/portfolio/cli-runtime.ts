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

/** Default Claude CLI timeout — 40 minutes.
 *
 * Bumped from 25min after the design-elevation merge added a mandatory
 * review chain (`/design-taste-frontend`, `/ui-ux-pro-max`, `/bolder`,
 * `/overdrive`, `/critique` — vibe-conditional 3- or 5-subagent panel
 * fanned out in parallel) that legitimately runs ~25-30min for a complete
 * portfolio generation. Three back-to-back regens hit the 25min cap at
 * exactly the timeout boundary, mid-critique. 40min leaves comfortable
 * headroom without giving up runaway-protection. Capped by
 * {@link MAX_CLI_TIMEOUT_MS} (60min). */
export const DEFAULT_CLI_TIMEOUT_MS = 40 * 60 * 1000;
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

/**
 * Default model for the headless portfolio-generation CLI.
 *
 * Pinned to Opus 4.8 deliberately. The worker spawns a SEPARATE headless
 * `claude` process per job; with no `--model` flag the CLI falls back to the
 * subscription's default tier (Sonnet-class), so the entire generation AND
 * the Step-7 design-review subagent panel (they inherit the parent model)
 * ran a notch below the model the design work was tuned against. The design
 * quality of a generated portfolio is the product's core value, and auth is
 * subscription/OAuth (no metered per-token cost — only rate-limit/throughput
 * pressure), so the quality tier is worth pinning explicitly. Override per
 * deployment via `PORTFOLIO_MODEL` (e.g. drop to `sonnet` if Opus throughput
 * becomes the bottleneck during a backlog).
 */
export const DEFAULT_PORTFOLIO_MODEL = "claude-opus-4-8";

/**
 * Accepted `PORTFOLIO_MODEL` shapes: a short alias (`opus` / `sonnet` /
 * `haiku`) or a full Claude model id (`claude-opus-4-8`,
 * `claude-sonnet-4-6`, `claude-haiku-4-5-20251001`, …). Anything else is
 * treated as junk and falls back to the default with a WARN — the same
 * fail-loud-but-keep-running contract as {@link resolveCliTimeoutMs}.
 */
const MODEL_ALIAS_RE = /^(opus|sonnet|haiku)$/;
const FULL_MODEL_ID_RE = /^claude-[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * Resolve the effective model for the headless portfolio CLI from the
 * supplied env. Reads `PORTFOLIO_MODEL` and falls back to
 * {@link DEFAULT_PORTFOLIO_MODEL} for missing / empty / malformed values,
 * logging a WARN through `logger` on malformed input so the operator notices
 * a typo in the live job feed.
 *
 * Sanitization rules (mirrors {@link resolveCliTimeoutMs}):
 *   - missing / empty → default (no warn — common case)
 *   - recognized alias or full claude-* id → that value, lower-cased
 *   - anything else (spaces, junk text, other providers) → default + WARN
 */
export function resolvePortfolioModel(
  env: Readonly<Record<string, string | undefined>>,
  logger?: CliRuntimeLogger,
): string {
  const raw = env.PORTFOLIO_MODEL;
  if (raw === undefined || raw === null) return DEFAULT_PORTFOLIO_MODEL;
  const trimmed = String(raw).trim().toLowerCase();
  if (trimmed.length === 0) return DEFAULT_PORTFOLIO_MODEL;
  if (MODEL_ALIAS_RE.test(trimmed) || FULL_MODEL_ID_RE.test(trimmed)) {
    return trimmed;
  }
  logger?.warn(
    `PORTFOLIO_MODEL="${trimmed}" is not a recognized model alias or claude-* id — falling back to ${DEFAULT_PORTFOLIO_MODEL}`,
  );
  return DEFAULT_PORTFOLIO_MODEL;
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
   * Resets the silence clock — the heartbeat won't fire again until
   * `intervalMs` have elapsed with NO further activity. Idempotent.
   *
   * Consolidated codex review: the prior `touch === stop` semantics
   * permanently retired the heartbeat on the FIRST chunk, leaving long
   * mid-stream silences (Claude can emit one early line then run quietly
   * for 10+ minutes) with no "still working" signal until close/timeout.
   * Silence-based reset keeps the operator informed across the entire
   * generation window.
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
 * Silence-based semantics (consolidated codex review fix — see
 * {@link CliHeartbeat.touch} doc):
 *   - Logs `"claude still working — Nm Xs elapsed"` at INFO level when AT
 *     LEAST `intervalMs` have elapsed since the last activity (or heartbeat
 *     creation, if there's been none). The elapsed clock always counts
 *     from heartbeat creation so the operator sees the total wall time.
 *   - `touch()` updates the "last activity" timestamp so the next heartbeat
 *     fires `intervalMs` later. It does NOT stop the timer — Claude can
 *     emit one early chunk and then go silent for 10+ minutes; the
 *     heartbeat must keep beating through that silence.
 *   - `stop()` cancels the timer permanently (process closed/errored).
 *   - Both `touch()` and `stop()` are idempotent — safe to call from both
 *     the close handler and a `finally` block.
 *   - The check interval is `intervalMs / 2` so the maximum delay between
 *     "silence threshold crossed" and "heartbeat emitted" is half a
 *     cadence — keeps the UI smooth without spamming.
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
  let lastActivityAt = startedAt;
  let stopped = false;

  // Poll at half the cadence so the gap between "silence threshold crossed"
  // and "heartbeat emitted" is ≤ intervalMs / 2. With the 60-second default
  // that's a 30-second worst-case lag — well under any meaningful "is this
  // hung?" threshold for a Claude run.
  const pollMs = Math.max(1, Math.floor(intervalMs / 2));
  const timer = setIv(() => {
    if (stopped) return;
    const t = now();
    if (t - lastActivityAt < intervalMs) return;
    options.logger.info(
      `claude still working — ${formatElapsed(t - startedAt)} elapsed`,
    );
    // Reset the silence clock so the next heartbeat fires intervalMs
    // later — otherwise we'd spam one log per poll while silent.
    lastActivityAt = t;
  }, pollMs);
  // Don't keep the event loop alive just for the heartbeat — same trick
  // job-log.ts uses for its periodic flush.
  if (typeof (timer as { unref?: () => void }).unref === "function") {
    (timer as { unref: () => void }).unref();
  }

  const touch = (): void => {
    if (stopped) return;
    lastActivityAt = now();
  };

  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    clearIv(timer);
  };

  return { touch, stop };
}
