/**
 * Daily QUOTA-UNIT budget for the YouTube Data API v3.
 *
 * Mirrors lib/scrape/looter2-budget.ts and lib/scrape/tiktok-api23-budget.ts
 * — same two-tier gate, same fail-open contract, same once-per-day admin
 * alert — with ONE structural difference that operators must internalise:
 *
 *   ⛔ THE UNIT OF SPEND IS A QUOTA UNIT, NOT A CALL.
 *
 * Google grants a project 10,000 units/day (hard cap, resets at midnight
 * US/Pacific). Costs are wildly uneven:
 *
 *     channels.list        1 unit
 *     playlistItems.list   1 unit   (up to 50 items)
 *     videos.list          1 unit   (up to 50 ids)
 *     search.list        100 units  ⛔ never used — see youtube-inspiration.ts
 *
 * So this module meters and gates in UNITS. `ensureYouTubeUnitBudget(tier, n)`
 * takes the cost of the call it is about to authorise; every caller passes the
 * endpoint's real cost rather than 1. A future endpoint that costs 100 is
 * therefore gated correctly by construction instead of appearing as one call.
 *
 * The refresh path costs 3 units per creator (channels + playlistItems +
 * videos), so a full 288-creator corpus pass is ~864 units — under 9% of a
 * day. A single `search.list` loop would burn the whole day in 100 calls,
 * which is why that endpoint is structurally unreachable rather than merely
 * discouraged.
 *
 * Spend source: the per-day Redis counter written by `meterYouTubeApiUnits`
 * (lib/capacity/instrument.ts) → `incrUsage(YOUTUBE_DATA_PROVIDER_ID, units,
 * "day")` → `usage:google:youtube-data-v3:<YYYY-MM-DD>`, 48 h TTL
 * (lib/capacity/counters.ts).
 *
 * Daily-limit resolution
 * ──────────────────────
 *   1. `YOUTUBE_DATA_API_DAILY_UNIT_LIMIT` env when a positive number — the
 *      explicit ops knob (raise it only after Google grants a quota increase;
 *      raising it past the real grant just moves the failure from our gate to
 *      a 403 `quotaExceeded`, which is strictly worse).
 *   2. Hard fallback 9,000 = 10,000 × 0.9. The ×0.9 derate absorbs the
 *      inherent raciness of a check-then-increment gate and leaves headroom
 *      for anything else in the Google Cloud project that spends this quota.
 *
 * Fail-open contract (identical to the two RapidAPI budgets): a Redis error
 * on the read side logs a warning and ALLOWS the request — this is a cost
 * guard, not a correctness guard.
 *
 * ─── The 403 backstop ──────────────────────────────────────────────────────
 * Our counter is a local estimate. Google's is authoritative, and other
 * clients of the same Cloud project spend the same 10,000. When Google
 * answers 403 `quotaExceeded`, {@link burnRemainingYouTubeBudget} pushes the
 * local counter to the ceiling so every subsequent check today refuses
 * immediately instead of re-learning the same 403 once per creator.
 */
import { getPublisher } from "@/lib/redis-pubsub";
import { readUsageStrict } from "@/lib/capacity/counters";
import { meterYouTubeApiUnits } from "@/lib/capacity/instrument";
import type { HealthAlertRow } from "@/lib/email/admin-alerts";

/** Provider id — also the Redis counter key prefix (see capacity/counters). */
export const YOUTUBE_DATA_PROVIDER_ID = "google:youtube-data-v3";

/** Priority tier for a YouTube Data API call. Same shape as Looter2Tier. */
export type YouTubeDataTier = "interactive" | "bulk";

/** 10,000 units/day granted by Google, derated 10% (see module doc). */
const HARD_FALLBACK_DAILY_UNITS = 9000;

/** Bulk requests are blocked at this fraction of the daily unit limit. */
const BULK_BLOCK_FRACTION = 0.8;

/** Alert dedupe keys outlive the UTC day they guard (mirrors day counters). */
const ALERT_DEDUPE_TTL_SECONDS = 48 * 60 * 60;

/** A positive finite number from an env string, else null. */
function parsePositive(v: string | undefined): number | null {
  if (v === undefined || v.trim() === "") return null;
  const n = Number(v.trim());
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** Today's unit budget. See the module doc; always a positive integer. */
export function dailyUnitLimit(): number {
  const explicit = parsePositive(process.env.YOUTUBE_DATA_API_DAILY_UNIT_LIMIT);
  if (explicit !== null) return Math.max(1, Math.floor(explicit));
  return HARD_FALLBACK_DAILY_UNITS;
}

/** The spend ceiling for `tier` given a resolved daily unit limit. */
export function tierUnitThreshold(tier: YouTubeDataTier, limit: number): number {
  return tier === "bulk" ? Math.floor(limit * BULK_BLOCK_FRACTION) : limit;
}

/** Result of a budget check — `spent` is today's metered unit count. */
export interface YouTubeBudgetCheck {
  allowed: boolean;
  spent: number;
  limit: number;
}

/** Typed error thrown by the gate when the tier's unit budget is spent. */
export class YouTubeUnitBudgetExhaustedError extends Error {
  readonly tier: YouTubeDataTier;
  readonly spent: number;
  readonly limit: number;
  constructor(tier: YouTubeDataTier, spent: number, limit: number) {
    super(
      `YouTube Data API daily unit budget exhausted for tier=${tier} ` +
        `(spent=${spent}, dailyUnitLimit=${limit}, ` +
        `tierCeiling=${tierUnitThreshold(tier, limit)})`,
    );
    this.name = "YouTubeUnitBudgetExhaustedError";
    this.tier = tier;
    this.spent = spent;
    this.limit = limit;
  }
}

/**
 * Check whether `units` more of quota may be spent for `tier` today.
 * Fail-open (allowed, with a warn log) on any Redis error.
 */
export async function checkYouTubeUnitBudget(
  tier: YouTubeDataTier,
  units: number,
): Promise<YouTubeBudgetCheck> {
  const limit = dailyUnitLimit();

  let spent: number;
  try {
    spent = await readUsageStrict(YOUTUBE_DATA_PROVIDER_ID, "day");
  } catch (err) {
    console.warn(
      `[youtube-data-budget] Redis unreadable — failing OPEN (tier=${tier}):`,
      err instanceof Error ? err.message : String(err),
    );
    return { allowed: true, spent: 0, limit };
  }

  return {
    allowed: spent + Math.max(1, units) <= tierUnitThreshold(tier, limit),
    spent,
    limit,
  };
}

/**
 * The request gate: throws {@link YouTubeUnitBudgetExhaustedError} when
 * spending `units` would cross the tier's ceiling. On the day's FIRST block
 * per tier it also fires an admin alert (fire-and-forget, Redis SET NX EX
 * deduped, at most one per tier per UTC day).
 */
export async function ensureYouTubeUnitBudget(
  tier: YouTubeDataTier,
  units: number,
): Promise<void> {
  const check = await checkYouTubeUnitBudget(tier, units);
  if (check.allowed) return;
  void alertBudgetExhausted(tier, check).catch(() => {});
  throw new YouTubeUnitBudgetExhaustedError(tier, check.spent, check.limit);
}

/**
 * Google said 403 `quotaExceeded` — its counter is authoritative and ours was
 * behind. Push the local day counter to the ceiling so the rest of today's
 * calls are refused by the cheap local gate instead of re-discovering the
 * same 403 once per creator. Best-effort and fire-and-forget.
 */
export function burnRemainingYouTubeBudget(): void {
  meterYouTubeApiUnits(dailyUnitLimit());
}

/**
 * Once-per-day admin alert for an exhausted tier — bulk is a WARN digest row
 * (deferred syncs), interactive is a CRITICAL email (user-facing refreshes
 * degraded). Mirrors looter2-budget.ts's alert exactly.
 */
async function alertBudgetExhausted(
  tier: YouTubeDataTier,
  check: YouTubeBudgetCheck,
): Promise<void> {
  try {
    const day = new Date().toISOString().slice(0, 10);
    const redis = getPublisher();
    const claimed = await redis.set(
      `youtube-data:budget-alert:${tier}:${day}`,
      "1",
      "EX",
      ALERT_DEDUPE_TTL_SECONDS,
      "NX",
    );
    if (claimed !== "OK") return;

    const { sendCriticalAlert, sendHealthAlertDigest } = await import(
      "@/lib/email/admin-alerts"
    );

    const row: HealthAlertRow = {
      id: `youtube-data-budget-${tier}-${day}`,
      severity: tier === "interactive" ? "CRITICAL" : "WARN",
      source: "youtube-data-budget",
      code:
        tier === "interactive"
          ? "interactive-budget-exhausted"
          : "bulk-budget-exhausted",
      message:
        tier === "interactive"
          ? `YouTube Data API daily QUOTA UNITS fully exhausted (${check.spent}/${check.limit} units). ` +
            `User-facing YouTube creator refreshes are skipped until Google's quota resets at midnight US/Pacific. ` +
            `Raise YOUTUBE_DATA_API_DAILY_UNIT_LIMIT only if Google granted a quota increase.`
          : `YouTube Data API bulk budget hit its ${Math.round(BULK_BLOCK_FRACTION * 100)}% daily unit ceiling ` +
            `(${check.spent}/${check.limit} units). Rotation / daily-sync YouTube refreshes are deferred to tomorrow; ` +
            `the remaining headroom is reserved for user-triggered refreshes.`,
      occurrenceCount: 1,
      lastSeenAt: new Date(),
    };

    if (tier === "interactive") {
      await sendCriticalAlert(row);
    } else {
      await sendHealthAlertDigest([row], `youtube-data-budget-bulk:${day}`);
    }
  } catch (err) {
    console.warn(
      `[youtube-data-budget] failed to send ${tier} budget alert:`,
      err instanceof Error ? err.message : String(err),
    );
  }
}
