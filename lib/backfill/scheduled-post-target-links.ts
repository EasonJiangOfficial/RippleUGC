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
import type { PrismaClient } from "@prisma/client";

/** A PostTarget candidate for one PlatformPost, already scoped to the same
 *  connectedAccountId. */
export interface BackfillTargetCandidate {
  id: string;
  /** PostTarget.platformPostId — NULL means the publish was never captured. */
  platformPostId: string | null;
  /** True when some PlatformPost already links to this target
   *  (`scheduledPostTargetId === id`), so it cannot be reused. */
  alreadyLinked: boolean;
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
  recoverable: number;
  applied: number;
  unrecoverableNoMatch: number;
  unrecoverableTargetClaimed: number;
  unrecoverableAmbiguous: number;
  /** Sample of unrecoverable PlatformPost ids (capped) for the report. */
  unrecoverableSample: string[];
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
    unrecoverableSample: [],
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
      select: { id: true, connectedAccountId: true, platformPostId: true },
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
      },
    });
    const targetsByAccount = new Map<string, BackfillTargetCandidate[]>();
    for (const t of targets) {
      const list = targetsByAccount.get(t.connectedAccountId) ?? [];
      list.push({
        id: t.id,
        platformPostId: t.platformPostId,
        alreadyLinked: t.platformPost !== null,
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
          report.recoverable++;
          if (opts.apply) {
            try {
              await prisma.platformPost.update({
                where: { id: post.id },
                data: { scheduledPostTargetId: result.targetId },
              });
              report.applied++;
              // The target is now claimed; reflect it so a later post in this
              // page can't be matched to the same target.
              const list = targetsByAccount.get(post.connectedAccountId);
              const claimed = list?.find((t) => t.id === result.targetId);
              if (claimed) claimed.alreadyLinked = true;
            } catch (err) {
              // A concurrent claim (unique violation) => leave it; count as
              // ambiguous so the operator can re-run.
              report.unrecoverableAmbiguous++;
              report.recoverable--;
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
