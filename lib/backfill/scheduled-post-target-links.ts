/**
 * Legacy `scheduledPostTargetId` backfill — §3 of the data-integrity program
 * (CP-B). PlatformPosts created before ~2026-05-21 have
 * `scheduledPostTargetId = NULL`, so their scheduled-post identity edge is
 * missing and cross-platform siblings published through one scheduled post can't
 * collapse in the connected-component identity (lib/video-identity).
 *
 * This module RECONSTRUCTS the link where it is uniquely recoverable: a
 * `PostTarget` on the SAME `connectedAccountId` whose `platformPostId` matches
 * the PlatformPost's `platformPostId`, and which is not already claimed by
 * another PlatformPost (the `@unique` on `PlatformPost.scheduledPostTargetId`
 * makes the link 1:1). Anything not uniquely recoverable is LEFT at `p:`
 * identity (per the owner "ignore old ones" ruling) and only REPORTED.
 *
 * The classifier is PURE + unit-tested; the runner does the Prisma I/O and is
 * report-only by default (writes only under `{ apply: true }`).
 */
import { Prisma } from "@prisma/client";
import type { PrismaClient } from "@prisma/client";

/**
 * True ONLY for a P2002 unique-constraint violation — the one error class that
 * is a benign concurrent claim of `PlatformPost.scheduledPostTargetId` (another
 * post grabbed the target first). Mirrors `isUniqueViolation` in
 * lib/platform-org.ts: `instanceof` for the real Prisma error, plus a duck-typed
 * `code` fallback for test mocks / raw index violations. EVERY other error
 * (timeout, FK, lost connection) returns false so the caller rethrows it.
 */
function isUniqueClaimRace(err: unknown): boolean {
  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    return err.code === "P2002";
  }
  if (typeof err === "object" && err !== null && "code" in err) {
    return (err as { code?: unknown }).code === "P2002";
  }
  return false;
}

/** A PostTarget candidate for one PlatformPost, already scoped to the same
 *  connectedAccountId. */
export interface BackfillTargetCandidate {
  id: string;
  /** PostTarget.platformPostId — NULL means the publish was never captured. */
  platformPostId: string | null;
  /** True when some PlatformPost already links to this target
   *  (`scheduledPostTargetId === id`), so it cannot be reused. */
  alreadyLinked: boolean;
  /**
   * `PostTarget.scheduledPost.userId` — the tenant that OWNS the scheduled post
   * this target belongs to. Used by the runner's cross-tenant guard (§3 / F6):
   * a recoverable match whose scheduledPost tenant differs from the
   * PlatformPost's connectedAccount tenant is data corruption and is NEVER
   * linked. Optional so the pure classifier's callers need not supply it.
   */
  scheduledPostUserId?: string | null;
}

export type BackfillClassification =
  | { status: "recoverable"; targetId: string }
  /** No same-account PostTarget carries this platformPostId. */
  | { status: "unrecoverable_no_match" }
  /** Matching target(s) exist but are all already linked to another post. */
  | { status: "unrecoverable_target_claimed" }
  /** More than one FREE matching target — ambiguous, never guessed. */
  | { status: "unrecoverable_ambiguous" };

/**
 * Decide whether a NULL-`scheduledPostTargetId` PlatformPost can have its link
 * uniquely reconstructed. Pure — no I/O.
 */
export function classifyBackfillCandidate(input: {
  /** The PlatformPost's own (non-null) platformPostId. */
  platformPostId: string;
  /** PostTargets on the SAME connectedAccountId. */
  candidateTargets: readonly BackfillTargetCandidate[];
}): BackfillClassification {
  const matches = input.candidateTargets.filter(
    (t) => t.platformPostId !== null && t.platformPostId === input.platformPostId,
  );
  if (matches.length === 0) return { status: "unrecoverable_no_match" };
  const free = matches.filter((t) => !t.alreadyLinked);
  if (free.length === 0) return { status: "unrecoverable_target_claimed" };
  if (free.length > 1) return { status: "unrecoverable_ambiguous" };
  return { status: "recoverable", targetId: free[0].id };
}

export interface BackfillReport {
  scannedNullLinkPosts: number;
  /** Posts classified uniquely-recoverable AND tenant-consistent. A stable
   *  CLASSIFICATION count — independent of apply-time races. `applied` (writes)
   *  ≤ `recoverable`; the shortfall is the concurrency buckets below. */
  recoverable: number;
  /** Actual successful writes (F5) — OUTCOME, not intent. In apply mode only. */
  applied: number;
  unrecoverableNoMatch: number;
  unrecoverableTargetClaimed: number;
  unrecoverableAmbiguous: number;
  /**
   * F6 — the matched target's `scheduledPost.userId` differs from the
   * PlatformPost's `connectedAccount.userId`. Data CORRUPTION (a cross-tenant
   * link would fuse two users' videos into one pay identity): counted, sampled,
   * and NEVER written. Distinct from the benign legacy `unrecoverable*` classes.
   */
  corruptOwnership: number;
  /**
   * F5 — apply hit a P2002 unique-claim race (another post claimed the target
   * first). Benign; the row keeps `p:` identity and a re-run may recover it.
   * ONLY P2002 lands here — every other error aborts the whole run.
   */
  concurrentClaimRace: number;
  /**
   * F4 — the compare-and-set found the row ALREADY linked to the SAME target we
   * intended (a concurrent writer established the identical link first).
   * Idempotent no-op — the desired end-state already holds.
   */
  concurrentSameTarget: number;
  /**
   * F4 — the compare-and-set found the row already linked to a DIFFERENT target
   * (a concurrent writer won a different link). Left untouched, never clobbered.
   */
  concurrentOtherTarget: number;
  /** Sample of unrecoverable PlatformPost ids (capped) for the report. */
  unrecoverableSample: string[];
  /** Sample of CORRUPT-OWNERSHIP PlatformPost ids (capped) — investigate these:
   *  they signal cross-tenant data corruption, not benign legacy gaps. */
  corruptOwnershipSample: string[];
  /** True when writes were performed. */
  applied_writes: boolean;
}

const UNRECOVERABLE_SAMPLE_CAP = 200;

/**
 * Scan every PlatformPost with `scheduledPostTargetId = NULL`, classify each,
 * and (only when `apply`) set the link for the uniquely-recoverable set. Batched
 * to keep memory bounded. NEVER writes for the unrecoverable classes.
 */
export async function runScheduledPostTargetBackfill(
  prisma: PrismaClient,
  opts: { apply: boolean; batchSize?: number; onProgress?: (r: BackfillReport) => void } = {
    apply: false,
  },
): Promise<BackfillReport> {
  const batchSize = opts.batchSize ?? 500;
  const report: BackfillReport = {
    scannedNullLinkPosts: 0,
    recoverable: 0,
    applied: 0,
    unrecoverableNoMatch: 0,
    unrecoverableTargetClaimed: 0,
    unrecoverableAmbiguous: 0,
    corruptOwnership: 0,
    concurrentClaimRace: 0,
    concurrentSameTarget: 0,
    concurrentOtherTarget: 0,
    unrecoverableSample: [],
    corruptOwnershipSample: [],
    applied_writes: opts.apply,
  };

  let cursor: string | undefined;
  // Keyset pagination on the primary key so a mid-run write (setting the link,
  // which removes the row from the NULL set) can't skip or double-scan rows.
  // We page over id ASC and always filter scheduledPostTargetId: null.
  // eslint-disable-next-line no-constant-condition
  while (true) {
    const page = await prisma.platformPost.findMany({
      where: { scheduledPostTargetId: null },
      select: {
        id: true,
        connectedAccountId: true,
        platformPostId: true,
        // F6 — the OWNING tenant of this post's account, for the cross-tenant
        // guard below (must equal the matched target's scheduledPost tenant).
        connectedAccount: { select: { userId: true } },
      },
      orderBy: { id: "asc" },
      take: batchSize,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    if (page.length === 0) break;
    cursor = page[page.length - 1].id;

    // Fetch candidate targets for this page's accounts in one query.
    const accountIds = [...new Set(page.map((p) => p.connectedAccountId))];
    const targets = await prisma.postTarget.findMany({
      where: { connectedAccountId: { in: accountIds } },
      select: {
        id: true,
        connectedAccountId: true,
        platformPostId: true,
        platformPost: { select: { id: true } },
        // F6 — the OWNING tenant of the scheduled post this target belongs to.
        scheduledPost: { select: { userId: true } },
      },
    });
    const targetsByAccount = new Map<string, BackfillTargetCandidate[]>();
    for (const t of targets) {
      const list = targetsByAccount.get(t.connectedAccountId) ?? [];
      list.push({
        id: t.id,
        platformPostId: t.platformPostId,
        alreadyLinked: t.platformPost !== null,
        scheduledPostUserId: t.scheduledPost?.userId ?? null,
      });
      targetsByAccount.set(t.connectedAccountId, list);
    }

    for (const post of page) {
      report.scannedNullLinkPosts++;
      const result = classifyBackfillCandidate({
        platformPostId: post.platformPostId,
        candidateTargets: targetsByAccount.get(post.connectedAccountId) ?? [],
      });
      switch (result.status) {
        case "recoverable": {
          const chosen = (targetsByAccount.get(post.connectedAccountId) ?? []).find(
            (t) => t.id === result.targetId,
          );
          // F6 — CROSS-TENANT GUARD. The matched target's scheduledPost must
          // belong to the SAME tenant as this PlatformPost's connectedAccount.
          // A mismatch is data corruption: linking would fuse two different
          // users' videos into ONE pay identity. Bucket it and NEVER write.
          if (
            chosen !== undefined &&
            chosen.scheduledPostUserId !== post.connectedAccount.userId
          ) {
            report.corruptOwnership++;
            if (report.corruptOwnershipSample.length < UNRECOVERABLE_SAMPLE_CAP) {
              report.corruptOwnershipSample.push(post.id);
            }
            break;
          }

          report.recoverable++;
          if (opts.apply) {
            try {
              // F4 — COMPARE-AND-SET. Only claim the link while the row is STILL
              // unlinked. An id-only update would CLOBBER a link a concurrent
              // writer established after we scanned; the `scheduledPostTargetId:
              // null` guard makes the write a no-op (count 0) in that race.
              const res = await prisma.platformPost.updateMany({
                where: { id: post.id, scheduledPostTargetId: null },
                data: { scheduledPostTargetId: result.targetId },
              });
              if (res.count === 1) {
                report.applied++;
                // The target is now claimed; reflect it so a later post in this
                // page can't be matched to the same target.
                if (chosen) chosen.alreadyLinked = true;
              } else {
                // count === 0: the CAS matched nothing — the row is no longer
                // NULL. Re-read and CLASSIFY without overwriting the winner.
                const current = await prisma.platformPost.findUnique({
                  where: { id: post.id },
                  select: { scheduledPostTargetId: true },
                });
                if (current?.scheduledPostTargetId === result.targetId) {
                  report.concurrentSameTarget++;
                } else {
                  report.concurrentOtherTarget++;
                  if (report.unrecoverableSample.length < UNRECOVERABLE_SAMPLE_CAP) {
                    report.unrecoverableSample.push(post.id);
                  }
                }
              }
            } catch (err) {
              // F5 — ONLY a P2002 unique-claim on `scheduledPostTargetId` is a
              // benign race (another post grabbed this target first). EVERY
              // other error (timeout, FK, lost connection) is real: RETHROW so
              // the run fails loudly instead of silently mislabeling corruption
              // as a race and over-reporting `applied` as intent.
              if (!isUniqueClaimRace(err)) throw err;
              report.concurrentClaimRace++;
              if (report.unrecoverableSample.length < UNRECOVERABLE_SAMPLE_CAP) {
                report.unrecoverableSample.push(post.id);
              }
            }
          }
          break;
        }
        case "unrecoverable_no_match":
          report.unrecoverableNoMatch++;
          if (report.unrecoverableSample.length < UNRECOVERABLE_SAMPLE_CAP) {
            report.unrecoverableSample.push(post.id);
          }
          break;
        case "unrecoverable_target_claimed":
          report.unrecoverableTargetClaimed++;
          if (report.unrecoverableSample.length < UNRECOVERABLE_SAMPLE_CAP) {
            report.unrecoverableSample.push(post.id);
          }
          break;
        case "unrecoverable_ambiguous":
          report.unrecoverableAmbiguous++;
          if (report.unrecoverableSample.length < UNRECOVERABLE_SAMPLE_CAP) {
            report.unrecoverableSample.push(post.id);
          }
          break;
      }
    }

    opts.onProgress?.(report);

    // In report-only mode the NULL set never shrinks, so keyset pagination
    // walks to the end. In apply mode recovered rows drop out of the filter,
    // but keyset (id ASC + cursor) still advances monotonically past them.
    if (page.length < batchSize) break;
  }

  return report;
}
