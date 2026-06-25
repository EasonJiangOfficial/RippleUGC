/**
 * Retry/backoff primitives for Post for Me (PFM) HTTP calls.
 *
 * PFM enforces 5 req/sec + 40 req/min PER PROJECT API KEY and returns HTTP 429
 * + a `Retry-After` header when exceeded (docs: postforme.dev/resources/
 * understanding-api-rate-limits). Before this module the publish path had ZERO
 * backoff, so a single 429 became a hard, user-visible FAILED. These pure
 * helpers drive {@link import("./pfm-request").pfmRequest} so transient 429 /
 * 5xx / network errors are retried with the server-advised delay (or capped
 * exponential backoff with jitter) instead of failing the post.
 *
 * Everything here is pure and deterministic when the optional `jitter` is
 * injected, so it can be exhaustively unit-tested without timers or network.
 */
import { isAxiosError } from "axios";

/**
 * Parse a `Retry-After` header value into milliseconds-from-now.
 *
 * Supports both documented forms:
 *  - delta-seconds: `"5"` → 5000
 *  - HTTP-date (RFC 1123): `"Wed, 21 Oct 2026 07:28:00 GMT"` → ms until then
 *
 * Returns `null` when the header is absent or unparseable. A past HTTP-date
 * clamps to 0 (retry immediately). `nowMs` is injected so the date branch is
 * deterministic in tests.
 */
export function parseRetryAfterMs(
  headerValue: string | number | undefined | null,
  nowMs: number,
): number | null {
  if (headerValue === undefined || headerValue === null) return null;
  const raw = String(headerValue).trim();
  if (raw === "") return null;

  // delta-seconds (a bare non-negative integer)
  if (/^\d+$/.test(raw)) {
    return Math.max(0, Number(raw) * 1000);
  }

  // HTTP-date
  const dateMs = Date.parse(raw);
  if (Number.isNaN(dateMs)) return null;
  return Math.max(0, dateMs - nowMs);
}

export interface BackoffOpts {
  /** First-attempt base delay before exponential growth. Default 500ms. */
  baseMs?: number;
  /** Hard ceiling on any single wait. Default 30_000ms. */
  capMs?: number;
  /** Server-advised delay (from Retry-After). When present + >= 0 it wins. */
  retryAfterMs?: number | null;
  /**
   * Full-jitter function: given the computed ceiling, return the actual wait.
   * Injected for deterministic tests; defaults to `n => Math.random() * n`.
   */
  jitter?: (ceilingMs: number) => number;
}

/**
 * Wait (ms) before retry `attempt` (0-indexed). If the server advised a
 * `Retry-After`, honor it exactly. Otherwise full-jitter
 * exponential backoff: a random value in `[0, min(cap, base * 2^attempt)]`.
 */
export function nextBackoffMs(attempt: number, opts: BackoffOpts = {}): number {
  const base = opts.baseMs ?? 500;
  const cap = opts.capMs ?? 30_000;

  if (opts.retryAfterMs !== undefined && opts.retryAfterMs !== null && opts.retryAfterMs >= 0) {
    return Math.round(opts.retryAfterMs);
  }

  const safeAttempt = Math.max(0, Math.floor(attempt));
  const ceiling = Math.min(cap, base * 2 ** safeAttempt);
  const jitter = opts.jitter ?? ((n: number) => Math.random() * n);
  const jittered = jitter(ceiling);
  return Math.max(0, Math.min(cap, Math.round(jittered)));
}

const RETRYABLE_NETWORK_CODES = new Set([
  "ECONNABORTED", // axios timeout
  "ETIMEDOUT",
  "ECONNRESET",
  "ECONNREFUSED",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EPIPE",
]);

/**
 * True when a PFM HTTP error is a TRANSIENT one worth retrying:
 *  - HTTP 429 (rate limit) — the primary case
 *  - HTTP 5xx (server error)
 *  - a network error with no response (timeout / reset / DNS)
 *
 * NOT retryable: any other 4xx (400/401/403/404 — a real client/validation
 * error that will never succeed on retry) and any non-axios error (e.g. our
 * own "publish returned no post ID", or a content-rejection Error surfaced by
 * the poller — those must fail fast, not loop).
 */
/**
 * True ONLY for a 429 rate-limit error. Used to retry NON-IDEMPOTENT calls
 * (the create POST /v1/social-posts) safely: a 429 means PFM REJECTED the
 * request outright, so no post was created and retrying after Retry-After can't
 * duplicate. A 5xx/timeout, by contrast, is AMBIGUOUS (PFM may have created the
 * post then failed to respond) — those must NOT auto-retry the create; the
 * caller falls back to the external_id adoption guard instead.
 */
export function isPfm429(err: unknown): boolean {
  return isAxiosError(err) && err.response?.status === 429;
}

export function isRetryablePfmError(err: unknown): boolean {
  if (!isAxiosError(err)) return false;
  const status = err.response?.status;
  if (status === 429) return true;
  if (status !== undefined && status >= 500 && status <= 599) return true;
  if (status !== undefined) return false; // any other 4xx → permanent
  // No response → network/timeout layer.
  if (err.code && RETRYABLE_NETWORK_CODES.has(err.code)) return true;
  // An axios error with neither a response nor a known network code is still
  // a request that never got an answer — treat as transient.
  return err.code !== undefined || err.request !== undefined;
}
