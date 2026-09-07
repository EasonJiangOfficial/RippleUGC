/**
 * Usage collectors — one async collector per provider returning a
 * `CollectedMetric` ({ id, used, estimated }). Each collector is INDEPENDENTLY
 * try/caught and the orchestrator runs them with `Promise.allSettled`, so one
 * failing provider never blanks the whole report.
 *
 * Graceful-degradation contract (critical — this is an ops safety feature):
 *   - A collector that cannot read its number returns `used: null` (NOT 0). The
 *     evaluator turns `null` into a `unknown` visibility-gap line, never a false
 *     all-clear. A silent 0 would mask a real near-limit condition.
 *   - Authoritative collectors (DB count, pg_database_size, Video.sizeBytes,
 *     Redis INFO) that throw return `null` too — never 0.
 *
 * Authoritativeness:
 *   - Supabase DB   — pg_database_size(current_database())  [provider-agnostic]
 *   - S3 storage    — SUM(Video.sizeBytes)                  [our DB]
 *   - Redis memory  — INFO memory used_memory               [live]
 *   - Resend emails — EmailOutbox SENT count this month     [our DB]
 *   - Groq ASR      — asr-budget ZSET today                 [our Redis]
 *   - RapidAPI ×2   — max(current-month rate-limit header, our monthly counter)
 *   - Post-for-Me   — our counter
 *   - OpenAI embed  — our counter (approx tokens)
 */
import { prisma } from "@/lib/prisma";
import { getPublisher } from "@/lib/redis-pubsub";
import { asrBudgetKey } from "@/lib/inspiration/asr-budget";
import { readUsageStrict } from "./counters";
import { rapidApiHeaderKey } from "./keys";
import type { CollectedMetric } from "./evaluate";
import type { ProviderLimit } from "./limits";

// Re-export for back-compat with existing call sites/tests that import the key
// builder from here.
export { rapidApiHeaderKey };

/** Wrap a collector so a throw degrades to `used: null` (never a false 0). */
async function safe(
  id: string,
  estimated: boolean,
  fn: () => Promise<number | null>,
): Promise<CollectedMetric> {
  try {
    const used = await fn();
    return { id, used, estimated };
  } catch (err) {
    console.warn(
      `[capacity/collectors] ${id} unreadable — degrading to unknown:`,
      err instanceof Error ? err.message : String(err),
    );
    return { id, used: null, estimated: true };
  }
}

/**
 * Day-of-month the Resend subscription renews on. Resend meters the included
 * volume per BILLING PERIOD, not per calendar month, and this account's period
 * rolls over on the 15th — so a calendar-month window double-counts everything
 * sent between the 1st and the 14th, which already belongs to the PREVIOUS
 * period's (now-reset) meter.
 *
 * Confirmed empirically against production on 2026-07-26: the calendar-month
 * count was 3,712 while the 15th-to-15th count was 1,763 — and Resend's own
 * dashboard read 1,618. The calendar window was off by 2.1x; the billing
 * window lands within noise of the provider's own number.
 *
 * Env-overridable (`RESEND_BILLING_CYCLE_DAY`) so a plan/anniversary change is
 * a Railway variable rather than a redeploy. Values outside 1..28 are rejected
 * back to the default — days 29-31 do not exist in every month, so allowing
 * them would silently skew the window in February.
 */
export const RESEND_BILLING_CYCLE_DAY_DEFAULT = 15;

export function resendBillingCycleDay(
  env: NodeJS.ProcessEnv = process.env,
): number {
  const raw = env.RESEND_BILLING_CYCLE_DAY;
  if (raw === undefined || raw === null || raw.trim() === "") {
    return RESEND_BILLING_CYCLE_DAY_DEFAULT;
  }
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 28) {
    console.warn(
      `[capacity/collectors] RESEND_BILLING_CYCLE_DAY=${JSON.stringify(raw)} ` +
        `is not an integer in 1..28 — using ${RESEND_BILLING_CYCLE_DAY_DEFAULT}`,
    );
    return RESEND_BILLING_CYCLE_DAY_DEFAULT;
  }
  return n;
}

/**
 * Start of the billing period containing `now`, for a subscription that renews
 * on `cycleDay` of each month (UTC). On or after the cycle day → this month's
 * cycle day; before it → LAST month's cycle day. `Date.UTC` normalizes the
 * month rollover, so December → January is handled without special-casing.
 */
export function billingPeriodStartUtc(now: Date, cycleDay: number): Date {
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth();
  return now.getUTCDate() >= cycleDay
    ? new Date(Date.UTC(y, m, cycleDay))
    : new Date(Date.UTC(y, m - 1, cycleDay));
}

// ─── Authoritative DB collectors ────────────────────────────────────────────

/** Supabase Postgres DB size in bytes via pg_database_size (provider-agnostic). */
export async function collectSupabaseDb(): Promise<CollectedMetric> {
  return safe("supabase:db", false, async () => {
    const rows = await prisma.$queryRaw<Array<{ size: bigint }>>`
      SELECT pg_database_size(current_database()) AS size
    `;
    const size = rows?.[0]?.size;
    return size === undefined || size === null ? null : Number(size);
  });
}

/** Partial estimate: tracked Video bytes only; excludes raw footage and editor deliveries. */
export async function collectS3Storage(): Promise<CollectedMetric> {
  return safe("s3:storage", true, async () => {
    const agg = await prisma.video.aggregate({ _sum: { sizeBytes: true } });
    const sum = agg._sum.sizeBytes;
    return sum === null || sum === undefined ? 0 : Number(sum);
  });
}

/**
 * Resend sends in the CURRENT BILLING PERIOD: EmailOutbox SENT via resend
 * since the period start (see `billingPeriodStartUtc` / the cycle-day note
 * above). Deliberately NOT `monthStartUtc` — the provider's meter resets on
 * the renewal day, so a calendar-month window counts sends the provider has
 * already forgotten and inflates the percentage.
 */
export async function collectResend(
  now: Date = new Date(),
): Promise<CollectedMetric> {
  return safe("resend", false, async () => {
    const count = await prisma.emailOutbox.count({
      where: {
        status: "SENT",
        provider: "resend",
        sentAt: { gte: billingPeriodStartUtc(now, resendBillingCycleDay()) },
      },
    });
    return count;
  });
}

// ─── Redis-backed authoritative collectors ──────────────────────────────────

/**
 * Redis used memory (bytes). The maxmemory side-channel is read separately by
 * the orchestrator via `collectRedisMaxmemory` so the limit can be derived when
 * none was configured.
 */
export async function collectRedisMemory(): Promise<CollectedMetric> {
  return safe("redis:memory", false, async () => {
    const info = await getPublisher().info("memory");
    const used = parseInfoNumber(info, "used_memory");
    return used;
  });
}

/**
 * Read Redis `maxmemory` from INFO memory. 0 means "no limit" (Redis default).
 * Used to fill in the limit when REDIS_MAXMEMORY_BYTES is unset/0. Returns null
 * on failure so the orchestrator keeps the configured limit.
 */
export async function collectRedisMaxmemory(): Promise<number | null> {
  try {
    const info = await getPublisher().info("memory");
    return parseInfoNumber(info, "maxmemory");
  } catch {
    return null;
  }
}

/** Parse a `field:NNN` numeric line out of a Redis INFO block. null if absent. */
export function parseInfoNumber(info: string, field: string): number | null {
  // INFO lines are `field:value\r\n`. Match at line start to avoid substrings
  // (e.g. `maxmemory` vs `maxmemory_policy`).
  const re = new RegExp(`(?:^|\\r?\\n)${escapeRe(field)}:(\\d+)`);
  const m = info.match(re);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) ? n : null;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// ─── Groq ASR (our ZSET, today) ─────────────────────────────────────────────

/**
 * Groq ASR minutes used TODAY (the asr-budget ZSET is per-UTC-day — the SAME
 * counter the Deepgram-era metric read, so the swap loses no data). The
 * configured limit is per-day (minutes/day), so today's bucket is the right
 * comparison window. Authoritative (we own the ZSET) but throws-on-Redis so an
 * unreadable counter degrades to unknown.
 */
export async function collectGroqAsr(
  now: Date = new Date(),
): Promise<CollectedMetric> {
  return safe("groq:asr", false, async () => {
    const redis = getPublisher();
    const totals = await redis.zrange(asrBudgetKey(now), 0, -1, "WITHSCORES");
    let minutes = 0;
    for (let i = 1; i < totals.length; i += 2) {
      const n = Number(totals[i]);
      if (Number.isFinite(n)) minutes += n;
    }
    return minutes;
  });
}

// ─── RapidAPI (header snapshot → else counter) ──────────────────────────────

interface RapidApiHeaderSnapshot {
  remaining?: number;
  limit?: number;
  capturedAt?: string;
}

/**
 * RapidAPI usage. The captured `x-ratelimit-requests-*` header snapshot is only
 * trustworthy when it is FRESH and for the CURRENT UTC month — RapidAPI's
 * request quota resets monthly, so a header captured in a prior month
 * undercounts this month, and (e.g. instagram-looter2) the header is refreshed
 * on only some endpoints (`/id`) while most traffic increments the counter on
 * others (`/post`, `/user-feeds`). A stale or partial snapshot must NEVER be
 * allowed to suppress a real near-limit warning.
 *
 * Resolution:
 *   - Always read our own monthly counter (the complete per-request tally).
 *   - Use the header snapshot's `used = limit - remaining` ONLY when `capturedAt`
 *     falls within the current UTC month.
 *   - Report `max(headerUsage, counterUsage)` so neither a partial header (only
 *     some endpoints refresh it) nor a counter that missed a fire-and-forget
 *     increment can undercount. The result is authoritative (not estimated) only
 *     when a current-month header drove the number; otherwise it's the estimated
 *     counter.
 *
 * Throws-on-Redis so an unreadable source degrades to unknown rather than a
 * false 0.
 */
export async function collectRapidApi(
  id: string,
  host: string,
  now: Date = new Date(),
): Promise<CollectedMetric> {
  try {
    const redis = getPublisher();
    // The monthly counter is the complete per-request tally — read it first so
    // a stale/partial header can never suppress it.
    const counterUsage = await readUsageStrict(id, "month", now);

    const rawHeader = await redis.get(rapidApiHeaderKey(host));
    const headerUsage = freshHeaderUsage(rawHeader, now);
    if (headerUsage !== null) {
      // Current-month header present — authoritative, but never below the
      // counter (header may only cover some endpoints).
      return { id, used: Math.max(headerUsage, counterUsage), estimated: false };
    }
    // No usable / current-month header — fall back to our monthly counter.
    return { id, used: counterUsage, estimated: true };
  } catch (err) {
    console.warn(
      `[capacity/collectors] ${id} unreadable — degrading to unknown:`,
      err instanceof Error ? err.message : String(err),
    );
    return { id, used: null, estimated: true };
  }
}

/**
 * Compute `used` from a header snapshot ONLY when it is usable AND was captured
 * in the current UTC month. Returns null when the snapshot is absent,
 * malformed, missing fields, or stale (captured in a prior/other month) so the
 * caller falls back to the monthly counter.
 */
function freshHeaderUsage(rawHeader: string | null, now: Date): number | null {
  if (!rawHeader) return null;
  const snap = parseHeaderSnapshot(rawHeader);
  if (
    !snap ||
    typeof snap.remaining !== "number" ||
    typeof snap.limit !== "number" ||
    snap.limit <= 0 ||
    !isCurrentMonth(snap.capturedAt, now)
  ) {
    return null;
  }
  return Math.max(0, snap.limit - snap.remaining);
}

/**
 * True when `capturedAt` is a valid ISO timestamp in the same UTC year+month as
 * `now`. A missing/invalid `capturedAt` is treated as stale (false) so an
 * undated snapshot can't be trusted to suppress a warning.
 */
function isCurrentMonth(capturedAt: string | undefined, now: Date): boolean {
  if (!capturedAt) return false;
  const captured = new Date(capturedAt);
  if (Number.isNaN(captured.getTime())) return false;
  return (
    captured.getUTCFullYear() === now.getUTCFullYear() &&
    captured.getUTCMonth() === now.getUTCMonth()
  );
}

function parseHeaderSnapshot(raw: string): RapidApiHeaderSnapshot | null {
  try {
    const obj = JSON.parse(raw) as Record<string, unknown>;
    return {
      remaining:
        typeof obj.remaining === "number" ? obj.remaining : undefined,
      limit: typeof obj.limit === "number" ? obj.limit : undefined,
      capturedAt:
        typeof obj.capturedAt === "string" ? obj.capturedAt : undefined,
    };
  } catch {
    return null;
  }
}

// ─── Counter-only estimated collectors (PFM, OpenAI) ────────────────────────

/** Post-for-Me publishes this month (our counter, estimated). */
export async function collectPostForMe(
  now: Date = new Date(),
): Promise<CollectedMetric> {
  return safe("post-for-me", true, async () =>
    readUsageStrict("post-for-me", "month", now),
  );
}

/** OpenAI embedding tokens this month (our counter, approx tokens, estimated). */
export async function collectOpenAiEmbeddings(
  now: Date = new Date(),
): Promise<CollectedMetric> {
  return safe("openai:embeddings", true, async () =>
    readUsageStrict("openai:embeddings", "month", now),
  );
}

// ─── Orchestrated collection ────────────────────────────────────────────────

export interface CollectOptions {
  now?: Date;
  /**
   * Resolved provider limits — used to back-fill the Redis limit from
   * `maxmemory` when REDIS_MAXMEMORY_BYTES is 0. Passed by run.ts.
   */
  limits?: ReadonlyArray<ProviderLimit>;
}

export interface CollectResult {
  metrics: CollectedMetric[];
  /** Redis maxmemory bytes if read (else null) — lets run.ts fill a 0 limit. */
  redisMaxmemory: number | null;
}

/**
 * Run every collector concurrently with `Promise.allSettled` — one failure
 * never blanks the rest. A rejected settle (shouldn't happen; collectors catch
 * their own throws) degrades to `used: null`.
 */
export async function collectAll(
  opts: CollectOptions = {},
): Promise<CollectResult> {
  const now = opts.now ?? new Date();

  const tasks: Array<Promise<CollectedMetric>> = [
    collectSupabaseDb(),
    collectS3Storage(),
    collectResend(now),
    collectRedisMemory(),
    collectGroqAsr(now),
    collectRapidApi(
      "rapidapi:instagram-looter2",
      "instagram-looter2.p.rapidapi.com",
      now,
    ),
    collectRapidApi("rapidapi:tiktok-api23", "tiktok-api23.p.rapidapi.com", now),
    collectPostForMe(now),
    collectOpenAiEmbeddings(now),
  ];

  const [settled, redisMaxmemory] = await Promise.all([
    Promise.allSettled(tasks),
    collectRedisMaxmemory(),
  ]);

  const metrics: CollectedMetric[] = settled.map((s, i) => {
    if (s.status === "fulfilled") return s.value;
    // Unexpected — a collector rejected instead of returning null. Degrade.
    return { id: `unknown-${i}`, used: null, estimated: true };
  });

  return { metrics, redisMaxmemory };
}
