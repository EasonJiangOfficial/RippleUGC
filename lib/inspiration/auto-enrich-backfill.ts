/**
 * Selection + CLI policy for `scripts/backfill-auto-enrich.ts`.
 *
 * Extracted out of the script so the two things that could quietly do damage —
 * "is `--dry-run` really the default?" and "which rows does the backfill
 * consider eligible?" — are covered by tests instead of being trusted because
 * they read correctly. A one-shot script that runs against the PRODUCTION
 * database is exactly the wrong place for unverified logic.
 *
 * Pure: no prisma client, no queue, no env. The `where` builder returns a
 * plain Prisma filter object; the caller performs the query.
 */
import type { Platform, Prisma } from "@prisma/client";
import { ENRICHABLE_PLATFORMS } from "@/lib/inspiration/auto-enrich-policy";

/** Matches worker/popular-creator-enrich.ts's own per-job batch ceiling. */
export const DEFAULT_BACKFILL_CHUNK = 100;

export interface BackfillOptions {
  /** FALSE unless `--apply` was passed. Dry run is the default, always. */
  apply: boolean;
  /** `--limit=<n>`; null = no cap. */
  limit: number | null;
  /** `--chunk=<n>`; defaults to {@link DEFAULT_BACKFILL_CHUNK}. */
  chunk: number;
  /** `--strays-only`: skip rows the recurring 15-min poll already covers. */
  straysOnly: boolean;
}

/**
 * Parse the backfill CLI flags.
 *
 * The single most important property, and the reason this is tested: `apply`
 * is opt-IN. Any argv that does not contain the literal `--apply` produces a
 * dry run, including empty argv, unknown flags, and near-misses like
 * `--apply=true` (which is NOT the flag and must not be treated as one — a
 * fuzzy match here is how a "safe" script silently mutates production).
 */
export function parseBackfillArgs(argv: readonly string[]): BackfillOptions {
  const num = (prefix: string): number | null => {
    const hit = argv.find((a) => a.startsWith(prefix));
    if (!hit) return null;
    const v = Number(hit.slice(prefix.length));
    return Number.isFinite(v) && v > 0 ? Math.floor(v) : null;
  };
  return {
    apply: argv.includes("--apply"),
    limit: num("--limit="),
    chunk: num("--chunk=") ?? DEFAULT_BACKFILL_CHUNK,
    straysOnly: argv.includes("--strays-only"),
  };
}

/**
 * Rows the backfill should enqueue.
 *
 * Four conditions, each load-bearing:
 *
 *  1. `enrichedAt: null` — enrichment is once-per-video. Re-queueing a
 *     finished row could never transcribe or embed it twice (the worker's
 *     claim query re-checks this), but it would waste claim churn.
 *  2. `unEnrichable: false` — a TERMINAL row stays terminal. This is the
 *     "permanent failure is recorded as permanent" half of the contract.
 *  3. `asrDeferredUntil` null or already elapsed — this is the OTHER half,
 *     and the one that is easy to get backwards: a row parked because today's
 *     Groq budget is spent is **retryable**, not dead. It is excluded from
 *     THIS run (re-queueing achieves nothing before the UTC reset) and is
 *     never marked, so a later run picks it up untouched. Conflating the two
 *     is the task-#46 bug: a budget denial must not be cached as a miss.
 *  4. platform ∈ ENRICHABLE_PLATFORMS — never queue doomed work (YouTube,
 *     Facebook). Mirrors the live producers' gate exactly.
 *
 * `straysOnly` narrows to creators that are neither `isPopular` nor linked
 * into an active campaign — i.e. the rows the recurring poll structurally
 * CANNOT reach. The nested shape mirrors CAMPAIGN_LINKED_INSPIRATION_WHERE in
 * lib/popular-creator-sync.ts (negated); keep the two in sync.
 */
export function pendingEnrichmentWhere(
  straysOnly: boolean,
  now: Date,
): Prisma.PublicCreatorVideoWhereInput {
  return {
    enrichedAt: null,
    unEnrichable: false,
    OR: [{ asrDeferredUntil: null }, { asrDeferredUntil: { lte: now } }],
    creator: {
      platform: { in: enrichablePlatformsForPrisma() },
      ...(straysOnly
        ? {
            isPopular: false,
            refreshTargets: {
              none: {
                campaignLinks: {
                  some: { campaign: { archivedAt: null, isMaster: false } },
                },
              },
            },
          }
        : {}),
    },
  };
}

/** The enrichable platform list, typed for a Prisma `in` filter. */
export function enrichablePlatformsForPrisma(): Platform[] {
  return [...ENRICHABLE_PLATFORMS] as unknown as Platform[];
}
