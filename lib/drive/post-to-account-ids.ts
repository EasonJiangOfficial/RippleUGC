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
 * still rejected.
 *
 * ═══ THE RAIL (owner, 2026-08-31) ═════════════════════════════════════════
 * *"make sure that the count selection for Boosted versus normal is correct on
 * there too."*
 *
 * A boosted UGC deal holds TWO disjoint sets of accounts on the same platform
 * slot (see `lib/connected-account/rails.ts`): the partner's token-less handles
 * and the creator's own OAuth accounts. `postToAccountIds` was ownership-checked
 * and NOTHING ELSE, so a folder stamping `premiumRail: true` could carry the
 * creator's own API accounts as boosted targets. That is not a display glitch:
 * `lib/scheduling/hooks.ts` charges `PREMIUM_POST_CREDITS * targetCount`, so the
 * creator would be BILLED per platform for destinations the partner cannot post
 * to. Dormant today only because an unconfigured handoff Sheet downgrades the
 * routing to `AUTO_PUBLISH` before anything is charged — it arms itself the
 * moment the Sheet is configured.
 *
 * So the rail is checked HERE, at the one chokepoint both doors (POST and PATCH)
 * already share, rather than in each route. Wrong-rail ids are REJECTED, never
 * pruned: a ghost id is harmless (nothing to publish to) but a wrong-rail id is
 * a live account on the wrong side of a money boundary, and silently dropping it
 * would leave the creator believing they picked a destination they did not.
 *
 * ⚠️ THE CALLER PROVES THE RAIL, IT IS NOT INFERRED HERE. `sameRailIds` is the
 * id set a `sameRailWhere(...)` query returned. This module is pure and never
 * sees `accessToken`; asking Postgres with the blessed `where` fragment is the
 * only safe way to ask, and MISSING evidence therefore means "not on this rail"
 * rather than "fine" — the guard cannot be satisfied by forgetting to pass it.
 */

import { trackingOnlyRefusal } from "@/lib/connected-account/rails";

/** The projection the routes must select for this function to decide. */
export type PostToAccountRow = {
  id: string;
  userId: string;
  /** Display marker + handle: lets a tracking-only target get its own
   *  sentence instead of the partner-handle copy. Optional; absent reads as
   *  "not tracking-only". */
  provider?: string | null;
  username?: string | null;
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
  sameRailIds,
  rail,
}: {
  submittedIds: readonly string[];
  /** Rows found for `submittedIds`, looked up WITHOUT a userId filter. */
  existingRows: readonly PostToAccountRow[];
  callerUserId: string;
  /**
   * Ids proven to sit on the folder's rail — the result of a
   * `sameRailWhere(!boosted)` query. Omit ONLY where no rail decision exists.
   */
  sameRailIds?: ReadonlySet<string>;
  /** Which rail those ids were proven against — for the refusal wording. */
  rail?: "BOOSTED" | "NORMAL";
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

  // Wrong rail → a live account the folder's rail cannot deliver to, and on the
  // boosted rail one that would be BILLED for. Reject; never prune (see header).
  if (sameRailIds) {
    const wrongRailIds = ids.filter(
      (id) => byId.has(id) && !sameRailIds.has(id),
    );
    if (wrongRailIds.length > 0) {
      const tracking = trackingOnlyRefusal(wrongRailIds.map((id) => byId.get(id)!));
      if (tracking) return { ok: false, error: tracking.error };
      return {
        ok: false,
        error:
          rail === "BOOSTED"
            ? `Boosted posting delivers through the partner's accounts, so these cannot be targets: ${wrongRailIds.join(", ")}. Pick Normal posting to use your own connected accounts.`
            : `Non-phone posting cannot target the partner's handles: ${wrongRailIds.join(", ")}. Pick Boosted to use them.`,
      };
    }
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
      error: `${accountsNotFound(prunedIds)}. None of the selected posting accounts are still connected. Refresh the page and re-select where to post.`,
    };
  }

  return { ok: true, accountIds, prunedIds };
}
