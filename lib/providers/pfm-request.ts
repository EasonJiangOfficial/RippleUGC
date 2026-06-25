/**
 * `pfmRequest` — the single retry wrapper every Post for Me HTTP call goes
 * through. On a transient error ({@link isRetryablePfmError}) it waits the
 * server-advised `Retry-After` (or capped exponential backoff with jitter via
 * {@link nextBackoffMs}) and retries, up to `maxRetries`. Permanent errors
 * (4xx other than 429, non-axios errors) are rethrown immediately so a real
 * failure never loops.
 *
 * `sleep` / `now` / `jitter` are injectable so the whole retry loop is
 * deterministic and instant under test — no real timers, no real clock.
 */
import { isAxiosError } from "axios";
import {
  isRetryablePfmError,
  nextBackoffMs,
  parseRetryAfterMs,
} from "./pfm-backoff";

export interface PfmRequestOpts {
  /** Max RETRIES after the first attempt (so total attempts = maxRetries+1). Default 4. */
  maxRetries?: number;
  baseMs?: number;
  capMs?: number;
  /**
   * Override which errors are retryable. Defaults to {@link isRetryablePfmError}
   * (429 + 5xx + network). For NON-IDEMPOTENT calls (the create POST) pass
   * {@link isPfm429} so only a 429 retries — a 5xx/timeout there is ambiguous
   * (the post may have been created) and must NOT auto-retry.
   */
  shouldRetry?: (err: unknown) => boolean;
  /** Injectable sleep (default real setTimeout). */
  sleep?: (ms: number) => Promise<void>;
  /** Injectable clock for Retry-After HTTP-date math (default Date.now). */
  now?: () => number;
  /** Injectable jitter (default Math.random-based full jitter). */
  jitter?: (ceilingMs: number) => number;
  /** Optional hook fired before each backoff wait — for logging/metrics. */
  onRetry?: (info: { attempt: number; waitMs: number; status?: number }) => void;
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

function readHeader(headers: unknown, name: string): string | undefined {
  if (!headers || typeof headers !== "object") return undefined;

  const maybeGet = (headers as { get?: unknown }).get;
  if (typeof maybeGet === "function") {
    const value = maybeGet.call(headers, name);
    return value == null ? undefined : String(value);
  }

  const record = headers as Record<string, unknown>;
  const lower = name.toLowerCase();
  let value = record[name] ?? record[lower] ?? record[name.toUpperCase()];
  if (value == null) {
    // Full case-insensitive key scan so a mixed-case header (e.g.
    // "Retry-After") is still found when axios hasn't normalized the casing.
    for (const key of Object.keys(record)) {
      if (key.toLowerCase() === lower) {
        value = record[key];
        break;
      }
    }
  }
  if (value == null) return undefined;
  if (Array.isArray(value)) return value[0] == null ? undefined : String(value[0]);
  return String(value);
}

function retryAfterFromError(err: unknown, nowMs: number): number | null {
  if (!isAxiosError(err)) return null;
  return parseRetryAfterMs(readHeader(err.response?.headers, "retry-after"), nowMs);
}

export async function pfmRequest<T>(
  fn: () => Promise<T>,
  opts: PfmRequestOpts = {},
): Promise<T> {
  const maxRetries = opts.maxRetries ?? 4;
  const sleep = opts.sleep ?? defaultSleep;
  const now = opts.now ?? Date.now;
  const shouldRetry = opts.shouldRetry ?? isRetryablePfmError;

  let attempt = 0;
  for (;;) {
    try {
      return await fn();
    } catch (err) {
      if (!shouldRetry(err) || attempt >= maxRetries) {
        throw err;
      }
      const retryAfterMs = retryAfterFromError(err, now());
      const waitMs = nextBackoffMs(attempt, {
        baseMs: opts.baseMs,
        capMs: opts.capMs,
        retryAfterMs,
        jitter: opts.jitter,
      });
      opts.onRetry?.({
        attempt,
        waitMs,
        status: isAxiosError(err) ? err.response?.status : undefined,
      });
      await sleep(waitMs);
      attempt++;
    }
  }
}
