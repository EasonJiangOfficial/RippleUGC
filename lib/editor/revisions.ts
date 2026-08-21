/**
 * The NUMBERED revision ledger — the single authority on what a new
 * `PostRevisionEvent` row records.
 *
 * THE BUG THIS EXISTS FOR: a revision round overwrites
 * `ScheduledPost.editedVideoId` on the next editor FINISH, so round 1's cut
 * becomes unrecoverable the moment round 2 lands, and nothing recorded which
 * round a ledger row opened or which cut it rejected. Every writer now goes
 * through `revisionEventCreateData`, so a row can no longer be written missing
 * either fact.
 *
 * TWO WRITERS, ONE SHAPE:
 *   - `PATCH /api/posts/[id]` with `footageAction: "REQUEST_REVISION"` (source
 *     "CREATOR" — the creator sends their own cut back).
 *   - `lib/va/brand-decision.ts` `requestBrandRevision` (source "VA_BRAND").
 * Both call this from INSIDE the transaction that bumps `editRevisionCount`,
 * so the row and the column can never disagree, and both map a P2002 on
 * `@@unique([scheduledPostId, revisionNumber])` to a 409.
 *
 * ⚠️ `revisionNumber = NULL` means "written before numbering existed". It is
 * NOT round 0 and NOT round 1. Nothing here — and nothing reading these rows —
 * may coerce it with `?? 0` or `?? 1`, and the pre-existing rows are
 * deliberately NOT backfilled (`editRevisionCount` pre-dates the table and
 * counted rounds nobody wrote a row for, so any row_number() backfill would
 * fabricate provenance). See the schema docblock on the column.
 *
 * MONEY-FREE: source / note / actor / brand / round number only.
 */
import { Prisma } from "@prisma/client";

/** Who asked for the round. Matches the `source` values the schema documents. */
export type RevisionSource = "VA_BRAND" | "CREATOR";

export interface RevisionEventInput {
  readonly scheduledPostId: string;
  readonly source: RevisionSource;
  /** The requester's note, if the surface has one. Empty is normalised to null. */
  readonly note?: string | null;
  /** The acting VA, or the creator themselves. */
  readonly requestedByUserId: string | null;
  /** Denormalized `Campaign.brandId`, null for a post with no sponsoring brand. */
  readonly brandId: string | null;
  /**
   * `ScheduledPost.editRevisionCount` as it stood BEFORE this round's bump —
   * i.e. the value the caller read when it planned the transition. The round
   * number is derived from it here so the `+1` lives in exactly one place.
   */
  readonly currentEditRevisionCount: number;
  /**
   * The delivered cut this round sends back, so continuing does not destroy it.
   * Normally `ScheduledPost.editedVideoId`. Null when there is no delivered cut
   * to remember — never a placeholder.
   */
  readonly supersededVideoId: string | null;
}

/**
 * The round number a NEW ledger row opens: the value `editRevisionCount` holds
 * AFTER the bump this row records.
 *
 * Mirrors `planFootageTransition(..., "REQUEST_REVISION")`, which computes the
 * same `count + 1` for the post patch. `lib/editor/__tests__/revisions.test.ts`
 * pins the two together, so they cannot drift apart silently.
 */
function nextRevisionNumber(currentEditRevisionCount: number): number {
  return currentEditRevisionCount + 1;
}

/**
 * Build the `postRevisionEvent.create` payload. Call it INSIDE the same
 * transaction that writes the `editRevisionCount` bump — a row numbered from a
 * count that was never committed is worse than no row at all.
 */
export function revisionEventCreateData(
  input: RevisionEventInput,
): Prisma.PostRevisionEventUncheckedCreateInput {
  return {
    scheduledPostId: input.scheduledPostId,
    source: input.source,
    note: input.note?.trim() || null,
    requestedByUserId: input.requestedByUserId,
    brandId: input.brandId,
    revisionNumber: nextRevisionNumber(input.currentEditRevisionCount),
    supersededVideoId: input.supersededVideoId,
  };
}

/**
 * THE DOUBLE-SUBMIT GUARD, read back. Two concurrent "send it back" clicks both
 * read `editRevisionCount = n`, both try to write round `n + 1`, and exactly
 * one wins — the loser raises P2002 on
 * `PostRevisionEvent_scheduledPostId_revisionNumber_key`, which the route must
 * report as a conflict, never as a 500 and never as a silently swallowed second
 * round.
 *
 * Targets THIS index only: a P2002 from any other write in the same transaction
 * (e.g. the `vaGridManaged` partial unique index) is a different failure and
 * keeps its own handling.
 */
export function isDuplicateRevisionRound(err: unknown): boolean {
  const code =
    err instanceof Prisma.PrismaClientKnownRequestError
      ? err.code
      : typeof err === "object" && err !== null && "code" in err
        ? (err as { code?: unknown }).code
        : undefined;
  if (code !== "P2002") return false;
  // Duck-typed like the repo's other P2002 helpers (lib/platform-org.ts) so a
  // test mock raising `{ code, meta }` is recognised too. Postgres surfaces
  // `meta.target` as either the column list or the constraint name; both spell
  // out `revisionNumber`.
  const target = (err as { meta?: { target?: unknown } }).meta?.target;
  const spelled = Array.isArray(target) ? target.join(",") : String(target ?? "");
  return spelled.includes("revisionNumber");
}
