/**
 * Instagram Looter2 (instagram-looter2.p.rapidapi.com) — low-level helpers.
 *
 * This module owns the contract with the RapidAPI provider used by the IG
 * scraping chain. The trend-ingest / refresh / single-post call sites in
 * `instagram-inspiration.ts` import the named helpers below and adapt the
 * looter2 response shape to {@link InspirationVideoData} /
 * {@link RapidApiSinglePostResult} downstream.
 *
 * Why a separate file
 * ───────────────────
 * 1. Single source of truth for the host / header constants. If the
 *    provider's host changes again (we just migrated off
 *    `instagram-scraper-stable-api`), only this file needs to flip.
 * 2. The handle→user-id resolver needs DB cache access (Prisma) — keeping
 *    it adjacent to the fetchers avoids cross-module ping-pong.
 * 3. Easier targeted mocking in tests — vitest tests can `vi.mock` axios
 *    against this module alone without dragging the full
 *    `instagram-inspiration.ts` surface in.
 *
 * Endpoint inventory (all under https://instagram-looter2.p.rapidapi.com)
 * ───────────────────────────────────────────────────────────────────────
 *   GET /id?username=<handle>           → numeric IG user_id
 *   GET /user-feeds?id=<userId>&count=…&max_id=…   creator feed (V1)
 *   GET /reels?id=<userId>&count=…&max_id=…        reels-only feed (HAS play_count)
 *   GET /post?url=<full-url>            single-post lookup (paste-link)
 *   GET /tag-feeds?query=<hashtag>      hashtag feed (discovery)
 *   GET /search?query=<q>&select=users|hashtags|places   discovery
 *   GET /profile?username=<handle>      profile metadata (GraphQL user shape)
 *
 * Wire-shape note (May 2026, verified live)
 * ─────────────────────────────────────────
 * The looter2 provider returns FLAT response payloads — every field
 * documented as `body.X` in their public docs is actually at the top
 * level: `data.X`. We try the flat layout first and fall back to
 * `data.body.X` as a defensive shim so we don't break if the provider
 * ever flips back to the wrapped layout. Verified against natgeo
 * (user_id=787132), instagram (user_id=25025320), and khabane00 via the
 * /id, /user-feeds, /reels, /post, /tag-feeds, /search probes in
 * scripts/probe-looter2-deep.ts.
 *
 * Specifically, the FLAT shape per endpoint:
 *   /id           → { status, username, user_id, attempts }
 *   /user-feeds   → { items, next_max_id, more_available, attempts }
 *   /reels        → { items, paging_info: { max_id, more_available }, status, attempts }
 *   /post         → { status, __typename, id, shortcode, video_play_count, … }
 *                   (error envelope: { status: false, errorMessage })
 *   /tag-feeds    → { data: { hashtag: { … } }, status, attempts }
 *   /search       → { status, users: [{ position, user }], attempts }
 *   /profile      → { status, id, username, full_name, biography,
 *                     edge_followed_by: { count }, edge_follow: { count }, … }
 *                   (FLAT GraphQL "web profile" user — verified live against
 *                   natgeo on 2026-06-10)
 *
 * Auth: standard RapidAPI headers (`x-rapidapi-key`, `x-rapidapi-host`).
 * The key reuses the project's existing `RAPIDAPI_KEY` env var.
 */
import axios, { isAxiosError } from "axios";
import { prisma } from "@/lib/prisma";
import {
  meterRapidApiRequest,
  captureRapidApiHeaders,
} from "@/lib/capacity/instrument";
import {
  ensureLooter2Budget,
  Looter2BudgetExhaustedError,
  type Looter2Tier,
} from "./looter2-budget";
import { isPlaceholderHandle } from "@/lib/inspiration/placeholder-handle";
// Instagram media ids (`pk`) are 19-digit 64-bit integers that a plain
// `JSON.parse` — axios's default response transform — silently rounds to a
// float64. Every looter2 call below therefore parses with the
// precision-preserving transform instead. See lib/scrape/lossless-json.ts.
import { LOSSLESS_JSON_TRANSFORM } from "./lossless-json";

/** The single canonical RapidAPI host string for this integration. */
export const LOOTER2_HOST = "instagram-looter2.p.rapidapi.com";
const LOOTER2_BASE = `https://${LOOTER2_HOST}`;

/**
 * Default network timeout for all looter2 calls.
 *
 * Lowered from 30s → 15s (2026-07-02). When the RapidAPI provider degrades,
 * every /user-feeds call was hanging the FULL 30s before throwing
 * "timeout of 30000ms exceeded" — and with the scrape worker running at
 * concurrency 3 in the same process as the cron heartbeats, hundreds of
 * back-to-back 30s hangs saturated the worker, produced the ×800 alert
 * storm on a single creator, AND starved the health-alert-digest heartbeat
 * (→ WORKER_STALLED). 15s still comfortably covers a healthy IG feed fetch
 * while letting a degraded provider fail fast. See the circuit breaker below.
 */
const TIMEOUT_MS = 15_000;
const DEFAULT_RATE_LIMIT_RETRY_MS = 60_000;

// ─── Provider circuit breaker (in-memory, per worker process) ───────────────
//
// Guards against the failure mode that produced the 2026-07-02 prod alert
// storm: when instagram-looter2 goes fully degraded, EVERY call times out.
// Without a breaker the scrape worker keeps issuing calls (each burning a
// full TIMEOUT_MS) for as long as jobs keep arriving — hundreds of hangs
// that saturate the worker and starve the cron heartbeats. The breaker trips
// after a run of consecutive network failures (timeouts / connection errors)
// and then FAST-FAILS all looter2 calls for a cooldown window, so one bad
// provider window can't cascade into a worker stall. Any single success
// resets it (effectively half-open once the cooldown elapses: calls flow
// again, and the first outcome re-opens or clears the breaker).
//
// In-memory by design — it's a per-process latency guard, not a
// correctness/consistency mechanism, so a shared Redis breaker would be
// over-engineering here. Each worker replica protects itself independently.
const BREAKER_TRIP_THRESHOLD = 5; // consecutive network failures to trip
const BREAKER_COOLDOWN_MS = 5 * 60 * 1000; // fast-fail window once tripped

const breakerState: {
  consecutiveFailures: number;
  openUntil: number;
  /**
   * The errno/message of the failure that most recently counted toward the
   * trip. Kept because it is the ONLY surviving evidence of WHY the breaker
   * opened: once it latches, every subsequent call fast-fails before it can
   * produce a diagnostic of its own, so without this the operator-visible
   * error says "degraded" and nothing else. That is indistinguishable between
   * a vendor outage, an expired key, and exhausted billing — three problems
   * with three completely different responses.
   */
  lastCause: string | null;
} = {
  consecutiveFailures: 0,
  openUntil: 0,
  lastCause: null,
};

/**
 * Thrown by {@link looter2RequestHeaders} when the breaker is open. A plain
 * Error subclass (NOT a rate-limit) so callers treat it as an ordinary
 * fast-fail: the scrape job fails in microseconds instead of hanging, and
 * the BullMQ rate-limit path is not engaged.
 */
export class Looter2ProviderDegradedError extends Error {
  readonly retryAfterMs: number;
  /** What tripped the breaker; `null` only if it opened without a recorded cause. */
  readonly cause: string | null;
  constructor(retryAfterMs: number, cause: string | null = null) {
    super(
      `Looter2 provider circuit breaker open (degraded); fast-failing for ${Math.ceil(
        retryAfterMs / 1000,
      )}s` + (cause ? ` — last failure: ${cause}` : ""),
    );
    this.name = "Looter2ProviderDegradedError";
    this.retryAfterMs = retryAfterMs;
    this.cause = cause;
  }
}

/** Throw if the breaker is currently open (within its cooldown window). */
function assertBreakerClosed(): void {
  if (breakerState.openUntil > Date.now()) {
    throw new Looter2ProviderDegradedError(
      breakerState.openUntil - Date.now(),
      breakerState.lastCause,
    );
  }
}

/** Record a successful looter2 call — clears the breaker. */
function recordLooter2Success(): void {
  breakerState.consecutiveFailures = 0;
  breakerState.openUntil = 0;
  breakerState.lastCause = null;
}

/**
 * A short, log-safe description of a network failure — the axios `code`
 * (ECONNABORTED / ECONNRESET / ENOTFOUND) when there is one, else the message.
 * Never includes the URL, because looter2 URLs carry the RapidAPI key.
 */
function networkFailureCause(err: unknown): string {
  const axErr = isAxiosError(err) ? err : null;
  if (axErr?.code) return axErr.code;
  if (err instanceof Error && err.message) return err.message;
  return "unknown network failure";
}

/**
 * Record a looter2 network failure. Only timeouts / connection errors count
 * toward tripping the breaker — a clean HTTP 4xx/5xx from the provider means
 * it's reachable and responding, so it should NOT trip the "provider is
 * unreachable" guard.
 */
function recordLooter2NetworkFailure(cause: string): void {
  breakerState.consecutiveFailures += 1;
  breakerState.lastCause = cause;
  if (breakerState.consecutiveFailures >= BREAKER_TRIP_THRESHOLD) {
    breakerState.openUntil = Date.now() + BREAKER_COOLDOWN_MS;
    console.warn(
      `[Looter2 breaker] OPEN — ${breakerState.consecutiveFailures} consecutive ` +
        `network failures (last: ${cause}); fast-failing looter2 calls for ` +
        `${BREAKER_COOLDOWN_MS / 1000}s`,
    );
  }
}

/**
 * True when an axios error is a network-level failure (timeout / connection
 * refused / DNS) rather than an HTTP response with a status code. These are
 * the failures that indicate the provider itself is unreachable/degraded.
 */
function isNetworkFailure(err: unknown): boolean {
  const axErr = isAxiosError(err) ? err : null;
  if (!axErr) return false;
  // No response object at all ⇒ the request never completed (timeout, reset,
  // DNS). axios sets code ECONNABORTED for timeouts. A present `response`
  // means the provider answered (some HTTP status) — not a network failure.
  if (axErr.response) return false;
  return true;
}

export class Looter2RateLimitError extends Error {
  readonly statusCode = 429;
  readonly endpoint: string;
  readonly retryAfterMs: number;

  constructor(endpoint: string, retryAfterMs: number, providerMessage: string) {
    super(
      `Looter2 ${endpoint} rate limited (HTTP 429); retry after ${Math.ceil(retryAfterMs / 1000)}s: ${providerMessage}`,
    );
    this.name = "Looter2RateLimitError";
    this.endpoint = endpoint;
    this.retryAfterMs = retryAfterMs;
  }
}

/**
 * HTTP 402 Payment Required from RapidAPI — the plan's quota is exhausted or
 * the subscription is unpaid. This is a BILLING condition, not throttling:
 * no amount of waiting or retrying clears it, only the account owner can.
 *
 * Why a distinct typed error rather than "just another failure":
 *   - 402 was being filed under SCRAPE_RATE_LIMITED (see
 *     lib/scrape/scrape-alert-severity.ts), which reads as routine backpressure
 *     and gets ignored. 422 occurrences of a real billing outage sat in the
 *     WARN tier looking like throttling.
 *   - Retrying a payment failure is pure waste — every attempt is a metered
 *     RapidAPI call that cannot succeed. Callers key off this type to give up
 *     immediately (worker/scrape.ts converts it to an UnrecoverableError).
 *
 * Deliberately NOT modelled as a "permanent scrape failure" for the CREATOR:
 * the account is fine, our plan is not. Conflating a budget/quota denial with
 * a deleted/private account is the exact bug that suppressed recoverable
 * content for 4h in task #46 — a 402 must never stamp a creator as dead.
 */
export class Looter2PaymentRequiredError extends Error {
  readonly statusCode = 402;
  readonly endpoint: string;

  constructor(endpoint: string, providerMessage: string) {
    super(
      `Looter2 ${endpoint} payment required (HTTP 402) — the RapidAPI plan is ` +
        `exhausted or unpaid; retrying cannot help: ${providerMessage}`,
    );
    this.name = "Looter2PaymentRequiredError";
    this.endpoint = endpoint;
  }
}

/**
 * Trim any string-coercible value to a bounded length before logging.
 * Looter2 (and the upstream IG payloads it relays) can echo huge
 * provider error messages or HTML response bodies — passing those
 * directly to `console.warn` pollutes log aggregators and can spill
 * into log-line size limits on Railway. (Codex review P2-4.)
 */
function truncateForLog(value: unknown, maxLen = 200): string {
  if (value == null) return "";
  const s = typeof value === "string" ? value : JSON.stringify(value);
  if (s.length <= maxLen) return s;
  return `${s.slice(0, maxLen)}…[${s.length - maxLen} chars elided]`;
}

function readResponseHeader(headers: unknown, name: string): string | null {
  if (!headers || typeof headers !== "object") return null;

  const maybeGet = (headers as { get?: unknown }).get;
  if (typeof maybeGet === "function") {
    const value = maybeGet.call(headers, name);
    if (value != null) return String(value);
  }

  const record = headers as Record<string, unknown>;
  const value =
    record[name] ??
    record[name.toLowerCase()] ??
    record[name.toUpperCase()];
  return value == null ? null : String(value);
}

function retryAfterMsFrom(headers: unknown): number {
  const raw = readResponseHeader(headers, "retry-after")?.trim();
  if (!raw) return DEFAULT_RATE_LIMIT_RETRY_MS;

  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.max(1_000, Math.round(seconds * 1000));
  }

  const retryAt = Date.parse(raw);
  if (Number.isFinite(retryAt)) {
    return Math.max(1_000, retryAt - Date.now());
  }

  return DEFAULT_RATE_LIMIT_RETRY_MS;
}

function looter2RequestError(
  endpoint: string,
  context: string,
  err: unknown,
): Error {
  const axErr = isAxiosError(err) ? err : null;
  const status = axErr?.response?.status;
  const message = truncateForLog(
    axErr?.response?.data?.message ??
      axErr?.response?.data?.errorMessage ??
      (err instanceof Error ? err.message : String(err)),
  );

  // Count network-level failures (timeout / connection reset / DNS) toward
  // the circuit breaker — these are the failures that indicate the provider
  // is unreachable and were the source of the 30s-hang alert storm. A clean
  // HTTP status (including 429) means the provider answered, so it does NOT
  // trip the breaker.
  if (isNetworkFailure(err)) {
    recordLooter2NetworkFailure(networkFailureCause(err));
  }

  if (status === 429) {
    const retryAfterMs = retryAfterMsFrom(axErr?.response?.headers);
    captureRapidApiHeaders(LOOTER2_HOST, axErr?.response?.headers);
    console.warn(
      `[Looter2 ${endpoint}] rate limited: status=429 retryAfterMs=${retryAfterMs} ${context}`,
    );
    return new Looter2RateLimitError(endpoint, retryAfterMs, message);
  }

  // 402 Payment Required — the RapidAPI plan is exhausted/unpaid. Typed
  // separately from 429 so the alert layer can call it what it is (a billing
  // condition needing the OWNER, not a transient throttle) and so callers stop
  // retrying it. Header capture still runs: the quota snapshot from a 402
  // response is exactly the number the capacity report wants.
  if (status === 402) {
    captureRapidApiHeaders(LOOTER2_HOST, axErr?.response?.headers);
    console.error(
      `[Looter2 ${endpoint}] PAYMENT REQUIRED: status=402 — RapidAPI plan ` +
        `exhausted or unpaid; owner action needed ${context}`,
    );
    return new Looter2PaymentRequiredError(endpoint, message);
  }

  // Attach the real axios `.response.status` (HTTP failure) or `.code`
  // (network-layer failure — ECONNABORTED/ETIMEDOUT/ECONNRESET/ENOTFOUND,
  // no response at all) STRUCTURALLY, not just baked into the message
  // string, so lib/inspiration/enrich-error-classifier.ts's typed guard can
  // classify transient-vs-terminal from the object shape instead of
  // message-text pattern matching (#66 anti-strand hardening). At most one of
  // the two is ever set — a `response` means the provider answered (status),
  // no `response` means the request never completed (code).
  const typedProps =
    status !== undefined
      ? { status }
      : typeof axErr?.code === "string"
        ? { code: axErr.code }
        : {};
  return Object.assign(
    new Error(
      `Looter2 ${endpoint} failed (${context}, status=${status ?? "n/a"}): ${message}`,
    ),
    typedProps,
  );
}

/**
 * Standard header bag for every looter2 request — THE single chokepoint
 * every looter2 HTTP call passes through (this module's fetchers AND the
 * discovery helpers in ./looter2-discovery.ts). Centralized so the `host`
 * string, the `key` env var, the daily-budget gate, and capacity metering
 * all live in exactly one place.
 *
 * Order of operations:
 *   1. RAPIDAPI_KEY presence — throws a plain Error when missing so callers
 *      can fall back (instead of issuing an unauthenticated call that 401s).
 *   2. Daily budget gate — throws {@link Looter2BudgetExhaustedError} when
 *      `tier`'s share of today's call budget is spent (bulk blocks at 80%,
 *      interactive at 100%; fail-open on Redis errors). See ./looter2-budget.
 *   3. Capacity metering — counts one request (monthly + daily buckets).
 *      Metered AFTER the gate so a blocked request never consumes budget.
 *      Fire-and-forget, fail-open.
 */
export async function looter2RequestHeaders(
  tier: Looter2Tier = "interactive",
): Promise<Record<string, string>> {
  const key = process.env.RAPIDAPI_KEY;
  if (!key) {
    throw new Error("No RAPIDAPI_KEY configured for Instagram looter2.");
  }
  // Fast-fail while the provider circuit breaker is open — this is the single
  // chokepoint every looter2 HTTP call passes through, so tripping it here
  // short-circuits ALL endpoints in microseconds (no 15s hang) during a
  // degraded-provider window.
  assertBreakerClosed();
  await ensureLooter2Budget(tier);
  meterRapidApiRequest("rapidapi:instagram-looter2");
  return {
    "x-rapidapi-key": key,
    "x-rapidapi-host": LOOTER2_HOST,
  };
}

/**
 * Unwrap a looter2 response object — prefer the FLAT shape (data.X
 * directly) and fall back to the legacy body-wrapped shape (data.body.X)
 * so we tolerate either deployment.
 *
 * Returns the unwrapped payload regardless of layout. Never returns
 * null — callers check fields themselves (e.g., `data.items` vs
 * `data.body.items` both surface as `unwrapped.items`).
 */
function unwrapLooterResponse<T extends Record<string, unknown>>(
  data: T,
): Record<string, unknown> {
  if (!data || typeof data !== "object") return {};
  // Flat layout: top-level has the documented `body` fields directly.
  // We can't simply check for "no body field" because some endpoints
  // legitimately return a top-level `data` field (e.g., /tag-feeds).
  // Instead: if `body` exists AND is an object, prefer that as the
  // canonical payload (legacy shape); otherwise treat the top-level
  // object as the payload (current live shape).
  const bodyField = (data as Record<string, unknown>).body;
  if (bodyField && typeof bodyField === "object" && !Array.isArray(bodyField)) {
    return bodyField as Record<string, unknown>;
  }
  return data as Record<string, unknown>;
}

// ─── Handle → user-id resolver (cached on PublicCreator) ────────────────────

/**
 * Resolve an Instagram handle to its numeric user_id, cached on the
 * matching {@link PublicCreator.igUserId} row when one exists.
 *
 * Lookup order:
 *   1. DB cache — `PublicCreator.igUserId` for any creator row whose
 *      (platform=INSTAGRAM, username=handle) matches.
 *   2. Looter2 `/id?username=…` — when the cache misses or `forceRefresh`.
 *      On success we backfill the cache (best-effort — failure to write
 *      the cache MUST NOT block the scrape; the user_id is still returned).
 *
 * Wire shape (verified live, May 2026)
 * ────────────────────────────────────
 *   { status: true, username: "natgeo", user_id: 787132, attempts: "1" }
 *
 * (The legacy public docs show this nested under `body` — we accept that
 * layout too via {@link unwrapLooterResponse} for forward-compat.)
 *
 * `forceRefresh: true` is used by the creator-feed call when looter2
 * returns "user not found" — a stale cached id means the handle was
 * recycled (rare but possible per IG's policy). Re-resolving once is
 * cheap and avoids a permanent dead row.
 *
 * Throws when:
 *   - `RAPIDAPI_KEY` is missing (caller handles fallback).
 *   - The /id endpoint returns no usable numeric id after a successful
 *     HTTP response (genuine "user does not exist" — surface to caller).
 *   - The /id endpoint errors out (network / 4xx-5xx with no fallback id).
 *   - `handle` is an unresolved `ref:<platform>:<id>` placeholder (see
 *     {@link isPlaceholderHandle}) — NOT a real Instagram username, so
 *     issuing `/id?username=ref:instagram:…` can only ever be a guaranteed,
 *     billed failure (2026-07-26: this was happening on every refresh
 *     attempt of an unresolved `ref:` stub — see
 *     lib/posts/reference-from-url.ts for how those handles get resolved to
 *     a real one instead). Thrown BEFORE the DB cache read and before any
 *     network call — mirrors the posture `isValidTikTokUsername`
 *     (lib/scrape/tiktok-username.ts) already takes for TikTok.
 */
export async function resolveInstagramUserId(
  handle: string,
  options: { forceRefresh?: boolean; tier?: Looter2Tier } = {},
): Promise<string> {
  // Strip a leading "@" but keep the user-supplied casing for the
  // Prisma lookup — the project stores PublicCreator.username
  // as-passed at upsert time (lib/brand-inspiration.ts &
  // lib/inspiration/popular-creators.ts), so a lower-case lookup
  // would MISS rows created with mixed-case handles.
  const rawHandle = handle.replace(/^@/, "").trim();
  if (!rawHandle) {
    throw new Error("resolveInstagramUserId: empty handle");
  }
  if (isPlaceholderHandle(rawHandle)) {
    throw new Error(
      `resolveInstagramUserId: "${rawHandle}" is an unresolved placeholder handle, ` +
        `not a real Instagram username — resolve it via /post?url= first`,
    );
  }
  // Lower-case form used ONLY for the post-resolution username-match
  // check (IG normalizes to lower-case on its own side, so the
  // server-echoed username is reliably lower-case).
  const cleanHandle = rawHandle.toLowerCase();

  // 1) DB cache — single index hit on the @@unique(platform, username) key.
  if (!options.forceRefresh) {
    const cached = await prisma.publicCreator
      .findUnique({
        where: { platform_username: { platform: "INSTAGRAM", username: rawHandle } },
        select: { id: true, igUserId: true },
      })
      .catch(() => null);
    if (cached?.igUserId) {
      return cached.igUserId;
    }
  }

  // 2) Hit looter2 /id?username=… — use lower-cased form (looter2
  // normalizes internally but IG's canonical form is lower-case, so
  // passing it explicitly avoids any chance of a mixed-case echo
  // confusing the username-match check below).
  const headers = await looter2RequestHeaders(options.tier);
  let res: {
    data: Record<string, unknown>;
    status: number;
    headers?: unknown;
  };
  try {
    res = await axios.get<Record<string, unknown>>(`${LOOTER2_BASE}/id`, {
      params: { username: cleanHandle },
      headers,
      timeout: TIMEOUT_MS,
      transformResponse: LOSSLESS_JSON_TRANSFORM,
    });
    // Capture RapidAPI rate-limit headers — authoritative usage when present.
    captureRapidApiHeaders(LOOTER2_HOST, res.headers);
    recordLooter2Success();
  } catch (err) {
    throw looter2RequestError("/id", `username=@${cleanHandle}`, err);
  }

  const payload = unwrapLooterResponse(res.data ?? {});

  // Explicit `status: false` envelope — looter2 reports handle-not-found
  // as `{ status: false, errorMessage: "…" }` at the top level.
  if (payload.status === false || (res.data as Record<string, unknown>)?.status === false) {
    const errMsg = truncateForLog(
      (res.data as Record<string, unknown>)?.errorMessage ??
        payload.errorMessage ??
        payload.error ??
        payload.message ??
        "<no error message>",
    );
    throw new Error(
      `Looter2 /id returned status=false for @${cleanHandle}: ${errMsg}`,
    );
  }

  // The live API returns `user_id` (flat); the legacy docs show `id`
  // (body-wrapped). Accept both — preferring user_id.
  const rawId = payload.user_id ?? payload.id;
  // STRICT: only accept a positive integer id. Looter2's contract says
  // user_id is a number, but some upstream IG payloads have been seen
  // to return sentinel strings ("N/A", "null", "", or random hashes)
  // when the user lookup degrades. Caching one of those would
  // permanently poison the cache and cause every subsequent
  // /user-feeds call for the handle to 404. (Codex review P1-1.)
  const userId = (() => {
    if (typeof rawId === "number" && Number.isInteger(rawId) && rawId > 0) {
      return String(rawId);
    }
    if (typeof rawId === "string") {
      const trimmed = rawId.trim();
      if (/^[1-9]\d*$/.test(trimmed)) {
        return trimmed;
      }
    }
    return null;
  })();

  if (!userId) {
    throw new Error(
      `Looter2 /id returned no numeric user_id for @${cleanHandle} ` +
        `(status=${res.status}, topLevelKeys=[${Object.keys(res.data ?? {}).join(",")}], ` +
        `rawId=${typeof rawId === "string" ? JSON.stringify(rawId.slice(0, 32)) : String(rawId)})`,
    );
  }

  // Cross-check: looter2 echoes the resolved profile's actual
  // username in the response. If it does NOT match the handle we
  // asked for (case-insensitive — IG normalizes usernames to
  // lower-case server-side), the upstream lookup degraded to a
  // suggestion match or fell back to a stale entry. Refuse to cache
  // (and refuse to return) a mismatched id. (Codex review P1-2.)
  const echoedUsername = payload.username;
  if (
    typeof echoedUsername === "string" &&
    echoedUsername.trim() !== "" &&
    echoedUsername.trim().toLowerCase() !== cleanHandle
  ) {
    throw new Error(
      `Looter2 /id username mismatch for @${cleanHandle}: ` +
        `returned id=${userId} for username=${JSON.stringify(echoedUsername.slice(0, 64))}`,
    );
  }

  // 3) Best-effort backfill of the cache.
  await prisma.publicCreator
    .updateMany({
      where: { platform: "INSTAGRAM", username: rawHandle },
      data: { igUserId: userId, igUserIdResolvedAt: new Date() },
    })
    .catch((err: unknown) => {
      const m = err instanceof Error ? err.message : String(err);
      console.warn(
        `[Looter2 resolver] Cache update failed for @${rawHandle}: ${m}`,
      );
    });

  return userId;
}

// ─── Low-level fetchers (shape: raw looter2 response payload) ───────────────

/**
 * Fetch a single Instagram post / reel by URL via GET /post?url=…
 *
 * Returns the raw payload object on success, or `null` on:
 *   - `RAPIDAPI_KEY` missing (caller handles fallback)
 *   - The endpoint returns an error envelope (`{ status: false, errorMessage }`)
 *   - Network / non-2xx response
 *
 * The mapper in {@link fetchInstagramPostViaRapidApi} (instagram-inspiration.ts)
 * is responsible for translating the payload into {@link RapidApiSinglePostResult}.
 *
 * Wire shape (verified live)
 *   { status: true, __typename, id, shortcode, thumbnail_src, display_url,
 *     video_play_count, video_view_count, edge_media_to_parent_comment.count,
 *     edge_media_preview_like.count, edge_media_to_caption.edges[0].node.text,
 *     taken_at_timestamp, is_video, owner, … }
 */
/**
 * Discriminated outcome of a single /post lookup, exposing WHY a lookup
 * failed when it does. `fetchLooter2Post` below is a thin adapter over this
 * that discards the distinction for its existing (deliberately unspecific)
 * null contract — 100% unchanged for its 5 existing callers.
 *
 * Introduced for lib/inspiration/thumbnail-dead-state.ts: a genuine
 * "Instagram says this post is gone" signal (`status: false`) carries
 * fundamentally different information than every other failure mode
 * (network hiccup, empty payload, generic error envelope, missing key) —
 * only the former is evidence toward marking a row permanently dead. Budget
 * exhaustion ({@link Looter2BudgetExhaustedError}) still THROWS exactly as
 * before (not part of this union) — it carries zero information about the
 * post either way.
 */
export type Looter2PostFetchOutcome =
  | {
      kind: "ok";
      payload: Record<string, unknown>;
      /** The post author's handle (`owner.username`), null when absent. */
      ownerUsername?: string | null;
    }
  | { kind: "confirmed-gone"; detail: string }
  | { kind: "indeterminate"; detail: string };

/**
 * Fetch + classify a single Instagram post / reel by URL via GET /post?url=…
 *
 * Returns `{ kind: "ok", payload }` on success, `{ kind: "confirmed-gone" }`
 * ONLY for the verified-live `{ status: false, errorMessage }` error
 * envelope (Instagram explicitly reporting the post doesn't exist), and
 * `{ kind: "indeterminate" }` for every other failure (missing RAPIDAPI_KEY,
 * open circuit breaker, network/timeout/non-2xx, generic error envelope,
 * empty payload, payload-level error echo).
 *
 * THROWS — three typed errors, none of which may collapse into
 * "indeterminate", because each one carries advice the user or the operator
 * can act on and the others cannot:
 *   - {@link Looter2BudgetExhaustedError} — OUR daily budget gate declined to
 *     spend. Unchanged.
 *   - {@link Looter2PaymentRequiredError} (HTTP 402) — the RapidAPI PLAN is
 *     exhausted/unpaid. Retrying cannot help; only the owner can clear it.
 *   - {@link Looter2RateLimitError} (HTTP 429) — provider throttle. Retrying
 *     later CAN help.
 * The latter two make this endpoint consistent with /id, /user-feeds and
 * /reels, and are what finally lets
 * `ALERT_CODES.SCRAPE_PROVIDER_PAYMENT_REQUIRED` fire for a single-post
 * lookup. Callers that must not spend a negative-cache entry on a
 * provider-side denial check all three (see
 * lib/inspiration/heal-thumbnail.ts's negative-cache guard).
 *
 * The mapper in {@link fetchInstagramPostViaRapidApi} (instagram-inspiration.ts)
 * is responsible for translating a `kind: "ok"` payload into
 * {@link RapidApiSinglePostResult}.
 *
 * Wire shape (verified live)
 *   { status: true, __typename, id, shortcode, thumbnail_src, display_url,
 *     video_play_count, video_view_count, edge_media_to_parent_comment.count,
 *     edge_media_preview_like.count, edge_media_to_caption.edges[0].node.text,
 *     taken_at_timestamp, is_video, owner, … }
 */
export async function classifyLooter2PostFetch(
  postUrl: string,
  options: { tier?: Looter2Tier } = {},
): Promise<Looter2PostFetchOutcome> {
  let headers: Record<string, string>;
  try {
    headers = await looter2RequestHeaders(options.tier);
  } catch (err) {
    // Budget exhaustion is the one "soft" failure that must surface as the
    // typed error (callers' fallback chains catch it and degrade to
    // oEmbed / yt-dlp); a missing key keeps the legacy null-ish contract.
    if (err instanceof Looter2BudgetExhaustedError) throw err;

    // `looter2RequestHeaders` throws for THREE distinct reasons, and this
    // branch used to log "RAPIDAPI_KEY not set" for all of them. That was
    // flatly false for the circuit-breaker case — once 5 consecutive network
    // failures tripped the breaker (see assertBreakerClosed), every /post
    // call logged a missing-env-var message the operator could not act on and
    // which actively misdirects whoever greps production next.
    if (err instanceof Looter2ProviderDegradedError) {
      console.warn(
        `[Looter2 /post] circuit breaker OPEN — fast-failing without a ` +
          `request (${postUrl}): ${err.message}`,
      );
      return { kind: "indeterminate", detail: "provider-degraded" };
    }
    console.warn(
      `[Looter2 /post] RAPIDAPI_KEY not set — skipping (${postUrl})`,
    );
    return { kind: "indeterminate", detail: "no-api-key" };
  }

  let res;
  try {
    res = await axios.get<Record<string, unknown>>(`${LOOTER2_BASE}/post`, {
      params: { url: postUrl },
      headers,
      timeout: TIMEOUT_MS,
      transformResponse: LOSSLESS_JSON_TRANSFORM,
    });
    recordLooter2Success();
  } catch (err) {
    // Route EVERY transport failure through the SAME classifier the other
    // three looter2 endpoints use (/id, /user-feeds, /reels all call
    // looter2RequestError). Before this, /post was the ONE endpoint that
    // never did — so a provider 402 became the untyped string
    // "request-failed:402", indistinguishable downstream from a timeout, a
    // 5xx, or a genuinely empty payload, and ALERT_CODES
    // .SCRAPE_PROVIDER_PAYMENT_REQUIRED could never fire for this path.
    //
    // looter2RequestError also owns breaker accounting AND RapidAPI header
    // capture, so the previous inline
    // `if (isNetworkFailure(err)) recordLooter2NetworkFailure()` is
    // deliberately GONE — keeping both would count ONE network failure TWICE
    // toward the 5-strike BREAKER_TRIP_THRESHOLD.
    const classified = looter2RequestError("/post", `url=${postUrl}`, err);

    // 402 / 429 THROW, matching the other three endpoints and the
    // Looter2BudgetExhaustedError precedent immediately above. These are the
    // two modes where the DISTINCTION is the whole point: a 402 means the
    // owner's plan is dead and no amount of retrying (or pasting a different
    // link) can help, while a 429 clears on its own. Collapsing either into
    // `indeterminate` is what made the user-facing "Try again in a moment"
    // copy a lie. Callers that only want the legacy null contract (see
    // fetchLooter2Post) already have to handle a thrown
    // Looter2BudgetExhaustedError, so this widens an existing shape rather
    // than inventing a new one.
    if (
      classified instanceof Looter2PaymentRequiredError ||
      classified instanceof Looter2RateLimitError
    ) {
      throw classified;
    }

    // Everything else stays a returned `indeterminate` exactly as before —
    // but with a detail that no longer erases HOW it failed. A TIMEOUT (no
    // `response`, axios code ECONNABORTED) is now distinguishable from an
    // HTTP 5xx and from the `empty-payload` case further down; all three used
    // to be reported to the user with identical retry advice.
    const axErr = isAxiosError(err) ? err : null;
    const status = axErr?.response?.status;
    const code = typeof axErr?.code === "string" ? axErr.code : null;
    const detail =
      status !== undefined
        ? `request-failed:${status}`
        : code
          ? `request-network:${code}`
          : "request-failed:n/a";
    console.warn(
      `[Looter2 /post] request failed (${detail}): ${classified.message}`,
    );
    return { kind: "indeterminate", detail };
  }

  const data = res.data ?? {};
  const topLevelKeys = Object.keys(data);

  // Error envelope: `{ status: false, errorMessage: "…" }`.
  // Verified live: this is the actual shape /post returns when the post
  // doesn't exist (or the URL is malformed). The legacy field name
  // `error`/`message` is still checked as a defensive fallback. This is the
  // ONE branch that is a REAL negative answer from the provider.
  if (data.status === false) {
    const errSnippet = truncateForLog(
      data.errorMessage ?? data.error ?? data.message ?? "<no error message>",
    );
    console.warn(
      `[Looter2 /post] bail=status-false (${errSnippet}) for ${postUrl}`,
    );
    return { kind: "confirmed-gone", detail: errSnippet };
  }

  // Legacy/generic error envelope at top-level (unwrapped layout).
  if (data.error || data.message) {
    const apiErr = truncateForLog(data.error ?? data.message);
    console.warn(
      `[Looter2 /post] bail=error-envelope (${apiErr}) for ${postUrl}`,
    );
    return { kind: "indeterminate", detail: `error-envelope:${apiErr}` };
  }

  // Unwrap — handles both FLAT and body-wrapped shapes.
  const payload = unwrapLooterResponse(data);
  const payloadKeys = Object.keys(payload);

  console.log(
    `[Looter2 /post] status=${res.status ?? "n/a"} topLevelKeys=[${topLevelKeys.join(",")}] ` +
      `payloadKeys=[${payloadKeys.slice(0, 16).join(",")}] for ${postUrl}`,
  );

  // A genuinely empty payload (no id, no thumbnail) means the lookup
  // ran but the upstream IG response was empty. Bail so the caller can
  // fall through to oEmbed / yt-dlp.
  if (payloadKeys.length === 0) {
    console.warn(
      `[Looter2 /post] bail=empty-payload for ${postUrl} (topLevelKeys=[${topLevelKeys.join(",")}])`,
    );
    return { kind: "indeterminate", detail: "empty-payload" };
  }

  // Some looter2 deployments echo errors inside the payload itself.
  if (typeof payload.error === "string") {
    const bodyErr = truncateForLog(payload.error);
    console.warn(
      `[Looter2 /post] bail=payload-error (${bodyErr}) for ${postUrl}`,
    );
    return { kind: "indeterminate", detail: `payload-error:${bodyErr}` };
  }

  return { kind: "ok", payload, ownerUsername: looter2OwnerUsername(payload) };
}

/** `owner.username` from a /post payload, trimmed; null when absent or blank. */
export function looter2OwnerUsername(payload: Record<string, unknown>): string | null {
  const owner = payload.owner as { username?: unknown } | null | undefined;
  const username = typeof owner?.username === "string" ? owner.username.trim() : "";
  return username || null;
}

/**
 * Fetch a single Instagram post / reel by URL via GET /post?url=…
 *
 * Returns the raw payload object on success, or `null` on:
 *   - `RAPIDAPI_KEY` missing (caller handles fallback)
 *   - The endpoint returns an error envelope (`{ status: false, errorMessage }`)
 *   - Network / timeout / non-2xx response, or an open circuit breaker
 *
 * Thin adapter over {@link classifyLooter2PostFetch}. The SIGNATURE is
 * deliberately unchanged — its existing callers keep the null contract for
 * every SOFT failure — but the set of typed errors that pass THROUGH it has
 * been widened from one to three: alongside the pre-existing
 * {@link Looter2BudgetExhaustedError}, a provider
 * {@link Looter2PaymentRequiredError} (402) and {@link Looter2RateLimitError}
 * (429) now propagate instead of being flattened to `null`.
 *
 * That widening is the POINT, not an accident: a caller that cannot tell a
 * billing denial from an empty payload is structurally unable to give honest
 * advice (or to avoid poisoning a negative cache with a failure that says
 * nothing about the post). Every caller on the throwing paths already
 * catches — see lib/inspiration/heal-thumbnail.ts,
 * lib/inspiration/transcript-recovery.ts (both of which classify billing as
 * explicitly NON-permanent), lib/sapient/resolve-video-url.ts, and
 * lib/scrape/fetch-single-video.ts.
 *
 * Prefer {@link classifyLooter2PostFetch} in new code when you need to know
 * WHY a lookup failed; this adapter exists for callers that genuinely do not.
 *
 * The mapper in {@link fetchInstagramPostViaRapidApi} (instagram-inspiration.ts)
 * is responsible for translating the payload into {@link RapidApiSinglePostResult}.
 */
export async function fetchLooter2Post(
  postUrl: string,
  options: { tier?: Looter2Tier } = {},
): Promise<Record<string, unknown> | null> {
  const outcome = await classifyLooter2PostFetch(postUrl, options);
  return outcome.kind === "ok" ? outcome.payload : null;
}

/**
 * Fetch a public Instagram profile by handle via GET /profile?username=…
 *
 * Wire shape (verified live, 2026-06-10, FLAT GraphQL "web profile" user):
 *   { status: true, id: "787132", username: "natgeo", full_name, biography,
 *     edge_followed_by: { count: 269348508 }, edge_follow: { count: 194 },
 *     is_business_account, profile_pic_url, … }
 *
 * Used by the follower-count sync (lib/sync/follower-sync.ts) to populate
 * ConnectedAccount.followersCount for PFM-connected accounts that have no
 * Graph API token.
 *
 * Returns the unwrapped payload on success, or `null` on:
 *   - `RAPIDAPI_KEY` missing (caller skips, keeps last-known-good)
 *   - The endpoint returns an error envelope (`{ status: false, … }`)
 *   - Network / non-2xx response or an empty payload
 *
 * Budget exhaustion ({@link Looter2BudgetExhaustedError}) propagates so the
 * caller can distinguish "deferred by budget" from "profile unavailable".
 */
export async function fetchLooter2Profile(
  handle: string,
  options: { tier?: Looter2Tier } = {},
): Promise<Record<string, unknown> | null> {
  // IG canonicalizes handles to lower-case server-side; pass the clean form
  // so the echoed-username check downstream is reliable.
  const cleanHandle = handle.replace(/^@/, "").trim().toLowerCase();
  if (!cleanHandle) return null;

  let headers: Record<string, string>;
  try {
    headers = await looter2RequestHeaders(options.tier);
  } catch (err) {
    // Budget exhaustion is the one "soft" failure that surfaces as the typed
    // error (callers defer to the next sync); a missing key returns null.
    if (err instanceof Looter2BudgetExhaustedError) throw err;
    console.warn(
      `[Looter2 /profile] RAPIDAPI_KEY not set — skipping (@${cleanHandle})`,
    );
    return null;
  }

  let res;
  try {
    res = await axios.get<Record<string, unknown>>(`${LOOTER2_BASE}/profile`, {
      params: { username: cleanHandle },
      headers,
      timeout: TIMEOUT_MS,
      transformResponse: LOSSLESS_JSON_TRANSFORM,
    });
    // Capture RapidAPI rate-limit headers — authoritative usage when present.
    captureRapidApiHeaders(LOOTER2_HOST, res.headers);
    recordLooter2Success();
  } catch (err) {
    if (isNetworkFailure(err)) {
      recordLooter2NetworkFailure(networkFailureCause(err));
    }
    const axErr = isAxiosError(err) ? err : null;
    const status = axErr?.response?.status;
    const message = truncateForLog(
      axErr?.response?.data?.message ??
        (err instanceof Error ? err.message : String(err)),
    );
    console.warn(
      `[Looter2 /profile] request failed (status=${status ?? "n/a"}): ${message} for @${cleanHandle}`,
    );
    return null;
  }

  const data = res.data ?? {};
  // Error envelope: `{ status: false, errorMessage: "…" }` (same contract
  // as /post — see fetchLooter2Post).
  if (data.status === false) {
    const errSnippet = truncateForLog(
      data.errorMessage ?? data.error ?? data.message ?? "<no error message>",
    );
    console.warn(
      `[Looter2 /profile] bail=status-false (${errSnippet}) for @${cleanHandle}`,
    );
    return null;
  }

  const payload = unwrapLooterResponse(data);
  if (Object.keys(payload).length === 0) {
    console.warn(`[Looter2 /profile] bail=empty-payload for @${cleanHandle}`);
    return null;
  }
  return payload;
}

/**
 * Fetch a creator's feed via GET /user-feeds?id=…
 *
 * `userId` is the numeric IG user_id (resolved via
 * {@link resolveInstagramUserId}). `count` is the max items to return
 * (looter2 caps at 50 per call per docs); `maxId` is the pagination
 * cursor returned in the previous response's `next_max_id`.
 *
 * Wire shape (verified live, FLAT)
 *   { items: [...], next_max_id: "...", more_available: true, attempts }
 *
 * Each item is the IG V1 media shape directly (NOT wrapped in `media`):
 *   { pk, id, code, taken_at, media_type, product_type, caption: { text },
 *     like_count, comment_count, play_count, image_versions2, video_versions }
 *
 * NOTE: /user-feeds DOES contain `play_count` for clip items live, even
 * though the public docs claim "only /reels has play_count". We map it
 * if present and fall back to 0 for static posts (image/carousel items
 * legitimately have no play_count — there's no view metric for them).
 *
 * Returns the items + pagination cursor. Network/auth errors throw so the
 * creator-feed path can surface a provider failure instead of misclassifying
 * it as a genuine empty account.
 */
export interface LooterFeedPage {
  /** Raw IG media items, untouched — caller maps to InspirationVideoData. */
  items: Array<Record<string, unknown>>;
  /** Pagination cursor for the next page; null when exhausted. */
  nextMaxId: string | null;
  /** True when looter2 reports more pages are available. */
  hasMore: boolean;
}

export async function fetchLooter2UserFeed(
  userId: string,
  options: { count?: number; maxId?: string; tier?: Looter2Tier } = {},
): Promise<LooterFeedPage> {
  const headers = await looter2RequestHeaders(options.tier);
  const params: Record<string, string | number> = {
    id: userId,
    count: Math.max(1, Math.min(options.count ?? 50, 50)),
  };
  if (options.maxId) params.max_id = options.maxId;

  let res;
  try {
    res = await axios.get<Record<string, unknown>>(
      `${LOOTER2_BASE}/user-feeds`,
      {
        params,
        headers,
        timeout: TIMEOUT_MS,
        transformResponse: LOSSLESS_JSON_TRANSFORM,
      },
    );
    captureRapidApiHeaders(LOOTER2_HOST, res.headers);
    recordLooter2Success();
  } catch (err) {
    throw looter2RequestError("/user-feeds", `id=${userId}`, err);
  }

  const data = res.data ?? {};
  if (data.status === false) {
    const apiErr = truncateForLog(
      data.errorMessage ?? data.error ?? data.message ?? "<no error message>",
    );
    throw new Error(
      `Looter2 /user-feeds returned status=false (id=${userId}): ${apiErr}`,
    );
  }
  if (data.error || data.message) {
    const apiErr = truncateForLog(data.error ?? data.message);
    throw new Error(
      `Looter2 /user-feeds returned error envelope (id=${userId}): ${apiErr}`,
    );
  }

  const payload = unwrapLooterResponse(data);
  const rawItems = payload.items;
  if (!Array.isArray(rawItems)) {
    throw new Error(
      `Looter2 /user-feeds malformed HTTP 200 response: expected items array ` +
        `(id=${userId}, keys=[${Object.keys(payload).join(",")}])`,
    );
  }
  const items = rawItems as Array<Record<string, unknown>>;

  const nextMaxIdRaw = payload.next_max_id;
  const nextMaxId =
    typeof nextMaxIdRaw === "string" && nextMaxIdRaw.trim() !== ""
      ? nextMaxIdRaw
      : typeof nextMaxIdRaw === "number"
        ? String(nextMaxIdRaw)
        : null;
  const hasMore = payload.more_available === true || Boolean(nextMaxId);

  return { items, nextMaxId, hasMore };
}

/**
 * Fetch a creator's reels-only feed via GET /reels?id=…
 *
 * This is the canonical endpoint for `play_count` per the looter2 docs —
 * /user-feeds and /post both serve play_count too in practice, but
 * /reels is the only feed that's documented to always include it AND
 * filters out non-reel content automatically. Use it as the primary
 * source of view counts when scraping creator content.
 *
 * Wire shape (verified live, FLAT)
 *   { items: [{ media: { pk, id, code, taken_at, play_count,
 *                         comment_count, like_count, video_versions,
 *                         image_versions2, caption: { text }, ... } }],
 *     paging_info: { max_id: "<cursor>", more_available: true },
 *     status: "ok", attempts: "1" }
 *
 * Items are wrapped in `media` — the mapper must unwrap one level. The
 * pagination cursor is `paging_info.max_id` (NOT `next_max_id` like
 * /user-feeds).
 *
 * `userId` is the numeric IG user_id; `count` caps at 50 per page.
 * Throws on network/auth failure; returns an empty page when the user
 * has no reels.
 */
export async function fetchLooter2Reels(
  userId: string,
  options: { count?: number; maxId?: string; tier?: Looter2Tier } = {},
): Promise<LooterFeedPage> {
  const headers = await looter2RequestHeaders(options.tier);
  const params: Record<string, string | number> = {
    id: userId,
    count: Math.max(1, Math.min(options.count ?? 50, 50)),
  };
  if (options.maxId) params.max_id = options.maxId;

  let res;
  try {
    res = await axios.get<Record<string, unknown>>(`${LOOTER2_BASE}/reels`, {
      params,
      headers,
      timeout: TIMEOUT_MS,
      transformResponse: LOSSLESS_JSON_TRANSFORM,
    });
    captureRapidApiHeaders(LOOTER2_HOST, res.headers);
    recordLooter2Success();
  } catch (err) {
    throw looter2RequestError("/reels", `id=${userId}`, err);
  }

  const data = res.data ?? {};
  // /reels returns `status: "ok"` (string) on success — only treat
  // explicit `false` as an error to avoid false positives.
  if (data.status === false) {
    const apiErr = truncateForLog(
      data.errorMessage ?? data.error ?? data.message ?? "<no error message>",
    );
    throw new Error(
      `Looter2 /reels returned status=false (id=${userId}): ${apiErr}`,
    );
  }

  const payload = unwrapLooterResponse(data);
  const rawItems = payload.items;
  if (!Array.isArray(rawItems)) {
    throw new Error(
      `Looter2 /reels malformed HTTP 200 response: expected items array ` +
        `(id=${userId}, keys=[${Object.keys(payload).join(",")}])`,
    );
  }
  // /reels wraps each item in a `media` envelope — unwrap one level so
  // the downstream mapper sees the same field set as /user-feeds.
  const items: Array<Record<string, unknown>> = rawItems
    .map((it: unknown) => {
      if (it && typeof it === "object" && !Array.isArray(it)) {
        const wrapped = it as Record<string, unknown>;
        if (
          wrapped.media &&
          typeof wrapped.media === "object" &&
          !Array.isArray(wrapped.media)
        ) {
          return wrapped.media as Record<string, unknown>;
        }
        return wrapped;
      }
      return null;
    })
    .filter((it): it is Record<string, unknown> => it !== null);

  // Pagination uses paging_info.{max_id, more_available} — distinct
  // from /user-feeds' top-level next_max_id / more_available.
  const pagingInfo = (payload.paging_info ?? null) as Record<string, unknown> | null;
  const maxIdRaw = pagingInfo?.max_id;
  const nextMaxId =
    typeof maxIdRaw === "string" && maxIdRaw.trim() !== ""
      ? maxIdRaw
      : typeof maxIdRaw === "number"
        ? String(maxIdRaw)
        : null;
  const hasMore = pagingInfo?.more_available === true || Boolean(nextMaxId);

  return { items, nextMaxId, hasMore };
}

/**
 * Convenience wrapper: looter2 returns "user not found" as a distinctive
 * error message — surface it as a tagged class so the creator-feed
 * caller can decide whether to retry with a fresh resolveInstagramUserId
 * call (in case the cached id is stale from a handle re-registration).
 */
export class LooterUserNotFoundError extends Error {
  readonly userId: string;
  constructor(userId: string, originalMessage: string) {
    super(`Looter2 reports user_id=${userId} does not exist: ${originalMessage}`);
    this.name = "LooterUserNotFoundError";
    this.userId = userId;
  }
}

/**
 * Heuristic — looter2's "user not found" payload is not strictly
 * specified, but consistent in practice. Match on a small set of
 * well-known phrases.
 */
export function isUserNotFoundMessage(message: string): boolean {
  const m = message.toLowerCase();
  return (
    m.includes("user not found") ||
    m.includes("user_id does not exist") ||
    m.includes("not a valid user") ||
    m.includes("user does not exist") ||
    m.includes("this post does not exist")
  );
}
