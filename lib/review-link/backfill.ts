/**
 * BACKFILL — give the rows that ALREADY have a video a link too.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * WHY THIS EXISTS, AND WHAT IT CORRECTS.
 *
 * `lib/review-link/auto-mint.ts` shipped with "NO BACKFILL" written into its
 * header as a mitigation: minting fires on ATTACH EVENTS, so the rows that
 * already had a video when auto-minting shipped were left with no token at
 * all. That bounded the blast radius — and it also meant the owner's actual
 * ruling was only half implemented, because the ruling is about ROWS, not
 * about future attach events:
 *
 *   "The link itself should be just on all posts, on all Ripple rows If a
 *    Creator has a video attached to the row"
 *
 * A creator looking at a row filmed last week saw "no review link yet" with no
 * way to get one — the exact dead-on-arrival shape the consent gate had, moved
 * one layer down. The owner was shown the number this closes (2,125 rows with
 * a video and no token, of which 2,005 are already published and 1,935 have no
 * brand to send the link to) and chose it knowingly.
 *
 * SO: EAGERNESS IS NO LONGER BOUNDED BY "ATTACH EVENTS ONLY". What still bounds
 * it is everything the original argument leaned on second: a 128-bit CSPRNG
 * token scoped to exactly one post, a 7-day expiry, revocation checked before
 * expiry, two live kill switches re-evaluated on EVERY public request, rate
 * limits on the anonymous surface, and — decisively for the 2,005 already-
 * published rows — the fact that ACTING on a link requires the post to be in
 * PENDING_APPROVAL. A link on a published row is a viewer, not a control.
 * ────────────────────────────────────────────────────────────────────────────
 *
 * IT MINTS THROUGH `syncReviewLinkForPost`, NOT THROUGH ITS OWN WRITE. That is
 * the single most important line in this file. The mint rules (eligibility via
 * the gate, same-video KEEP, different-video ROTATE, revocation survives, the
 * optimistic CAS on `videoId` + `reviewPublicId`) live in one place, and a
 * backfill that reimplemented them would be a second, unmaintained copy that
 * drifts. It also makes this operation safe to run twice, safe to run WHILE the
 * app is serving attaches, and safe on a row whose claim is rolled back
 * mid-run: the CAS loses and the row is reported as raced, not corrupted.
 *
 * DRY RUN IS THE DEFAULT. `apply: false` issues SELECTs only and never calls
 * the mint at all — it reports how many rows WOULD be touched.
 */
import { prisma } from "@/lib/prisma";
import {
  syncReviewLinkForPost,
  type ReviewLinkSyncOutcome,
} from "./auto-mint";

/** Rows scanned per query. Bounded so a 2k+ backfill never loads one page. */
export const REVIEW_LINK_BACKFILL_BATCH = 200;

export interface ReviewLinkBackfillOptions {
  /** FALSE (the default) = read-only. No mint is called at all. */
  readonly apply?: boolean;
  /** Hard cap on rows considered. Omit for "every candidate". */
  readonly limit?: number;
  /** Rows per query. Defaults to `REVIEW_LINK_BACKFILL_BATCH`. */
  readonly batchSize?: number;
  /** Called after each batch, for a progress line in the script. */
  readonly onBatch?: (scanned: number) => void;
}

export interface ReviewLinkBackfillReport {
  /** Rows that matched "has a video, has no token". */
  readonly candidates: number;
  /** False on a dry run — `outcomes` is then empty by construction. */
  readonly applied: boolean;
  /** Count per `syncReviewLinkForPost` outcome. Empty on a dry run. */
  readonly outcomes: Partial<Record<ReviewLinkSyncOutcome, number>>;
  /** Rows whose mint threw. One failure never stops the run. */
  readonly failures: ReadonlyArray<{
    readonly postId: string;
    readonly error: string;
  }>;
}

/**
 * The candidate predicate, exported so the script and the tests cannot
 * disagree about who gets a link.
 *
 * `reviewPublicId: null` — NOT "expired" and NOT "revoked":
 *
 *   - A REVOKED link was deliberately killed. Re-minting it here would make
 *     the off-switch decorative, which is precisely the failure
 *     `syncReviewLinkForPost` guards against for the same-video case.
 *   - An EXPIRED link already had its 7 days. Expiry is a live control, not a
 *     backlog to clear; sweeping expired tokens into fresh ones would turn a
 *     one-shot backfill into a recurring token mill. Nothing is stranded by
 *     that: the creator's `POST /api/posts/[id]/review-link` re-mints an
 *     expired link on the copy click, so an expired row is one click from a
 *     working URL and does NOT need a second sweep to keep the owner's ruling
 *     true. (That endpoint is also why this backfill is not load-bearing — a
 *     row it never reached still yields a link the first time anyone asks.)
 *
 * So this is exactly the "never had one" set. Note the mint is re-checked
 * against the gate per row anyway, so a row whose kill switch is thrown is
 * counted as a candidate here and then SKIPPED at mint time — the honest
 * accounting, rather than a `where` clause that quietly hides them.
 */
export const REVIEW_LINK_BACKFILL_WHERE = {
  videoId: { not: null },
  reviewPublicId: null,
} as const;

/**
 * Mint a link for every row that has a video and has never had a token.
 *
 * KEYSET WALK (`id > lastSeen`), not `skip` and not Prisma's `cursor`. Two
 * separate reasons, and both bite:
 *
 *  - `skip` is wrong because the mint WRITES `reviewPublicId`, so a processed
 *    row drops straight out of the candidate predicate. Page 2 at offset 200
 *    would jump over 200 rows that had just become the new page 1 — with a
 *    batch of 200 and 2,125 candidates, more than half the rows would silently
 *    never be visited.
 *  - `cursor` is wrong because the anchor row also drops out of the predicate
 *    the moment it is minted, and a cursor that no longer satisfies `where` is
 *    not a position the query can resolve.
 *
 * `id > lastSeen` is an ordinary filter, so it needs neither the anchor row nor
 * a stable offset to still exist. It also makes the DRY RUN terminate: nothing
 * is written, every row stays a candidate, and the walk still advances.
 */
export async function runReviewLinkBackfill(
  options: ReviewLinkBackfillOptions = {},
): Promise<ReviewLinkBackfillReport> {
  const apply = options.apply === true;
  const batchSize = Math.max(
    1,
    options.batchSize ?? REVIEW_LINK_BACKFILL_BATCH,
  );

  const outcomes: Partial<Record<ReviewLinkSyncOutcome, number>> = {};
  const failures: Array<{ postId: string; error: string }> = [];
  let candidates = 0;
  let lastSeen: string | undefined;

  for (;;) {
    const remaining =
      options.limit == null ? batchSize : options.limit - candidates;
    if (remaining <= 0) break;
    const take = Math.min(batchSize, remaining);

    const rows = await prisma.scheduledPost.findMany({
      where: {
        ...REVIEW_LINK_BACKFILL_WHERE,
        ...(lastSeen ? { id: { gt: lastSeen } } : {}),
      },
      select: { id: true },
      orderBy: { id: "asc" },
      take,
    });
    if (rows.length === 0) break;

    candidates += rows.length;
    lastSeen = rows[rows.length - 1]!.id;

    if (apply) {
      for (const row of rows) {
        try {
          const result = await syncReviewLinkForPost(row.id);
          outcomes[result.outcome] = (outcomes[result.outcome] ?? 0) + 1;
        } catch (err) {
          // One bad row must never strand the other 2,124. The post id is safe
          // to record; a failure has no token to leak.
          failures.push({
            postId: row.id,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
    }

    options.onBatch?.(candidates);
    if (rows.length < take) break;
  }

  return { candidates, applied: apply, outcomes, failures };
}
