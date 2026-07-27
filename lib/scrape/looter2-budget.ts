/**
 * Daily call budget for the RapidAPI `instagram-looter2` provider.
 *
 * Why: the looter2 plan has a 15,000 calls/month HARD cap, but observed burn
 * (~1,300/day ≈ 39k/month pace) would blow through it mid-month. This module
 * makes overrun impossible by gating every looter2 HTTP request behind a
 * per-UTC-day spend check, while keeping user-facing scrapes alive as long
 * as possible via a two-tier threshold:
 *
 *   - "bulk" (popular-creator daily sync, discovery helpers, media backfill)
 *     is blocked once today's spend reaches 80% of the daily limit — the
 *     remaining 20% is reserved headroom for users.
 *   - "interactive" (user-triggered creator refresh, single-post fetch) is
 *     only blocked at 100% of the daily limit.
 *
 * Spend source: the per-day Redis counter written by `meterRapidApiRequest`
 * (lib/capacity/instrument.ts) — the same fire-and-forget pipeline the
 * capacity watcher uses, keyed `usage:rapidapi:instagram-looter2:<YYYY-MM-DD>`
 * with a 48 h TTL (lib/capacity/counters.ts).
 *
 * Daily-limit resolution (documented derivation)
 * ──────────────────────────────────────────────
 *   1. `RAPIDAPI_INSTAGRAM_LOOTER2_DAILY_LIMIT` env when set to a positive
 *      number — the explicit ops knob.
 *   2. Derived from the SAME monthly knob lib/capacity/limits.ts resolves
 *      (`RAPIDAPI_INSTAGRAM_LOOTER2_MONTHLY_LIMIT`):
 *          floor(monthly / 30 × 0.9)
 *      The ×0.9 derate absorbs 31-day months and the inherent raciness of a
 *      check-then-increment gate (concurrent in-flight requests can slightly
 *      overshoot the check). 250,000/month → 7,500/day.
 *   3. Hard fallback 7,500 (= floor(250,000 / 30 × 0.9)). NOTE: we deliberately
 *      do NOT derive from lib/capacity/limits.ts' built-in 100,000 default —
 *      that figure is a placeholder ("CONFIRM real contracted value"), and
 *      deriving from it would yield a 3,000/day budget that UNDERSHOOTS the
 *      plan. The fallback must track the REAL contracted plan so a runtime
 *      that is missing the env var computes the right budget instead of
 *      false-alarming the CRITICAL "budget exhausted" alert. Plan history:
 *      15,000 → 75,000/month (2026-06) → 250,000/month ("Mega", $75.90/mo,
 *      60 req/s, verified on the RapidAPI dashboard 2026-07-27).
 *
 *      This constant going stale is not hypothetical — it already bit. The
 *      Railway services DO set RAPIDAPI_INSTAGRAM_LOOTER2_MONTHLY_LIMIT
 *      (=250000), so production computed 7,500/day correctly and burned 3,988
 *      calls on 2026-07-27 without tripping. But a LOCAL maintenance run
 *      (`.env.local` has no such var) fell back to the then-stale 2,250 and
 *      refused after a single call, aborting the ref-placeholder orphan
 *      repair with "billed-call budget exhausted" while the real plan sat at
 *      ~17% consumed. Whoever upgrades the plan next must move this number.
 *
 * Fail-open contract (mirrors lib/inspiration/asr-budget.ts): a Redis error
 * on the read side logs a warning and ALLOWS the request — this is a cost
 * guard, not a correctness guard; a counter hiccup must never break scraping.
 */
import { getPublisher } from "@/lib/redis-pubsub";
import { readUsageStrict } from "@/lib/capacity/counters";
import type { HealthAlertRow } from "@/lib/email/admin-alerts";

/** Provider id — also the Redis counter key prefix (see capacity/counters). */
export const LOOTER2_PROVIDER_ID = "rapidapi:instagram-looter2";

/** Priority tier for a looter2 request — see module doc for the thresholds. */
export type Looter2Tier = "interactive" | "bulk";

/** floor(250,000 / 30 × 0.9) — the contracted plan's derated daily share.
 *  Tracks the real plan so an env-less runtime doesn't false-alarm (see doc). */
const HARD_FALLBACK_DAILY_LIMIT = 7500;

/** Bulk requests are blocked at this fraction of the daily limit. */
const BULK_BLOCK_FRACTION = 0.8;

/** Alert dedupe keys outlive the UTC day they guard (mirrors day counters). */
const ALERT_DEDUPE_TTL_SECONDS = 48 * 60 * 60;

/** A positive finite number from an env string, else null (asr-budget's parser). */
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
  const explicit = parsePositive(
    process.env.RAPIDAPI_INSTAGRAM_LOOTER2_DAILY_LIMIT,
  );
  if (explicit !== null) return Math.max(1, Math.floor(explicit));

  const monthly = parsePositive(
    process.env.RAPIDAPI_INSTAGRAM_LOOTER2_MONTHLY_LIMIT,
  );
  if (monthly !== null) return Math.max(1, Math.floor((monthly / 30) * 0.9));

  return HARD_FALLBACK_DAILY_LIMIT;
}

/** The spend ceiling for `tier` given a resolved daily limit. */
export function tierThreshold(tier: Looter2Tier, limit: number): number {
  return tier === "bulk" ? Math.floor(limit * BULK_BLOCK_FRACTION) : limit;
}

/** Result of a budget check — `spent` is today's metered request count. */
export interface Looter2BudgetCheck {
  allowed: boolean;
  spent: number;
  limit: number;
}

/** Typed error thrown by the request gate when the tier's budget is spent. */
export class Looter2BudgetExhaustedError extends Error {
  readonly tier: Looter2Tier;
  readonly spent: number;
  readonly limit: number;
  constructor(tier: Looter2Tier, spent: number, limit: number) {
    super(
      `Looter2 daily call budget exhausted for tier=${tier} ` +
        `(spent=${spent}, dailyLimit=${limit}, ` +
        `tierCeiling=${tierThreshold(tier, limit)})`,
    );
    this.name = "Looter2BudgetExhaustedError";
    this.tier = tier;
    this.spent = spent;
    this.limit = limit;
  }
}

/**
 * Check whether one more looter2 request is allowed for `tier` today.
 *
 * Reads today's spend from the per-day counter; BULK is blocked at 80% of
 * the daily limit, INTERACTIVE at 100%. Fail-open (allowed, with a warn log)
 * on any Redis error — never break scraping over a counter hiccup.
 */
export async function checkLooter2Budget(
  tier: Looter2Tier,
): Promise<Looter2BudgetCheck> {
  const limit = dailyLimit();

  let spent: number;
  try {
    spent = await readUsageStrict(LOOTER2_PROVIDER_ID, "day");
  } catch (err) {
    console.warn(
      `[looter2-budget] Redis unreadable — failing OPEN (tier=${tier}):`,
      err instanceof Error ? err.message : String(err),
    );
    return { allowed: true, spent: 0, limit };
  }

  return { allowed: spent < tierThreshold(tier, limit), spent, limit };
}

/**
 * The request gate: throws {@link Looter2BudgetExhaustedError} when the
 * tier's budget is spent, otherwise resolves. On the day's FIRST blocked
 * request per tier it also fires an admin alert (fire-and-forget, deduped
 * via Redis SET NX EX so at most one email per tier per UTC day).
 */
export async function ensureLooter2Budget(tier: Looter2Tier): Promise<void> {
  const check = await checkLooter2Budget(tier);
  if (check.allowed) return;
  // Fire-and-forget — alerting must never delay or break the gate. The
  // helper handles its own errors; the extra .catch is a defensive net.
  void alertBudgetExhausted(tier, check).catch(() => {});
  throw new Looter2BudgetExhaustedError(tier, check.spent, check.limit);
}

/**
 * Send the once-per-day admin alert for an exhausted tier:
 *   - bulk   → WARN row through the system-health digest (deferred syncs);
 *   - interactive → CRITICAL immediate email (user-facing scrapes degraded).
 *
 * Deduped via Redis SET NX EX (`looter2:budget-alert:<tier>:<YYYY-MM-DD>`),
 * so only the first blocked request of the day enqueues an email. The email
 * outbox's own messageKey dedupe is a second layer behind this. Best-effort:
 * every failure is logged and swallowed.
 */
async function alertBudgetExhausted(
  tier: Looter2Tier,
  check: Looter2BudgetCheck,
): Promise<void> {
  try {
    const day = new Date().toISOString().slice(0, 10);
    const redis = getPublisher();
    const claimed = await redis.set(
      `looter2:budget-alert:${tier}:${day}`,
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
      id: `looter2-budget-${tier}-${day}`,
      severity: tier === "interactive" ? "CRITICAL" : "WARN",
      source: "looter2-budget",
      code:
        tier === "interactive"
          ? "interactive-budget-exhausted"
          : "bulk-budget-exhausted",
      message:
        tier === "interactive"
          ? `Instagram looter2 DAILY budget fully exhausted (${check.spent}/${check.limit} calls). ` +
            `User-facing Instagram scrapes are degraded to fallback providers until 00:00 UTC. ` +
            `Raise RAPIDAPI_INSTAGRAM_LOOTER2_DAILY_LIMIT only if the monthly plan has headroom.`
          : `Instagram looter2 bulk budget hit its ${Math.round(BULK_BLOCK_FRACTION * 100)}% daily ceiling ` +
            `(${check.spent}/${check.limit} calls). Popular-creator sync / discovery are deferred to tomorrow; ` +
            `the remaining headroom is reserved for user-triggered scrapes.`,
      occurrenceCount: 1,
      lastSeenAt: new Date(),
    };

    if (tier === "interactive") {
      await sendCriticalAlert(row);
    } else {
      await sendHealthAlertDigest([row], `looter2-budget-bulk:${day}`);
    }
  } catch (err) {
    console.warn(
      `[looter2-budget] failed to send ${tier} budget alert:`,
      err instanceof Error ? err.message : String(err),
    );
  }
}
