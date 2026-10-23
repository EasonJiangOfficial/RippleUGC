/**
 * Provider-limits configuration — the single typed, env-overridable registry
 * the capacity early-warning cron compares usage against.
 *
 * Every provider has a SENSIBLE DEFAULT and an env override so ops can retune a
 * contracted quota without a redeploy. Defaults marked `CONFIRM real contracted
 * value` are placeholders chosen to be plausible for the current plan tier —
 * they MUST be reconciled against the actual signed contract / plan page before
 * the percentages can be trusted.
 *
 * Fail-open contract: env parsing is wrapped so a malformed override
 * (`RESEND_MONTHLY_LIMIT=abc`) falls back to the default instead of throwing —
 * a typo in a Railway variable must never crash the daily cron.
 *
 * A provider whose limit resolves to <= 0 (default-of-0 with no override) is
 * treated as "no limit configured": its collector still runs, but the evaluator
 * SKIPS the threshold check (no divide-by-zero, no false alarm) and surfaces it
 * as a visibility line. This lets us ship counters for providers whose real
 * quota we don't yet know without emitting noise.
 */

export type LimitUnit = "count" | "bytes" | "minutes" | "tokens" | "emails";
export type LimitPeriod = "month" | "day" | "absolute";

export interface ProviderLimit {
  /** Stable id, also the Redis-counter key + UsageSnapshot metric key. */
  id: string;
  /** Human label for the email. */
  label: string;
  unit: LimitUnit;
  /** month/day = rolling consumption; absolute = standing capacity (DB size). */
  period: LimitPeriod;
  /** Resolved limit (env override or default). 0 = "no limit configured". */
  limit: number;
  /** Trip warn at >= this fraction of the limit. */
  warnPct: number;
  /** Trip crit at >= this fraction of the limit. */
  critPct: number;
  /**
   * Whether the provider exposes a first-party usage API. `false` here does NOT
   * mean we can't measure it — several `false` providers are measured
   * authoritatively from OUR OWN data (DB counts, Redis ZSETs). It only flags
   * that the number is not the provider's own reported figure, so the email can
   * mark estimated providers with "(est.)".
   */
  hasUsageApi: boolean;
}

const DEFAULT_WARN_PCT = 0.8;
const DEFAULT_CRIT_PCT = 0.9;

/**
 * Parse a numeric env var, returning `fallback` on any non-finite / negative /
 * missing value. Never throws — a bad override degrades to the default.
 */
function envNumber(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === null || raw.trim() === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) {
    console.warn(
      `[capacity/limits] ${name}=${JSON.stringify(raw)} is not a valid non-negative number — using default ${fallback}`,
    );
    return fallback;
  }
  return n;
}

/**
 * Resolve a percentage threshold from env: per-provider override
 * (`CAPACITY_<ID>_WARN_PCT`) beats global (`CAPACITY_WARN_PCT`) beats the
 * built-in default. The id is upper-cased and non-alphanumerics become `_` so
 * `rapidapi:tiktok-api23` → `CAPACITY_RAPIDAPI_TIKTOK_API23_WARN_PCT`.
 *
 * A resolved value outside (0, 1] is rejected (back to default) — a threshold
 * of 0 would fire on everything and >1 could never fire.
 */
function envPct(
  id: string,
  kind: "WARN" | "CRIT",
  globalName: string,
  fallback: number,
): number {
  const idKey = id.toUpperCase().replace(/[^A-Z0-9]+/g, "_");
  const perProvider = `CAPACITY_${idKey}_${kind}_PCT`;
  const fromGlobal = sanePct(process.env[globalName], fallback);
  return sanePct(process.env[perProvider], fromGlobal);
}

function sanePct(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw === null || raw.trim() === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0 || n > 1) {
    console.warn(
      `[capacity/limits] threshold ${JSON.stringify(raw)} is out of range (0,1] — using ${fallback}`,
    );
    return fallback;
  }
  return n;
}

/**
 * One row per provider. `limitEnv` names the env override; `limitDefault` is the
 * sensible default. Defaults flagged in the comment as placeholders need the
 * real contracted value.
 */
interface LimitSpec {
  id: string;
  label: string;
  unit: LimitUnit;
  period: LimitPeriod;
  limitEnv: string;
  /**
   * Optional legacy env name still honored when `limitEnv` is unset/invalid —
   * lets a provider swap keep existing deployments' overrides working.
   */
  limitEnvLegacy?: string;
  limitDefault: number;
  hasUsageApi: boolean;
}

/** Bytes helpers for readable defaults. */
const GiB = 1024 * 1024 * 1024;

const SPECS: readonly LimitSpec[] = [
  {
    id: "resend",
    label: "Resend (email sends / billing period)",
    unit: "emails",
    period: "month",
    limitEnv: "RESEND_MONTHLY_LIMIT",
    // CONFIRMED (owner, 2026-07-26): the account is on Resend **Pro**, whose
    // included volume is 50,000 emails per billing period — NOT the 3,000
    // free-tier figure this default used to carry.
    //
    // That stale default was the entire content of the CAPACITY_NEAR_LIMIT
    // ×12 alert: the collector's (also wrong — see collectors.ts) count was
    // being divided by 3,000, so a perfectly healthy account read "120%" and
    // fired an ERROR every morning at 07:00 UTC. Both halves had to change;
    // fixing only the limit would have moved the alarm to the wrong TIME
    // instead of the wrong THRESHOLD.
    //
    // Still env-overridable via RESEND_MONTHLY_LIMIT so a plan change is a
    // Railway variable, not a redeploy.
    limitDefault: 50_000,
    hasUsageApi: false,
  },
  {
    id: "rapidapi:instagram-looter2",
    label: "RapidAPI · Instagram looter2 (requests / month)",
    unit: "count",
    period: "month",
    limitEnv: "RAPIDAPI_INSTAGRAM_LOOTER2_MONTHLY_LIMIT",
    // Placeholder — typical Pro RapidAPI tier. CONFIRM real contracted value.
    limitDefault: 100_000,
    hasUsageApi: false,
  },
  {
    id: "rapidapi:tiktok-api23",
    label: "RapidAPI · tiktok-api23 (requests / month)",
    unit: "count",
    period: "month",
    limitEnv: "RAPIDAPI_TIKTOK_API23_MONTHLY_LIMIT",
    // CONFIRMED (owner's 2026-07-12 pricing screenshot): the Pro plan
    // ($9.99/mo) is 200,000 requests/month — matches the 200k assumption
    // lib/scrape/tiktok-api23-budget.ts's HARD_FALLBACK_DAILY_LIMIT (6,000 =
    // floor(200,000 / 30 × 0.9)) already documents. No longer a placeholder.
    limitDefault: 200_000,
    hasUsageApi: false,
  },
  {
    id: "post-for-me",
    label: "Post for Me (publishes / month)",
    unit: "count",
    period: "month",
    limitEnv: "POST_FOR_ME_MONTHLY_LIMIT",
    // Placeholder — depends on the PFM plan. CONFIRM real contracted value.
    limitDefault: 10_000,
    hasUsageApi: false,
  },
  {
    id: "openai:embeddings",
    label: "OpenAI embeddings (tokens / month)",
    unit: "tokens",
    period: "month",
    limitEnv: "OPENAI_EMBEDDINGS_MONTHLY_TOKEN_LIMIT",
    // Placeholder — OpenAI usage is pay-as-you-go (no hard cap); this is a
    // self-imposed budget ceiling. CONFIRM the intended monthly budget.
    limitDefault: 50_000_000,
    hasUsageApi: false,
  },
  {
    id: "groq:asr",
    label: "Groq ASR (minutes / day)",
    unit: "minutes",
    period: "day",
    // Reuses the budget knob from lib/inspiration/asr-budget.ts — same
    // resolution order: ASR_DAILY_MINUTES_LIMIT, then the legacy
    // DEEPGRAM_DAILY_MINUTES_LIMIT name (back-compat), then the default.
    limitEnv: "ASR_DAILY_MINUTES_LIMIT",
    limitEnvLegacy: "DEEPGRAM_DAILY_MINUTES_LIMIT",
    limitDefault: 500,
    hasUsageApi: false, // we own the ZSET → authoritative, just not provider-reported
  },
  {
    id: "supabase:db",
    label: "Supabase Postgres (database size)",
    unit: "bytes",
    period: "absolute",
    limitEnv: "SUPABASE_DB_BYTES_LIMIT",
    // Supabase Pro = 8 GB included disk. CONFIRM real contracted value /
    // current disk size for this project.
    limitDefault: 8 * GiB,
    hasUsageApi: true, // pg_database_size() — free + self-served
  },
  {
    id: "s3:storage",
    label: "Tracked video storage (partial S3 estimate)",
    unit: "bytes",
    period: "absolute",
    limitEnv: "S3_STORAGE_BYTES_LIMIT",
    // Placeholder budget ceiling (S3 has no hard cap). CONFIRM intended
    // storage budget in bytes.
    limitDefault: 500 * GiB,
    hasUsageApi: false, // partial SUM(Video.sizeBytes), not a bucket inventory
  },
  {
    id: "redis:memory",
    label: "Redis (used memory bytes)",
    unit: "bytes",
    period: "absolute",
    limitEnv: "REDIS_MAXMEMORY_BYTES",
    // 0 = derive from `INFO memory` maxmemory at read time. Only used as the
    // limit when maxmemory is 0/unbounded. CONFIRM the plan's memory cap.
    limitDefault: 0,
    hasUsageApi: true, // INFO memory — live
  },
] as const;

/**
 * Resolve the full provider-limit registry from env + defaults. Called by the
 * collectors and the evaluator. Pure aside from reading `process.env`, so a
 * test can set env then call this to assert overrides.
 */
export function providerLimits(): ProviderLimit[] {
  return SPECS.map((spec) => {
    // Legacy env name (if any) sits between the primary env and the default
    // in the fallback chain: primary → legacy → built-in default.
    const fallback = spec.limitEnvLegacy
      ? envNumber(spec.limitEnvLegacy, spec.limitDefault)
      : spec.limitDefault;
    return {
      id: spec.id,
      label: spec.label,
      unit: spec.unit,
      period: spec.period,
      limit: envNumber(spec.limitEnv, fallback),
      warnPct: envPct(spec.id, "WARN", "CAPACITY_WARN_PCT", DEFAULT_WARN_PCT),
      critPct: envPct(spec.id, "CRIT", "CAPACITY_CRIT_PCT", DEFAULT_CRIT_PCT),
      hasUsageApi: spec.hasUsageApi,
    };
  });
}

/** Look up a single provider limit by id (or undefined if unknown). */
export function providerLimit(id: string): ProviderLimit | undefined {
  return providerLimits().find((l) => l.id === id);
}

/** All known provider ids — handy for tests + iteration. */
export const PROVIDER_IDS: readonly string[] = SPECS.map((s) => s.id);
