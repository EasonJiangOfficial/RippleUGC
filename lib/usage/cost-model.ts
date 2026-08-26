/**
 * lib/usage/cost-model.ts — versioned provider rate table + the pure cost math
 * for the admin per-user cost dashboard.
 *
 * Pure, dependency-free (no Prisma, no I/O) so every rule below is unit
 * tested without a database. Money math is done in RATIONAL BigInt
 * arithmetic end-to-end (never float) and rounded to whole cents exactly
 * ONCE per category — see `roundCategoryCents` — so
 * `totalCostCents === Σ categoryCostCents` always holds exactly, never
 * "close enough".
 */

// ─── Rational helpers ───────────────────────────────────────────────────────

/** A non-negative rational number as an exact BigInt fraction. */
export interface Rational {
  readonly numerator: bigint;
  readonly denominator: bigint;
}

function gcd(a: bigint, b: bigint): bigint {
  let x = a < BigInt(0) ? -a : a;
  let y = b < BigInt(0) ? -b : b;
  while (y !== BigInt(0)) {
    [x, y] = [y, x % y];
  }
  return x === BigInt(0) ? BigInt(1) : x;
}

/** Build a reduced Rational. Throws on a zero/negative denominator. */
export function rational(numerator: bigint, denominator: bigint): Rational {
  if (denominator <= BigInt(0)) {
    throw new Error(`rational: denominator must be positive, got ${denominator}`);
  }
  if (numerator === BigInt(0)) return { numerator: BigInt(0), denominator: BigInt(1) };
  const d = gcd(numerator, denominator);
  return { numerator: numerator / d, denominator: denominator / d };
}

const ZERO: Rational = { numerator: BigInt(0), denominator: BigInt(1) };

/** Exact a + b, reduced. */
export function addRational(a: Rational, b: Rational): Rational {
  return rational(
    a.numerator * b.denominator + b.numerator * a.denominator,
    a.denominator * b.denominator,
  );
}

/** Exact quantity * rate, reduced. */
export function multiplyRational(quantity: bigint, rate: Rational): Rational {
  return rational(quantity * rate.numerator, rate.denominator);
}

/**
 * Round a non-negative Rational to the nearest integer, half rounds up
 * (round-half-away-from-zero — costs are never negative in this module).
 */
export function roundRational(value: Rational): bigint {
  const { numerator, denominator } = value;
  const quotient = numerator / denominator;
  const remainder = numerator % denominator;
  return remainder * BigInt(2) >= denominator ? quotient + BigInt(1) : quotient;
}

/**
 * Convert a BigInt to a plain JS number, asserting it fits safely inside a
 * double (Number.MAX_SAFE_INTEGER). Cent totals at this product's realistic
 * scale never approach that bound; the assertion exists so an upstream data
 * bug (e.g. a corrupted quantity) fails loudly in the API layer instead of
 * silently serializing a precision-lossy number.
 */
export function bigIntToSafeNumber(n: bigint): number {
  if (n > BigInt(Number.MAX_SAFE_INTEGER) || n < BigInt(Number.MIN_SAFE_INTEGER)) {
    throw new Error(`bigIntToSafeNumber: ${n} exceeds Number.MAX_SAFE_INTEGER`);
  }
  return Number(n);
}

// ─── Versioned rate table ───────────────────────────────────────────────────

export interface RateEntry {
  readonly provider: string;
  readonly operation: string;
  /** Empty string matches any model (used for unit-priced ops like ASR/email/actor-run). */
  readonly model: string;
  readonly unit: string;
  /** Cents per single unit, as an exact rational. */
  readonly centsPerUnit: Rational;
  /** Human-readable citation for where this number came from. */
  readonly source: string;
  /** ISO date (YYYY-MM-DD) this rate took effect. */
  readonly effectiveDate: string;
  readonly version: number;
}

function centsPer(dollarsPerUnit: number, scale: bigint): Rational {
  // dollarsPerUnit expressed as `cents / scale` — e.g. $0.02 per 1,000,000
  // tokens is centsPer(2, BigInt(1_000_000)) (2 cents per 1,000,000 tokens).
  return rational(BigInt(Math.round(dollarsPerUnit)), scale);
}

/**
 * v1 rate constants. ADDING a new version: append a new entry with a later
 * `effectiveDate` + incremented `version` rather than mutating an existing
 * one in place — `findRate` picks the entry with the latest effectiveDate
 * that is <= the lookup date, so historical months keep resolving to the
 * rate that was actually in effect for them once a later version exists.
 */
export const RATE_TABLE: readonly RateEntry[] = [
  // OpenAI text-embedding-3-small — $0.02 / 1M tokens (single price, no
  // input/output split for embeddings).
  {
    provider: "openai",
    operation: "embedding",
    model: "text-embedding-3-small",
    unit: "input_token",
    centsPerUnit: centsPer(2, BigInt(1_000_000)),
    source: "https://openai.com/api/pricing/ (text-embedding-3-small, 2026-07)",
    effectiveDate: "2026-07-17",
    version: 1,
  },
  // OpenAI gpt-4o-mini chat — $0.15 / 1M input tokens, $0.60 / 1M output tokens.
  {
    provider: "openai",
    operation: "chat",
    model: "gpt-4o-mini",
    unit: "input_token",
    centsPerUnit: centsPer(15, BigInt(1_000_000)),
    source: "https://openai.com/api/pricing/ (gpt-4o-mini input, 2026-07)",
    effectiveDate: "2026-07-17",
    version: 1,
  },
  {
    provider: "openai",
    operation: "chat",
    model: "gpt-4o-mini",
    unit: "output_token",
    centsPerUnit: centsPer(60, BigInt(1_000_000)),
    source: "https://openai.com/api/pricing/ (gpt-4o-mini output, 2026-07)",
    effectiveDate: "2026-07-17",
    version: 1,
  },
  // OpenAI gpt-5.6-luna chat — $0.20 / 1M input tokens, $1.20 / 1M output
  // tokens (SHORT-context standard tier).
  //
  // ⚠️ THESE TWO NUMBERS WERE WRONG ONCE ALREADY. The first version of this
  // row said $1.00 / $6.00, taken from a third-party model-index summary
  // (artificialanalysis.ai) rather than from OpenAI. That is exactly 5x the
  // real price, and a rate table that is 5x high is not a rounding error —
  // it would have overstated the cost dashboard for the whole Ask feature.
  // Corrected against the primary source: developers.openai.com/api/docs/
  // pricing, fetched 2026-07-31, which lists the family as sol $5.00/$30.00,
  // terra $2.00/$12.00, luna $0.20/$1.20. Luna's numbers also satisfy the
  // family's internal 1:6 input:output ratio, which the bogus pair happened
  // to satisfy too — so the ratio is NOT a check that would have caught it.
  // Price this row from OpenAI's own pricing page or not at all.
  //
  // ⚠️ SHORT CONTEXT ONLY — a KNOWN, BOUNDED UNDER-REPORT. OpenAI tiers
  // gpt-5.6 by context length: luna long-context is $0.40 in / $1.80 out.
  // `findRate` is keyed on (provider, operation, model, unit) and has no
  // context-length dimension, so a long-context ask is under-priced here by
  // up to 2x on input and 1.5x on output. Short context is the common case
  // and this stays the honest default; adding a context dimension to the
  // rate model is a separate change. This under-report is deliberate and
  // bounded — it is recorded here so nobody later reads the dashboard as
  // exact. (The web_search row below carries a second, larger under-report
  // of the same kind; see its note.)
  //
  // Added 2026-07-31: the Inspiration Ask research agent moved off
  // gpt-4o-mini onto gpt-5.6-luna @ `reasoning: { effort: "max" }` (owner:
  // "for the research agent use gpt 5.6 luna on max" — see
  // worker/inspiration-ask.ts's ASK_MODEL docstring). Without this row,
  // worker/inspiration-ask.ts:275-300's `meterUsage({ model: ASK_MODEL, ... })`
  // calls would meter against a model `findRate` cannot resolve, and
  // costUsageRows prices an unrated row at exactly ZERO — silently zeroing
  // out the cost dashboard for the most expensive feature on the platform.
  // NOTE: `max` reasoning bills its reasoning tokens as part of the OUTPUT
  // token count, so this output rate is charged against far more tokens per
  // ask than gpt-4o-mini ever was. That token-VOLUME increase — not the
  // per-token price — is where the real cost of this swap lives: per token
  // luna is actually CHEAPER on input than gpt-4o-mini ($0.20 vs $0.15 is
  // 1.33x) and 2x on output ($1.20 vs $0.60).
  {
    provider: "openai",
    operation: "chat",
    model: "gpt-5.6-luna",
    unit: "input_token",
    centsPerUnit: centsPer(20, BigInt(1_000_000)),
    source:
      "https://developers.openai.com/api/docs/pricing (gpt-5.6-luna short-context input, $0.20/1M, fetched 2026-07-31)",
    effectiveDate: "2026-07-31",
    version: 1,
  },
  {
    provider: "openai",
    operation: "chat",
    model: "gpt-5.6-luna",
    unit: "output_token",
    centsPerUnit: centsPer(120, BigInt(1_000_000)),
    source:
      "https://developers.openai.com/api/docs/pricing (gpt-5.6-luna short-context output, $1.20/1M, fetched 2026-07-31)",
    effectiveDate: "2026-07-31",
    version: 1,
  },
  // Groq whisper-large-v3-turbo — $0.04 / audio-hour (see
  // lib/groq-transcription.ts docstring), i.e. 4 cents / 3600 seconds.
  {
    provider: "groq",
    operation: "asr",
    model: "whisper-large-v3-turbo",
    unit: "audio_second",
    centsPerUnit: centsPer(4, BigInt(3600)),
    source: "console.groq.com pricing (whisper-large-v3-turbo, 2026-07)",
    effectiveDate: "2026-07-17",
    version: 1,
  },
  // Groq openai/gpt-oss-120b chat — the help-chat model since 2026-08-21,
  // $0.15 / 1M input tokens, $0.60 / 1M output tokens, verified live against
  // console.groq.com/docs/model/openai/gpt-oss-120b on 2026-08-21. The
  // help-chat producer streams, so the QUANTITY is an ESTIMATE
  // (estimatedQty=true) whenever Groq omits the include_usage payload; the
  // model does emit that chunk today, so most rows carry exact token counts.
  {
    provider: "groq",
    operation: "chat",
    model: "openai/gpt-oss-120b",
    unit: "input_token",
    centsPerUnit: centsPer(15, BigInt(1_000_000)),
    source:
      "https://console.groq.com/docs/model/openai/gpt-oss-120b (input $0.15/1M, fetched 2026-08-21)",
    effectiveDate: "2026-08-21",
    version: 1,
  },
  {
    provider: "groq",
    operation: "chat",
    model: "openai/gpt-oss-120b",
    unit: "output_token",
    centsPerUnit: centsPer(60, BigInt(1_000_000)),
    source:
      "https://console.groq.com/docs/model/openai/gpt-oss-120b (output $0.60/1M, fetched 2026-08-21)",
    effectiveDate: "2026-08-21",
    version: 1,
  },
  // Groq llama-3.3-70b-versatile chat — $0.59 / 1M input tokens, $0.79 / 1M
  // output tokens (Groq's published console pricing at the time it was live).
  //
  // ⚠️ DO NOT DELETE — same rule as the frozen "apify" rate below. Groq
  // RETIRED this model (confirmed absent from /openai/v1/models on
  // 2026-08-21) and the help chat moved to openai/gpt-oss-120b above, but
  // UsageEvent rows carrying model "llama-3.3-70b-versatile" are already
  // persisted in production. findRate() must keep pricing them at the rate
  // that was actually charged, or every month before 2026-08-21 stops
  // reporting. No NEW rows can be created against it — nothing meters this
  // model any more — so it is frozen history, not dead code.
  {
    provider: "groq",
    operation: "chat",
    model: "llama-3.3-70b-versatile",
    unit: "input_token",
    centsPerUnit: centsPer(59, BigInt(1_000_000)),
    source: "console.groq.com pricing (llama-3.3-70b-versatile input, 2026-07 — VERIFY live)",
    effectiveDate: "2026-07-17",
    version: 1,
  },
  {
    provider: "groq",
    operation: "chat",
    model: "llama-3.3-70b-versatile",
    unit: "output_token",
    centsPerUnit: centsPer(79, BigInt(1_000_000)),
    source: "console.groq.com pricing (llama-3.3-70b-versatile output, 2026-07 — VERIFY live)",
    effectiveDate: "2026-07-17",
    version: 1,
  },
  // Apify facebook-posts-scraper — NO fixed per-run price is published (actor
  // cost is compute-unit-metered and varies by dataset size). This is a
  // conservative flat per-attempted-run placeholder, NOT a real Apify billing
  // figure — flagged in the build report CONCERNS.
  //
  // ⚠️ DO NOT DELETE even though the Apify integration itself is gone. This is
  // a HISTORICAL rate, not live code: UsageEvent rows with provider "apify"
  // are already persisted in production, and findRate() must still price them
  // or past months stop reporting. No new "apify" rows can be created — nothing
  // meters against this provider any more — so it is frozen, not dead.
  {
    provider: "apify",
    operation: "actor-run",
    model: "",
    unit: "run",
    centsPerUnit: rational(BigInt(1), BigInt(1)),
    source: "PLACEHOLDER — Apify compute-unit billing has no fixed per-run price; see CONCERNS",
    effectiveDate: "2026-07-17",
    version: 1,
  },
  // Email send — matches the existing SMTP_COST_PER_EMAIL estimate already
  // used in app/api/admin/usage/route.ts (rough SES estimate, $0.001/email).
  {
    provider: "email",
    operation: "send",
    model: "",
    unit: "send",
    centsPerUnit: rational(BigInt(1), BigInt(10)), // $0.001 = 0.1 cents
    source: "app/api/admin/usage/route.ts SMTP_COST_PER_EMAIL (rough SES estimate)",
    effectiveDate: "2026-07-17",
    version: 1,
  },
  // OpenAI hosted `web_search` tool — billed PER CALL, entirely separately from
  // token usage, and on a generative-tier Ask it typically dominates the
  // request's real cost.
  //
  // Added 2026-07-29 after a cross-review found the unit was metered
  // (worker/inspiration-ask.ts records `unit: "web_search_call"`) but had NO
  // rate entry, and `costUsageRows` prices an unrated row at exactly ZERO. A
  // metered-but-unpriced unit is the worst of both worlds: it looks accounted
  // for while contributing nothing to the cost dashboard.
  //
  // EXPOSURE TO DATE IS NIL, measured: a read-only production query on
  // 2026-07-29 found ZERO `UsageMonthly` rows with `unit = "web_search_call"`
  // (and all 8 units that DO have rows are rated), so no past month's dashboard
  // figure was understated by this. The fix is forward-looking.
  //
  // The model is the empty-string wildcard on purpose: the tool is priced per
  // call by tier, not per chat model, so a future model swap on the Ask path
  // must not silently fall back to unrated/$0 again.
  //
  // RE-VERIFIED 2026-07-31 for the gpt-5.6-luna @ max swap (owner: "for the
  // research agent use gpt 5.6 luna on max"), per the instruction on the
  // original source comment above. Finding: OpenAI's current Responses API
  // web_search pricing is tiered by REASONING vs NON-REASONING model, not by
  // "mini vs full" as this row's original comment assumed — reasoning models
  // (the gpt-5.x family, including gpt-5.6-luna, and the o-series) are
  // $10/1k calls with search-content tokens billed at the calling model's
  // own token rate; non-reasoning models are $25/1k calls with search-
  // content tokens free (developers.openai.com/api/docs/pricing, fetched
  // 2026-07-31). gpt-5.6-luna IS a reasoning model, so this row's $10/1k
  // rate is UNCHANGED and correctly applies going forward — no rate edit
  // needed. Flagging a pre-existing, out-of-scope gap this surfaced: this
  // row only meters the flat per-call fee, never the ~8k search-content
  // input tokens OpenAI bills per call at the model's token rate, so actual
  // web_search cost is understated for every tier, before and after this
  // model swap alike.
  {
    provider: "openai",
    operation: "chat",
    model: "",
    unit: "web_search_call",
    centsPerUnit: centsPer(1000, BigInt(1000)), // $10 / 1,000 calls = 1 cent/call
    source:
      "https://openai.com/api/pricing/ (Responses API hosted web_search tool, gpt-4o/gpt-4o-mini tier, $10/1k calls, 2026-07) — RE-VERIFY on any model change",
    effectiveDate: "2026-07-17",
    version: 1,
  },
];

/**
 * Find the rate entry in effect for (provider, operation, model, unit) as of
 * `asOf` (defaults to now) — the latest `effectiveDate` that is <= asOf.
 * Returns null when no rate is defined for the combination (an "unrated" row
 * — the caller must not silently invent a price for it).
 */
export function findRate(
  provider: string,
  operation: string,
  model: string,
  unit: string,
  asOf: Date = new Date(),
): RateEntry | null {
  const candidates = RATE_TABLE.filter(
    (r) =>
      r.provider === provider &&
      r.operation === operation &&
      r.unit === unit &&
      (r.model === model || r.model === "") &&
      new Date(`${r.effectiveDate}T00:00:00Z`).getTime() <= asOf.getTime(),
  );
  if (candidates.length === 0) return null;
  // Prefer an exact model match over the empty-string wildcard; among ties,
  // the latest effectiveDate wins (most recent rate version).
  candidates.sort((a, b) => {
    const aExact = a.model === model ? 1 : 0;
    const bExact = b.model === model ? 1 : 0;
    if (aExact !== bExact) return bExact - aExact;
    return b.effectiveDate.localeCompare(a.effectiveDate);
  });
  return candidates[0];
}

// ─── Usage-row costing (category-first rounding) ───────────────────────────

export interface UsageQuantityRow {
  readonly provider: string;
  readonly operation: string;
  readonly model: string;
  readonly unit: string;
  readonly quantity: bigint;
}

export interface CostedRow extends UsageQuantityRow {
  readonly rated: boolean;
  readonly costCents: Rational;
}

/**
 * Cost every row against `RATE_TABLE` (as of `asOf`), WITHOUT rounding yet —
 * callers sum the exact rationals across a category before rounding once
 * (see `roundCategoryCents`), so a category subtotal is never "sum of
 * independently-rounded lines" (which can drift from the true total).
 * A row with no matching rate costs 0 and is marked `rated: false` — it never
 * throws, so one unknown (provider, operation, model, unit) combination can't
 * take down the whole aggregation.
 *
 * ─── Unrated rows are LOUD (2026-07-29) ─────────────────────────────────────
 * Costing an unknown unit at zero is the correct arithmetic — inventing a price
 * would be worse — but it used to happen in complete silence, which is how
 * the OpenAI `web_search_call` unit sat metered-but-unpriced without anyone
 * noticing. This is a cost-REPORTING path, so it must never throw; instead each
 * distinct unrated (provider, operation, model, unit) combination logs a warning
 * ONCE per process. Deduplication matters: the admin cost page costs every row
 * for every user, so an un-deduped warning would print thousands of times per
 * request and get filtered out as noise — exactly the outcome that hides it.
 */
const warnedUnratedUnits = new Set<string>();

/** Reset the once-per-process unrated-unit warning dedupe. Tests only. */
export function __resetUnratedWarnings(): void {
  warnedUnratedUnits.clear();
}

export function costUsageRows(
  rows: readonly UsageQuantityRow[],
  asOf: Date = new Date(),
): CostedRow[] {
  return rows.map((row) => {
    const rate = findRate(row.provider, row.operation, row.model, row.unit, asOf);
    if (!rate) {
      const key = [row.provider, row.operation, row.model, row.unit].join("|");
      if (!warnedUnratedUnits.has(key)) {
        warnedUnratedUnits.add(key);
        console.warn(
          "[cost-model] UNRATED usage unit priced at $0.00 - add a " +
            "RATE_TABLE entry: provider=" + row.provider +
            " operation=" + row.operation +
            " model=" + (row.model || "(none)") +
            " unit=" + row.unit,
        );
      }
      return { ...row, rated: false, costCents: ZERO };
    }
    return { ...row, rated: true, costCents: multiplyRational(row.quantity, rate.centsPerUnit) };
  });
}

/** Sum a set of exact Rationals into one exact Rational (no rounding). */
export function sumRational(values: readonly Rational[]): Rational {
  return values.reduce((acc, v) => addRational(acc, v), ZERO);
}

/**
 * Round ONE category's exact rational subtotal to whole cents. Call this
 * exactly once per category (usage, storage, PFM-allocated, ...) and sum the
 * already-rounded category integers for the row total — never re-round a sum
 * of already-rounded categories, and never round per-line.
 */
export function roundCategoryCents(exact: Rational): number {
  return bigIntToSafeNumber(roundRational(exact));
}

// ─── Storage cost (snapshot-estimate) ──────────────────────────────────────

/** AWS S3 rate — matches app/api/admin/usage/route.ts S3_COST_PER_GB. */
const S3_CENTS_PER_GB: Rational = rational(BigInt(23), BigInt(10)); // $0.023/GB = 2.3 cents/GB
const BYTES_PER_GB = BigInt(1_073_741_824); // 1024^3

/**
 * Exact (unrounded) storage cost in cents for `sizeBytes` at the S3 rate.
 * Caller rounds via `roundCategoryCents` alongside every other category.
 */
export function storageCostCentsExact(sizeBytes: bigint): Rational {
  if (sizeBytes <= BigInt(0)) return ZERO;
  return rational(sizeBytes * S3_CENTS_PER_GB.numerator, BYTES_PER_GB * S3_CENTS_PER_GB.denominator);
}

// ─── PFM flat-fee allocation (largest-remainder method) ────────────────────

export const PFM_MONTHLY_FLAT_CENTS = 5000; // $50.00/mo, infra-only, unprorated.

export interface PfmAllocationResult {
  /** userId -> allocated cents. Only users with > 0 targets appear here. */
  readonly allocated: ReadonlyMap<string, number>;
  /** 5000 minus the sum of `allocated` — always 5000 when targetsByUser is empty/all-zero. */
  readonly unallocatedCents: number;
}

/**
 * Allocate the flat `totalCents` PFM fee across users proportionally to
 * their count of PFM-accepted targets this month, using the largest-remainder
 * method so the allocation is EXACT (no user is shorted/overpaid by a
 * rounding artifact) and the invariant
 * `Σ allocated + unallocatedCents === totalCents` always holds.
 *
 * Zero-target month (empty map, or every count is 0) → the entire fee is
 * unallocated (nobody generated PFM-accepted spend to attribute it against).
 * Ties in the fractional remainder are broken by ascending userId so the
 * result is deterministic and reproducible in tests.
 */
export function allocatePfmFlatFee(
  targetsByUser: ReadonlyMap<string, number>,
  totalCents: number = PFM_MONTHLY_FLAT_CENTS,
): PfmAllocationResult {
  const entries = [...targetsByUser.entries()].filter(([, count]) => count > 0);
  const totalTargets = entries.reduce((sum, [, count]) => sum + count, 0);

  if (totalTargets <= 0) {
    return { allocated: new Map(), unallocatedCents: totalCents };
  }

  const totalCentsBig = BigInt(totalCents);
  const totalTargetsBig = BigInt(totalTargets);

  // Base share = floor(totalCents * count / totalTargets) per user, plus the
  // fractional remainder used to rank who gets the leftover cents.
  const bases = entries.map(([userId, count]) => {
    const countBig = BigInt(count);
    const numerator = totalCentsBig * countBig;
    const base = numerator / totalTargetsBig;
    const remainderNumerator = numerator % totalTargetsBig; // out of totalTargetsBig
    return { userId, base, remainderNumerator };
  });

  const sumBase = bases.reduce((sum, b) => sum + b.base, BigInt(0));
  let leftover = totalCentsBig - sumBase; // number of extra 1-cent units to distribute

  // Largest fractional remainder first; ties broken by ascending userId.
  const ranked = [...bases].sort((a, b) => {
    if (a.remainderNumerator !== b.remainderNumerator) {
      return a.remainderNumerator > b.remainderNumerator ? -1 : 1;
    }
    return a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0;
  });

  const finalByUser = new Map<string, bigint>(bases.map((b) => [b.userId, b.base]));
  for (const b of ranked) {
    if (leftover <= BigInt(0)) break;
    finalByUser.set(b.userId, (finalByUser.get(b.userId) ?? BigInt(0)) + BigInt(1));
    leftover -= BigInt(1);
  }

  const allocated = new Map<string, number>();
  for (const [userId, cents] of finalByUser) {
    allocated.set(userId, bigIntToSafeNumber(cents));
  }
  return { allocated, unallocatedCents: 0 };
}
