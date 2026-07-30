/**
 * Resolve the `postToAccountIds` a Drive watch folder should persist.
 *
 * WHY THIS EXISTS (production bug, 2026-07-29)
 * --------------------------------------------
 * `DriveWatchFolder.postToAccountIds` is a bare `String[]` column
 * (prisma/schema.prisma) with NO foreign key, so nothing prunes it when a
 * ConnectedAccount is HARD deleted. Both hard-delete paths re-point every
 * FK-linked child and neither touches this array:
 *   - DELETE /api/accounts/[id]      (app/api/accounts/[id]/route.ts)
 *   - the dedupe collapse            (lib/connected-account/dedupe.ts)
 *
 * The stale ("ghost") id is left behind. The Drive settings modal loads the
 * stored array straight into its selection set, but only renders a row per
 * LIVE account — so the ghost is selected with no checkbox to un-check it.
 * Every "Save Settings" resubmits the ghost, the route's ownership lookup
 * comes up short, and the user is locked out of their own folder settings
 * forever with "One or more accounts not found".
 *
 * A ghost id cannot publish anywhere: there is no row for the drive-watch
 * worker to load. So it is DROPPED here rather than weaponised against the
 * user, which self-heals every already-broken folder on its next save.
 *
 * #SEC-1 (cross-tenant publish) is a DIFFERENT case — an id that DOES exist
 * but belongs to somebody else. The worker would happily publish this
 * campaign's imported videos onto that foreign social account, so those are
 * still rejected. That is the only rejection this function produces.
 */

/** The projection the routes must select for this function to decide. */
export type PostToAccountRow = {
  id: string;
  userId: string;
};

export type ResolvedPostToAccountIds =
  | {
      ok: true;
      /** Ids safe to persist: every one exists and belongs to the caller. */
      accountIds: string[];
      /** Ghost ids dropped (nonexistent rows). Log-only; never persisted. */
      prunedIds: string[];
    }
  | { ok: false; error: string };

/**
 * Every rejection shares this prefix so the caller cannot tell a foreign id
 * apart from a nonexistent one (no enumeration oracle), and so the message
 * always names WHICH ids failed instead of "one or more".
 *
 * Ids only — never the handle/platform of a row the caller does not own.
 */
function accountsNotFound(ids: readonly string[]): string {
  return `Accounts not found: ${ids.join(", ")}`;
}

export function resolvePostToAccountIds({
  submittedIds,
  existingRows,
  callerUserId,
}: {
  submittedIds: readonly string[];
  /** Rows found for `submittedIds`, looked up WITHOUT a userId filter. */
  existingRows: readonly PostToAccountRow[];
  callerUserId: string;
}): ResolvedPostToAccountIds {
  // De-dupe while preserving the caller's ordering.
  const ids = [...new Set(submittedIds)];
  const byId = new Map(existingRows.map((r) => [r.id, r]));

  // #SEC-1: exists but is somebody else's account → reject, persist nothing.
  const foreignIds = ids.filter((id) => {
    const row = byId.get(id);
    return row !== undefined && row.userId !== callerUserId;
  });
  if (foreignIds.length > 0) {
    return { ok: false, error: accountsNotFound(foreignIds) };
  }

  // No row at all → a ghost left behind by a hard delete. Harmless (nothing
  // for the worker to publish to), so prune instead of bricking the save.
  const prunedIds = ids.filter((id) => !byId.has(id));
  const accountIds = ids.filter((id) => byId.has(id));

  // Everything the caller sent is gone. Persisting an empty target list would
  // silently turn auto-posting off, so say so instead — and name the ids.
  if (accountIds.length === 0) {
    return {
      ok: false,
      error: `${accountsNotFound(prunedIds)}. None of the selected posting accounts are still connected — refresh the page and re-select where to post.`,
    };
  }

  return { ok: true, accountIds, prunedIds };
}
