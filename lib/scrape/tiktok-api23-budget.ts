/**
 * Daily call budget for the RapidAPI `tiktok-api23` provider (PR-A item 9).
 *
 * Mirrors lib/scrape/looter2-budget.ts exactly — same two-tier gate, same
 * fail-open contract, same alert pattern — scoped to the tiktok-api23
 * provider instead of instagram-looter2. See that module's doc comment for
 * the full rationale; only the provider-specific numbers differ here.
 *
 *   - "bulk" (cron/discovery paths — hashtag discovery, rotation/daily-sync
 *     TikTok fallback calls) is blocked once today's spend reaches 80% of
 *     the daily limit — the remaining 20% is reserved headroom for users.
 *   - "interactive" (user-triggered creator refresh) is only blocked at
 *     100% of the daily limit.
 *
 * Spend source: the per-day Redis counter written by `meterRapidApiRequest`
 * (lib/capacity/instrument.ts) — VERIFIED (2026-07) the exact key it writes
 * for this provider id: `meterRapidApiRequest("rapidapi:tiktok-api23")` →
 * `incrUsage("rapidapi:tiktok-api23", 1, "day")` →
 * `usage:rapidapi:tiktok-api23:<YYYY-MM-DD>` (lib/capacity/counters.ts
 * `usageKey`), 48h TTL. This module reads that SAME key family via
 * `readUsageStrict(TIKTOK_API23_PROVIDER_ID, "day")` — it does not invent a
 * new key.
 *
 * Daily-limit resolution (mirrors looter2-budget.ts's derivation)
 * ──────────────────────────────────────────────────────────────
 *   1. `RAPIDAPI_TIKTOK_API23_DAILY_LIMIT` env when set to a positive
 *      number — the explicit ops knob.
 *   2. Derived from the SAME monthly knob lib/capacity/limits.ts resolves
 *      (`RAPIDAPI_TIKTOK_API23_MONTHLY_LIMIT`): floor(monthly / 30 × 0.9).
 *      The ×0.9 derate absorbs 31-day months and the inherent raciness of a
 *      check-then-increment gate.
 *   3. Hard fallback floor(200,000 / 30 × 0.9) = 6,000/day — the contracted
 *      Pro plan (per this PR's brief). NOTE: we deliberately do NOT derive
 *      from lib/capacity/limits.ts' built-in 100,000 default for this same
 *      provider id — that figure is a placeholder ("CONFIRM real contracted
 *      value"), and deriving from it would yield a 3,000/day budget that
 *      undershoots the real 200k/month Pro plan. Mirrors looter2-budget.ts's
 *      identical reasoning for the identical placeholder trap.
 *
 * Fail-open contract: a Redis error on the read side logs a warning and
 * ALLOWS the request — this is a cost guard, not a correctness guard; a
 * counter hiccup must never break scraping.
 */
import { getPublisher } from "@/lib/redis-pubsub";
import { readUsageStrict } from "@/lib/capacity/counters";
import type { HealthAlertRow } from "@/lib/email/admin-alerts";

/** Provider id — also the Redis counter key prefix (see capacity/counters). */
export const TIKTOK_API23_PROVIDER_ID = "rapidapi:tiktok-api23";

/** Priority tier for a tiktok-api23 request — see module doc for thresholds. */
export type TikTokApi23Tier = "interactive" | "bulk" | "warm";

/** floor(200,000 / 30 × 0.9) — the contracted Pro plan's derated daily share. */
const HARD_FALLBACK_DAILY_LIMIT = 6000;

/** Bulk requests are blocked at this fraction of the daily limit. */
const BULK_BLOCK_FRACTION = 0.8;

/**
 * WARM requests — speculative pre-play mirroring (`warm-at-ingest` and the
 * backfill script, see lib/inspiration/warm-mirror.ts) — are blocked at this
 * much lower fraction, i.e. 2,700 of the 6,000/day default.
 *
 * ## Why a THIRD tier and not just "bulk"
 *
 * Warm work is the only tier that is **purely speculative**: nobody is waiting
 * on it, and a video it fails to mirror is exactly as playable as it was
 * before (the cold play path is untouched — see
 * lib/inspiration/video-mirror.ts#shouldEnqueueVideoMirror, which deliberately
 * ignores the warm cooldown column). Everything in `bulk` by contrast is
 * feeding a surface a user is about to look at: hashtag discovery fills the
 * trending feed, the rotation/daily-sync fallback keeps creator cards current.
 * Spending the bulk allowance on speculation would starve the jobs that
 * actually populate the product.
 *
 * ## Why the ceiling is on TOTAL day spend, not on a warm-only counter
 *
 * The gate reads the SAME `usage:rapidapi:tiktok-api23:<date>` counter every
 * other tier reads, so the warm ceiling is a ceiling on the day's *combined*
 * spend. That makes the warm allowance self-adjusting rather than fixed: on a
 * quiet day (measured baseline ≈ 950–1,050 live calls/day) warm gets
 * ~1,650 calls; on a heavy scraping day it automatically yields. A dedicated
 * warm-only counter would have had the opposite, wrong property — it would
 * keep spending its full private allowance precisely on the days the shared
 * provider ceiling is under the most pressure.
 *
 * 0.45 was chosen so the three ceilings stack with real gaps between them:
 * warm stops at 2,700, bulk at 4,800, interactive at 6,000. A warm backfill
 * therefore halts with ~2,100 calls of bulk headroom still untouched, which is
 * the property that makes "a backfill can never break live scraping" true by
 * construction rather than by careful operation.
 */
const WARM_BLOCK_FRACTION = 0.45;

/** Alert dedupe keys outlive the UTC day they guard (mirrors day counters). */
const ALERT_DEDUPE_TTL_SECONDS = 48 * 60 * 60;

/** A positive finite number from an env string, else null. */
function parsePositive(v: string | undefined): number | null {
  if (v === undefined || v.trim() === "") return null;
  const n = Number(v.trim());
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * Resolve today's call budget. See the module doc for the full derivation;
 * always returns a positive integer.
 */
export function dailyLimit(): number {
  const explicit = parsePositive(process.env.RAPIDAPI_TIKTOK_API23_DAILY_LIMIT);
  if (explicit !== null) return Math.max(1, Math.floor(explicit));

  const monthly = parsePositive(process.env.RAPIDAPI_TIKTOK_API23_MONTHLY_LIMIT);
  if (monthly !== null) return Math.max(1, Math.floor((monthly / 30) * 0.9));

  return HARD_FALLBACK_DAILY_LIMIT;
}

/** The spend ceiling for `tier` given a resolved daily limit. */
export function tierThreshold(tier: TikTokApi23Tier, limit: number): number {
  if (tier === "warm") return Math.floor(limit * WARM_BLOCK_FRACTION);
  if (tier === "bulk") return Math.floor(limit * BULK_BLOCK_FRACTION);
  return limit;
}

/** Result of a budget check — `spent` is today's metered request count. */
export interface TikTokApi23BudgetCheck {
  allowed: boolean;
  spent: number;
  limit: number;
}

/** Typed error thrown by the request gate when the tier's budget is spent. */
export class TikTokApi23BudgetExhaustedError extends Error {
  readonly tier: TikTokApi23Tier;
  readonly spent: number;
  readonly limit: number;
  constructor(tier: TikTokApi23Tier, spent: number, limit: number) {
    super(
      `tiktok-api23 daily call budget exhausted for tier=${tier} ` +
        `(spent=${spent}, dailyLimit=${limit}, ` +
        `tierCeiling=${tierThreshold(tier, limit)})`,
    );
    this.name = "TikTokApi23BudgetExhaustedError";
    this.tier = tier;
    this.spent = spent;
    this.limit = limit;
  }
}

/**
 * Check whether one more tiktok-api23 request is allowed for `tier` today.
 *
 * Reads today's spend from the per-day counter; BULK is blocked at 80% of
 * the daily limit, INTERACTIVE at 100%. Fail-open (allowed, with a warn log)
 * on any Redis error — never break scraping over a counter hiccup.
 */
export async function checkTikTokApi23Budget(
  tier: TikTokApi23Tier,
): Promise<TikTokApi23BudgetCheck> {
  const limit = dailyLimit();

  let spent: number;
  try {
    spent = await readUsageStrict(TIKTOK_API23_PROVIDER_ID, "day");
  } catch (err) {
    console.warn(
      `[tiktok-api23-budget] Redis unreadable — failing OPEN (tier=${tier}):`,
      err instanceof Error ? err.message : String(err),
    );
    return { allowed: true, spent: 0, limit };
  }

  return { allowed: spent < tierThreshold(tier, limit), spent, limit };
}

/**
 * The request gate: throws {@link TikTokApi23BudgetExhaustedError} when the
 * tier's budget is spent, otherwise resolves. On the day's FIRST blocked
 * request per tier it also fires an admin alert (fire-and-forget, deduped
 * via Redis SET NX EX so at most one email per tier per UTC day).
 */
export async function ensureTikTokApi23Budget(
  tier: TikTokApi23Tier,
): Promise<void> {
  const check = await checkTikTokApi23Budget(tier);
  if (check.allowed) return;
  // The WARM tier deliberately raises NO alert. Hitting the warm ceiling is
  // this tier's DESIGNED steady state, not an incident: warm work is
  // speculative pre-play mirroring that is supposed to consume its allowance
  // and stop, every day, for as long as there is a cold corpus left. Alerting
  // on it would file a guaranteed daily email that means "the system worked",
  // which is exactly how an alert channel gets tuned out. The bulk and
  // interactive ceilings keep their alerts — those genuinely do mean user- or
  // product-visible scraping is degraded.
  if (tier !== "warm") {
    // Fire-and-forget — alerting must never delay or break the gate. The
    // helper handles its own errors; the extra .catch is a defensive net.
    void alertBudgetExhausted(tier, check).catch(() => {});
  }
  throw new TikTokApi23BudgetExhaustedError(tier, check.spent, check.limit);
}

/**
 * Send the once-per-day admin alert for an exhausted tier — mirrors
 * looter2-budget.ts's alertBudgetExhausted exactly:
 *   - bulk   → WARN row through the system-health digest (deferred syncs);
 *   - interactive → CRITICAL immediate email (user-facing scrapes degraded).
 *
 * Deduped via Redis SET NX EX (`tiktok-api23:budget-alert:<tier>:<YYYY-MM-DD>`),
 * so only the first blocked request of the day enqueues an email. Best-effort:
 * every failure is logged and swallowed.
 */
async function alertBudgetExhausted(
  tier: TikTokApi23Tier,
  check: TikTokApi23BudgetCheck,
): Promise<void> {
  try {
    const day = new Date().toISOString().slice(0, 10);
    const redis = getPublisher();
    const claimed = await redis.set(
      `tiktok-api23:budget-alert:${tier}:${day}`,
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

    const row: HealthAlertRow = {
      id: `tiktok-api23-budget-${tier}-${day}`,
      severity: tier === "interactive" ? "CRITICAL" : "WARN",
      source: "tiktok-api23-budget",
      code:
        tier === "interactive"
          ? "interactive-budget-exhausted"
          : "bulk-budget-exhausted",
      message:
        tier === "interactive"
          ? `TikTok tiktok-api23 DAILY budget fully exhausted (${check.spent}/${check.limit} calls). ` +
            `User-facing TikTok scrapes are degraded to fallback providers (yt-dlp / profile-page / web API) ` +
            `until 00:00 UTC. Raise RAPIDAPI_TIKTOK_API23_DAILY_LIMIT only if the monthly plan has headroom.`
          : `TikTok tiktok-api23 bulk budget hit its ${Math.round(BULK_BLOCK_FRACTION * 100)}% daily ceiling ` +
            `(${check.spent}/${check.limit} calls). Cron/discovery TikTok calls are deferred; ` +
            `the remaining headroom is reserved for user-triggered scrapes.`,
      occurrenceCount: 1,
      lastSeenAt: new Date(),
    };

    if (tier === "interactive") {
      await sendCriticalAlert(row);
    } else {
      await sendHealthAlertDigest([row], `tiktok-api23-budget-bulk:${day}`);
    }
  } catch (err) {
    console.warn(
      `[tiktok-api23-budget] failed to send ${tier} budget alert:`,
      err instanceof Error ? err.message : String(err),
    );
  }
}
