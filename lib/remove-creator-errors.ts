/**
 * lib/remove-creator-errors.ts — the typed abort error for the shared
 * roster-removal engine (lib/remove-creator.ts).
 *
 * removeCreatorFromOrg runs its whole teardown inside ONE interactive
 * `prisma.$transaction` whose FIRST statement is the creator-lifecycle advisory
 * lock. That lock can BLOCK behind a concurrent account-delete of the SAME
 * creator holding the same key for up to its 60s budget (lib/user-delete.ts); on
 * Prisma's interactive-transaction timeout the wait dies with P2028. Rather than
 * let that Prisma-specific code leak to the caller routes (where
 * `withJsonErrorBoundary` would map it to a 500), the engine TRANSLATES a
 * terminal P2028 into this typed conflict, which BOTH caller routes
 * (app/api/brand/creators/[id], app/api/community/creators/[id]) map to a
 * retryable 409 — mirroring the reassign route's P2028→409 idiom.
 *
 * Lives in its OWN tiny module (mirrors lib/community/opportunities/errors.ts)
 * so the caller routes and their tests can import the REAL class even while they
 * `vi.mock("@/lib/remove-creator")` to stub the engine itself — the class is not
 * part of the mocked surface, so `instanceof` still holds on both sides.
 */

/** Raised when the roster-removal tx exceeds its budget (interactive P2028). */
export class RemoveCreatorConflictError extends Error {
  readonly orgId: string;
  readonly creatorId: string;

  constructor(orgId: string, creatorId: string) {
    super(
      `Removal of creator ${creatorId} from org ${orgId} timed out (P2028) — retry`,
    );
    this.name = "RemoveCreatorConflictError";
    this.orgId = orgId;
    this.creatorId = creatorId;
  }
}

export function isRemoveCreatorConflictError(
  err: unknown,
): err is RemoveCreatorConflictError {
  return err instanceof RemoveCreatorConflictError;
}
