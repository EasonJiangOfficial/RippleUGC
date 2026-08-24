/**
 * Quota gate for tiktok-api23's `/api/download/*` endpoints.
 *
 * ## Why this is a SECOND gate and not a knob on tiktok-api23-budget.ts
 *
 * `lib/scrape/tiktok-api23-budget.ts` meters the plan-wide request quota
 * (200,000/month → ~6,000/day). The `/api/download/video` endpoint that
 * `resolveTikTokPlayableUrl` calls is ALSO subject to that quota, but it
 * carries a SEPARATE, far smaller quota of its own that the plan-wide gate
 * cannot see. A live response on 2026-08-21 carried BOTH, side by side:
 *
 *     x-ratelimit-download-endpoints-limit:     500
 *     x-ratelimit-download-endpoints-remaining: 461
 *     x-ratelimit-download-endpoints-reset:     53156
 *     x-ratelimit-requests-limit:               200000
 *     x-ratelimit-requests-remaining:           195961
 *     x-ratelimit-requests-reset:               1694756
 *
 * 500 is 0.25% of 200,000. The plan-wide gate is counting the wrong number
 * by a factor of 400, so nothing in this codebase stopped us blowing the
 * download quota while the day budget still read ~5% consumed.
 *
 * ## What "per period" is, and how it was determined
 *
 * From the live headers above, measured directly (not inferred from docs):
 *
 *   - `...-requests-reset: 1694756` s ≈ 19.6 days — the remainder of the
 *     MONTHLY plan window. Consistent with the 200,000/month plan.
 *   - `...-download-endpoints-reset: 53156` s ≈ 14.8 h — a DIFFERENT, much
 *     shorter window. It is strictly less than 86,400 s, and it is not equal
 *     to the monthly countdown, so the download quota is on its own
 *     sub-monthly window. 86,400 − 53,156 = 33,244 s ≈ 9.2 h elapsed at
 *     17:36 UTC, i.e. the window opened around 08:22 UTC — NOT at UTC
 *     midnight. So it is a rolling / subscription-anchored window, not a
 *     UTC-day window.
 *
 * A single sample cannot prove the window LENGTH is exactly 24 h (any length
 * ≥ 53,156 s fits). It rules out hourly, and it rules out monthly. Rather
 * than guess, this module does not depend on the answer at all: it treats
 * the `-reset` header as the authority on when the window ends, by storing
 * the captured quota snapshot in Redis with a TTL of exactly `reset`
 * seconds. When the provider's window rolls, the snapshot expires by itself
 * and the budget refills, whatever the length turns out to be. The only
 * place a length assumption survives is the cold-start fallback below, which
 * assumes a day and is derated for the misalignment.
 *
 * ## Where the number comes from at check time
 *
 * 1. The Redis snapshot written from the response headers of the LAST
 *    download call, adjusted by our own calls since that capture. This is
 *    the provider's own count and is preferred whenever it is present —
 *    the plan can change under us, exactly as the looter2 monthly limit did.
 * 2. Cold start only (no snapshot yet, or the window just rolled): the local
 *    per-UTC-day counter for {@link TIKTOK_DOWNLOAD_PROVIDER_ID} against
 *    {@link COLD_START_LIMIT}. That limit is HALF the observed 500 because a
 *    UTC-day counter is misaligned with the provider's non-midnight window,
 *    so an undereated day counter could permit up to two windows' worth of
 *    calls inside one provider window. In practice this rung governs at most
 *    the first call of a window, because that call's response immediately
 *    installs a snapshot.
 *
 * ## Tiers (same shape as lib/scrape/looter2-budget.ts)
 *
 *   - "interactive" — first-play mirroring (lib/inspiration/video-mirror.ts).
 *     A user is staring at a video that will not play. Blocked at 100%.
 *   - "bulk" — transcripts (lib/transcription.ts). A background worker job
 *     with no one watching. Blocked at {@link BULK_BLOCK_FRACTION} of the
 *     limit, so the top 20% (100 of 500) is reserved for playback and
 *     transcripts can never starve it.
 *
 * ## Fail-open contract
 *
 * Mirrors every other budget module here: a Redis error on the read side
 * logs a warning and ALLOWS the request. This is a cost guard, not a
 * correctness guard; a counter hiccup must never break scraping.
 */
import { getPublisher } from "@/lib/redis-pubsub";
import { incrUsage, readUsageStrict } from "@/lib/capacity/counters";
import type { HealthAlertRow } from "@/lib/email/admin-alerts";

/** Counter id for our own per-day tally of download-endpoint calls. */
export const TIKTOK_DOWNLOAD_PROVIDER_ID = "rapidapi:tiktok-api23:download";

/** Redis key holding the last captured quota snapshot for the endpoints. */
export const DOWNLOAD_QUOTA_SNAPSHOT_KEY =
  "rapidapi:tiktok-api23:download-quota";

/** Priority tier — see the module doc. Transcripts are the bulk tier. */
export type TikTokDownloadTier = "interactive" | "bulk";

/** Observed live limit, used only until a real header lands. */
export const OBSERVED_DOWNLOAD_LIMIT = 500;

/**
 * Cold-start ceiling for the local UTC-day counter: half the observed 500,
 * because a UTC-day bucket is misaligned with the provider's non-midnight
 * window (see the module doc). Governs at most the first call of a window.
 */
const COLD_START_LIMIT = Math.floor(OBSERVED_DOWNLOAD_LIMIT / 2);

/** Bulk (transcripts) is blocked at this fraction; playback keeps the rest. */
export const BULK_BLOCK_FRACTION = 0.8;

/** Alert dedupe keys outlive the UTC day they guard (mirrors day counters). */
const ALERT_DEDUPE_TTL_SECONDS = 48 * 60 * 60;

/** Clamp for the snapshot TTL taken from the `-reset` header, in seconds. */
const MIN_SNAPSHOT_TTL_SECONDS = 60;
const MAX_SNAPSHOT_TTL_SECONDS = 48 * 60 * 60;

/** A positive finite number from an env string, else null. */
function parsePositive(v: string | undefined): number | null {
  if (v === undefined || v.trim() === "") return null;
  const n = Number(v.trim());
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * The explicit ops override, when set. Absent, the limit comes from the
 * response headers (preferred) or {@link COLD_START_LIMIT}.
 */
function envLimit(): number | null {
  const explicit = parsePositive(
    process.env.RAPIDAPI_TIKTOK_DOWNLOAD_ENDPOINTS_LIMIT,
  );
  return explicit === null ? null : Math.max(1, Math.floor(explicit));
}

/** The spend ceiling for `tier` given a resolved period limit. */
export function tierThreshold(tier: TikTokDownloadTier, limit: number): number {
  return tier === "bulk" ? Math.floor(limit * BULK_BLOCK_FRACTION) : limit;
}

/** Result of a budget check. `spent` is the best available count for the period. */
export interface TikTokDownloadBudgetCheck {
  allowed: boolean;
  spent: number;
  limit: number;
  /** True when `spent`/`limit` came from the provider's own headers. */
  fromHeaders: boolean;
}

/** Typed error thrown by the request gate when the tier's quota is spent. */
export class TikTokDownloadBudgetExhaustedError extends Error {
  readonly tier: TikTokDownloadTier;
  readonly spent: number;
  readonly limit: number;
  constructor(tier: TikTokDownloadTier, spent: number, limit: number) {
    super(
      `tiktok-api23 download-endpoint quota exhausted for tier=${tier} ` +
        `(spent=${spent}, periodLimit=${limit}, ` +
        `tierCeiling=${tierThreshold(tier, limit)})`,
    );
    this.name = "TikTokDownloadBudgetExhaustedError";
    this.tier = tier;
    this.spent = spent;
    this.limit = limit;
  }
}

interface QuotaSnapshot {
  /** `x-ratelimit-download-endpoints-remaining` at capture time. */
  remaining: number;
  /** `x-ratelimit-download-endpoints-limit` at capture time. */
  limit: number;
  /** Our own day-counter value at capture time, to age the snapshot. */
  localAtCapture: number;
  capturedAt: string;
}

function parseSnapshot(raw: string | null): QuotaSnapshot | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<QuotaSnapshot>;
    if (
      typeof v.remaining !== "number" ||
      typeof v.limit !== "number" ||
      typeof v.localAtCapture !== "number" ||
      !Number.isFinite(v.remaining) ||
      !Number.isFinite(v.limit) ||
      v.limit <= 0
    ) {
      return null;
    }
    return {
      remaining: Math.max(0, Math.floor(v.remaining)),
      limit: Math.max(1, Math.floor(v.limit)),
      localAtCapture: Math.max(0, Math.floor(v.localAtCapture)),
      capturedAt: typeof v.capturedAt === "string" ? v.capturedAt : "",
    };
  } catch {
    return null;
  }
}

/**
 * Count one download-endpoint call against our own per-day counter.
 * Fire-and-forget, exactly like `meterRapidApiRequest`.
 */
export function meterTikTokDownloadRequest(): void {
  void incrUsage(TIKTOK_DOWNLOAD_PROVIDER_ID, 1, "day");
}

/**
 * Store the quota reported by a `/api/download/*` response so the next check
 * uses the PROVIDER's count instead of ours. The snapshot's Redis TTL is the
 * `-reset` header, so it disappears the moment the provider's window rolls
 * and the budget refills by itself, whatever that window's length is.
 *
 * Best-effort: a missing header, an unreadable counter, or a Redis error is
 * silently ignored and the local counter keeps governing.
 */
export async function captureDownloadQuotaHeaders(
  headers: unknown,
): Promise<void> {
  const remaining = readHeaderNumber(
    headers,
    "x-ratelimit-download-endpoints-remaining",
  );
  const limit = readHeaderNumber(headers, "x-ratelimit-download-endpoints-limit");
  if (remaining === null || limit === null || limit <= 0) return;

  const reset = readHeaderNumber(headers, "x-ratelimit-download-endpoints-reset");
  const ttl = Math.min(
    MAX_SNAPSHOT_TTL_SECONDS,
    Math.max(MIN_SNAPSHOT_TTL_SECONDS, Math.floor(reset ?? 0)),
  );

  try {
    const localAtCapture = await readUsageStrict(
      TIKTOK_DOWNLOAD_PROVIDER_ID,
      "day",
    );
    const payload: QuotaSnapshot = {
      remaining,
      limit,
      localAtCapture,
      capturedAt: new Date().toISOString(),
    };
    await getPublisher().set(
      DOWNLOAD_QUOTA_SNAPSHOT_KEY,
      JSON.stringify(payload),
      "EX",
      ttl,
    );
  } catch (err) {
    console.warn(
      "[tiktok-download-budget] failed to store quota snapshot:",
      err instanceof Error ? err.message : String(err),
    );
  }
}

/**
 * Check whether one more download-endpoint call is allowed for `tier`.
 *
 * Prefers the provider's own header snapshot, aged by our calls since it was
 * captured; falls back to the local per-day counter when no snapshot is
 * live. Fail-open (allowed, with a warn log) on any Redis error.
 */
export async function checkTikTokDownloadBudget(
  tier: TikTokDownloadTier,
): Promise<TikTokDownloadBudgetCheck> {
  const override = envLimit();

  let snapshotRaw: string | null;
  let localNow: number;
  try {
    const redis = getPublisher();
    snapshotRaw = await redis.get(DOWNLOAD_QUOTA_SNAPSHOT_KEY);
    localNow = await readUsageStrict(TIKTOK_DOWNLOAD_PROVIDER_ID, "day");
  } catch (err) {
    console.warn(
      `[tiktok-download-budget] Redis unreadable — failing OPEN (tier=${tier}):`,
      err instanceof Error ? err.message : String(err),
    );
    return {
      allowed: true,
      spent: 0,
      limit: override ?? OBSERVED_DOWNLOAD_LIMIT,
      fromHeaders: false,
    };
  }

  const snapshot = parseSnapshot(snapshotRaw);
  if (snapshot) {
    // Calls we have made since the capture. Clamped at 0: a UTC-day rollover
    // restarts the local counter, which would otherwise read as negative.
    const since = Math.max(0, localNow - snapshot.localAtCapture);
    const limit = override ?? snapshot.limit;
    const spent = Math.min(
      limit,
      Math.max(0, snapshot.limit - snapshot.remaining) + since,
    );
    return {
      allowed: spent < tierThreshold(tier, limit),
      spent,
      limit,
      fromHeaders: true,
    };
  }

  const limit = override ?? COLD_START_LIMIT;
  return {
    allowed: localNow < tierThreshold(tier, limit),
    spent: localNow,
    limit,
    fromHeaders: false,
  };
}

/**
 * The request gate: throws {@link TikTokDownloadBudgetExhaustedError} when
 * the tier's quota is spent, otherwise resolves. On the period's FIRST
 * blocked request per tier it also fires an admin alert (fire-and-forget,
 * deduped via Redis SET NX EX so at most one email per tier per UTC day).
 */
export async function ensureTikTokDownloadBudget(
  tier: TikTokDownloadTier,
): Promise<void> {
  const check = await checkTikTokDownloadBudget(tier);
  if (check.allowed) return;
  // Fire-and-forget — alerting must never delay or break the gate. The
  // helper handles its own errors; the extra .catch is a defensive net.
  void alertQuotaExhausted(tier, check).catch(() => {});
  throw new TikTokDownloadBudgetExhaustedError(tier, check.spent, check.limit);
}

/**
 * Send the once-per-day admin alert for an exhausted tier — same severity
 * logic as looter2-budget.ts and tiktok-api23-budget.ts:
 *   - interactive → CRITICAL immediate email (playback is user-facing);
 *   - bulk → WARN row through the system-health digest (transcripts defer).
 *
 * Deduped via Redis SET NX EX
 * (`tiktok-download-budget:alert:<tier>:<YYYY-MM-DD>`), so only the first
 * blocked request of the day enqueues an email. Best-effort: every failure
 * is logged and swallowed.
 */
async function alertQuotaExhausted(
  tier: TikTokDownloadTier,
  check: TikTokDownloadBudgetCheck,
): Promise<void> {
  try {
    const day = new Date().toISOString().slice(0, 10);
    const redis = getPublisher();
    const claimed = await redis.set(
      `tiktok-download-budget:alert:${tier}:${day}`,
      "1",
      "EX",
      ALERT_DEDUPE_TTL_SECONDS,
      "NX",
    );
    if (claimed !== "OK") return; // someone already alerted today

    // Lazy import keeps the email/outbox (and its Prisma surface) out of the
    // scrape hot path's import graph — it only loads on the first blocked
    // request of a day.
    const { sendCriticalAlert, sendHealthAlertDigest } = await import(
      "@/lib/email/admin-alerts"
    );

    const source = check.fromHeaders ? "provider headers" : "local counter";
    const row: HealthAlertRow = {
      id: `tiktok-download-quota-${tier}-${day}`,
      severity: tier === "interactive" ? "CRITICAL" : "WARN",
      source: "tiktok-download-budget",
      code:
        tier === "interactive"
          ? "download-quota-exhausted"
          : "download-quota-bulk-ceiling",
      message:
        tier === "interactive"
          ? `tiktok-api23 DOWNLOAD-endpoint quota fully exhausted (${check.spent}/${check.limit} calls, per ${source}). ` +
            `Inspiration video playback cannot resolve new TikTok sources until the provider window resets. ` +
            `This quota is SEPARATE from the 200,000/month plan quota, so the daily budget gate will still look healthy. ` +
            `Raise RAPIDAPI_TIKTOK_DOWNLOAD_ENDPOINTS_LIMIT only if the plan's download allowance actually changed.`
          : `tiktok-api23 download-endpoint quota hit its ${Math.round(BULK_BLOCK_FRACTION * 100)}% bulk ceiling ` +
            `(${check.spent}/${check.limit} calls, per ${source}). TikTok transcripts are deferred; ` +
            `the remaining headroom is reserved for inspiration video playback.`,
      occurrenceCount: 1,
      lastSeenAt: new Date(),
    };

    if (tier === "interactive") {
      await sendCriticalAlert(row);
    } else {
      await sendHealthAlertDigest([row], `tiktok-download-quota-bulk:${day}`);
    }
  } catch (err) {
    console.warn(
      `[tiktok-download-budget] failed to send ${tier} quota alert:`,
      err instanceof Error ? err.message : String(err),
    );
  }
}

/**
 * Read a numeric HTTP header from either a fetch `Headers` instance or a
 * plain record (axios). Returns null when absent or non-numeric. Same shape
 * as lib/capacity/instrument.ts's private reader.
 */
function readHeaderNumber(headers: unknown, name: string): number | null {
  let raw: string | null = null;
  if (
    headers &&
    typeof headers === "object" &&
    typeof (headers as { get?: unknown }).get === "function"
  ) {
    raw = (headers as { get(n: string): string | null }).get(name);
  } else if (headers && typeof headers === "object") {
    const rec = headers as Record<string, unknown>;
    const v = rec[name] ?? rec[name.toLowerCase()];
    if (typeof v === "string") raw = v;
    else if (typeof v === "number") raw = String(v);
    else if (Array.isArray(v) && typeof v[0] === "string") raw = v[0];
  }
  if (raw === null || raw === undefined) return null;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : null;
}
