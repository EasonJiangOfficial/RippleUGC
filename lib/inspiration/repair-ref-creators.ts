/**
 * Pure planner for the `ref:` placeholder-creator repair (2026-07-26).
 *
 * Background: `deriveCreatorUsername` (lib/posts/reference-from-url.ts) mints
 * a synthetic `ref:<platform>:<platformVideoId>` PublicCreator to isolate a
 * pasted reference video whose author isn't already in the library. That
 * isolation guard was supposed to keep such a row off Popular Creators
 * forever via `deriveAutoIsPopular` never writing `isPopular` for it — but
 * once `isPopular` became a DERIVED column applied to every `source` (not
 * just PLATFORM rows), a `ref:` stub carrying one real high-view video
 * auto-promoted itself. `deriveAutoIsPopular`'s rung-0 structural guard
 * (lib/inspiration/popular-view-threshold.ts) stops that going forward and
 * `listPopularCreators`'s exclusion filter hides the 33 already-live rows
 * immediately — but the underlying `PublicCreator` rows and their possibly
 * duplicate video content are still sitting in the DB. This module is the
 * PURE decision logic for cleaning that up; `scripts/repair-ref-placeholder-
 * creators.ts` does the actual Prisma I/O around it.
 *
 * A 2026-07-26 read-only production probe found 44 `ref:` stub rows (38
 * INSTAGRAM, 6 TIKTOK), each with exactly one video, all `source: ADMIN`,
 * `promotedByAdmin: false`, `excludedByAdmin: false`, NULL displayName/
 * profilePicUrl/igUserId. 26 have a twin — a creator already in the corpus
 * under their REAL handle who also holds a copy of that same post (19 twins
 * found via an identical `platformVideoId`, 25 via an identical `postUrl` —
 * the two sets differ because Instagram's numeric Graph media id and its
 * shortcode both identify the same post, so a row scraped one way and a row
 * scraped the other can agree on `postUrl` while disagreeing on
 * `platformVideoId`). The remaining 18 are orphans with no twin anywhere.
 *
 * Two possible outcomes per stub, decided purely from data — no Prisma
 * access in this file:
 *
 *   MERGE (twin found) — the stub's content already exists (or can move to)
 *   the twin's real-handle row, so the stub is redundant. Per stub video:
 *     - the twin already has a video with the SAME platformVideoId → the stub
 *       video is a duplicate; re-pointing it would violate the
 *       `@@unique([creatorId, platformVideoId])` constraint on
 *       PublicCreatorVideo → DELETE the stub's copy.
 *     - the twin already has a video with the SAME postUrl but a DIFFERENT
 *       platformVideoId (the shortcode/numeric-id split above) → no
 *       constraint violation, but re-pointing would put two rows for the same
 *       post on the twin's card → DELETE the stub's copy.
 *     - otherwise → RE-POINT the stub video onto the twin (genuinely new
 *       content the twin doesn't have yet).
 *   The stub PublicCreator is then removed once every one of its videos has
 *   been either re-pointed or marked for deletion — see
 *   `scripts/repair-ref-placeholder-creators.ts` for why the I/O layer MUST
 *   perform every re-point before deleting the stub row (PublicCreatorVideo's
 *   `creator` relation is `onDelete: Cascade` — deleting the stub first would
 *   silently destroy any video this plan intended to keep).
 *
 *   DEMOTE (no twin) — set `isPopular: false` ONLY. Never `excludedByAdmin`
 *   (that column means "an admin removed this"; stamping it here would be a
 *   semantic lie — the rung-0 structural guard in `deriveAutoIsPopular`
 *   already keeps a `ref:` row un-promotable forever, admin stamp or not).
 *   Never `promotedByAdmin`, `popularNicheId`, or any video row. All content
 *   is preserved; only the popularity flag changes. Emitted ONLY when the
 *   stub is CURRENTLY `isPopular: true` — a stub already demoted (or one that
 *   was never popular in the first place) plans no action, which is what
 *   makes a second run against a converged DB idempotent (a MERGEd stub is
 *   idempotent for a different reason: the I/O layer deletes the row, so a
 *   fresh read on the next run simply no longer includes it).
 */

/** One video owned by a `ref:` stub PublicCreator, as read from the DB. */
export interface RefStubVideoInput {
  id: string;
  platformVideoId: string;
  postUrl: string;
}

/** A `ref:` placeholder PublicCreator row and its owned videos. */
export interface RefStubCreatorInput {
  id: string;
  username: string;
  /** Platform enum string ("INSTAGRAM" | "TIKTOK" | "YOUTUBE") — twin search
   *  is scoped to the SAME platform only. */
  platform: string;
  /** Current `PublicCreator.isPopular` — gates whether a demote is needed. */
  isPopular: boolean;
  videos: RefStubVideoInput[];
}

/**
 * A candidate twin video: a non-placeholder PublicCreatorVideo the planner
 * can match a stub's video against. The caller is responsible for excluding
 * OTHER `ref:` rows from this list (a placeholder can never be a twin of
 * another placeholder) and for scoping it to the platforms/ids actually
 * relevant to the stubs being planned.
 */
export interface CandidateTwinVideoInput {
  id: string;
  platformVideoId: string;
  postUrl: string;
  platform: string;
  creatorId: string;
  creatorUsername: string;
}

export interface RefCreatorRepairInput {
  stubs: RefStubCreatorInput[];
  candidates: CandidateTwinVideoInput[];
}

export type RefRepairAction =
  | {
      kind: "merge";
      stubCreatorId: string;
      stubUsername: string;
      targetCreatorId: string;
      targetUsername: string;
      /** Stub video ids to RE-POINT (update creatorId) onto the target. */
      repoint: string[];
      /** Stub video ids to DELETE — each has an identified twin row on the
       *  target (see the invariant check in `planRefCreatorRepair`). */
      deleteDuplicateVideos: string[];
    }
  | {
      kind: "demote";
      stubCreatorId: string;
      stubUsername: string;
      reason: string;
    };

export interface RefRepairSummary {
  /** Stub creators examined. */
  stubsScanned: number;
  /** Stubs with an identified twin (each becomes a "merge" action). */
  merges: number;
  /** Total stub videos re-pointed onto a twin, across all merges. */
  repoints: number;
  /** Total stub videos deleted as duplicates, across all merges. */
  duplicateVideoDeletions: number;
  /** Stubs with no twin AND currently isPopular (each becomes a "demote"). */
  demotes: number;
  /** Stub PublicCreator rows this plan removes (== merges — every merge
   *  empties and removes its stub; a demote never removes the row). */
  stubsRemoved: number;
}

export interface RefCreatorRepairPlan {
  actions: RefRepairAction[];
  summary: RefRepairSummary;
}

/**
 * Find the twin creator for one stub, or `undefined` if the stub is an
 * orphan. Scoped to candidates on the SAME platform as the stub. A
 * platformVideoId match anywhere across the stub's videos is preferred over
 * a postUrl-only match anywhere across the stub's videos (rule 1's "prefer a
 * platformVideoId match when both exist").
 */
function findTwin(
  stub: RefStubCreatorInput,
  sameplatformCandidates: readonly CandidateTwinVideoInput[],
): { creatorId: string; username: string } | undefined {
  for (const v of stub.videos) {
    const idMatch = sameplatformCandidates.find(
      (c) => c.platformVideoId === v.platformVideoId,
    );
    if (idMatch) return { creatorId: idMatch.creatorId, username: idMatch.creatorUsername };
  }
  for (const v of stub.videos) {
    const urlMatch = sameplatformCandidates.find((c) => c.postUrl === v.postUrl);
    if (urlMatch) return { creatorId: urlMatch.creatorId, username: urlMatch.creatorUsername };
  }
  return undefined;
}

/** Plan the repair for every stub in `input`. No Prisma access — pure data in, actions out. */
export function planRefCreatorRepair(input: RefCreatorRepairInput): RefCreatorRepairPlan {
  const actions: RefRepairAction[] = [];
  let repoints = 0;
  let duplicateVideoDeletions = 0;
  let merges = 0;
  let demotes = 0;

  for (const stub of input.stubs) {
    const sameplatformCandidates = input.candidates.filter(
      (c) => c.platform === stub.platform,
    );
    const twin = findTwin(stub, sameplatformCandidates);

    if (!twin) {
      // Orphan. Only emit a demote when there's actually something to change
      // — an already-false (or never-popular) stub plans no action, which is
      // what keeps a second run against a converged DB a no-op.
      if (stub.isPopular) {
        demotes++;
        actions.push({
          kind: "demote",
          stubCreatorId: stub.id,
          stubUsername: stub.username,
          reason: "no real-handle twin creator found for this stub's video(s)",
        });
      }
      continue;
    }

    // Twin found — decide re-point vs delete PER stub video against the
    // TARGET's full existing video set on this platform, not just whichever
    // video happened to identify the twin above.
    const targetVideos = sameplatformCandidates.filter(
      (c) => c.creatorId === twin.creatorId,
    );
    const repoint: string[] = [];
    const deleteDuplicateVideos: string[] = [];

    for (const v of stub.videos) {
      const hasIdDupe = targetVideos.some((t) => t.platformVideoId === v.platformVideoId);
      const hasUrlDupe = targetVideos.some((t) => t.postUrl === v.postUrl);
      if (hasIdDupe || hasUrlDupe) {
        deleteDuplicateVideos.push(v.id);
      } else {
        repoint.push(v.id);
      }
    }

    // Rule 5 sanity net: this can only fail if the loop above has a bug —
    // asserted explicitly rather than trusted silently, since destroying
    // content with no surviving twin is exactly the failure mode this whole
    // repair must never cause.
    for (const id of deleteDuplicateVideos) {
      const v = stub.videos.find((sv) => sv.id === id)!;
      const hasSurvivingTwin = targetVideos.some(
        (t) => t.platformVideoId === v.platformVideoId || t.postUrl === v.postUrl,
      );
      if (!hasSurvivingTwin) {
        throw new Error(
          `planRefCreatorRepair invariant violated: stub video ${v.id} ` +
            `(creator ${stub.id}) was marked for deletion with no identified ` +
            `twin row on target creator ${twin.creatorId}.`,
        );
      }
    }

    merges++;
    repoints += repoint.length;
    duplicateVideoDeletions += deleteDuplicateVideos.length;
    actions.push({
      kind: "merge",
      stubCreatorId: stub.id,
      stubUsername: stub.username,
      targetCreatorId: twin.creatorId,
      targetUsername: twin.username,
      repoint,
      deleteDuplicateVideos,
    });
  }

  return {
    actions,
    summary: {
      stubsScanned: input.stubs.length,
      merges,
      repoints,
      duplicateVideoDeletions,
      demotes,
      stubsRemoved: merges,
    },
  };
}
