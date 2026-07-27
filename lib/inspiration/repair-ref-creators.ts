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
 * auto-promoted itself. Killing view-based promotion outright
 * (`deriveAutoIsPopular` now reads `promotedByAdmin` alone) stops that going
 * forward, and `listPopularCreators`'s exclusion filter hides the 33
 * already-live rows immediately — but the underlying `PublicCreator` rows and
 * their possibly duplicate video content are still sitting in the DB. This
 * module is the PURE decision logic for cleaning that up;
 * `scripts/repair-ref-placeholder-creators.ts` does the actual Prisma I/O
 * around it.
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
 *   semantic lie — and it is unnecessary, since nothing can re-promote the row
 *   without an admin clicking, and `listPopularCreators` filters `ref:`
 *   handles off the public page even if one did).
 *   Never `promotedByAdmin`, `popularNicheId`, or any video row. All content
 *   is preserved; only the popularity flag changes. Emitted ONLY when the
 *   stub is CURRENTLY `isPopular: true` — a stub already demoted (or one that
 *   was never popular in the first place) plans no action, which is what
 *   makes a second run against a converged DB idempotent (a MERGEd stub is
 *   idempotent for a different reason: the I/O layer deletes the row, so a
 *   fresh read on the next run simply no longer includes it).
 *
 * ── 2026-07-26 extension: RESOLVE, don't just quarantine ────────────────────
 * The above (DB-twin merge / demote) was the first pass: it stops a stub
 * from surfacing as popular but leaves it a `ref:` placeholder forever. The
 * owner asked to actually resolve every stub to a real handle where
 * possible. A THIRD outcome is added — RENAME — plus a new match kind for
 * MERGE, driven by an optional `resolvedHandle` the caller can attach to a
 * stub that has NO content twin:
 *
 *   - TikTok stubs (free): the real handle is already in the stored
 *     `postUrl` permalink — extract with `extractTikTokHandle`
 *     (lib/platform-display.ts). No API call, ever.
 *   - Instagram orphans (billed, ~1 call each): the caller resolves via
 *     `classifyLooter2PostFetch`'s `owner` field (see
 *     lib/scrape/instagram-inspiration.ts#extractLooter2Owner), gated behind
 *     an explicit flag so a plain `--dry-run` never spends a call.
 *
 * Given a `resolvedHandle`, this module decides RENAME vs MERGE purely from
 * data: if `existingCreatorsByHandle` already has a row at
 * (platform, handle) — a collision independent of any shared video content,
 * since a resolved handle can match a creator that shares no videos with the
 * stub at all — it's a MERGE (honouring the exact same per-video
 * repoint/duplicate-delete rule content-twin merges use, against the
 * target's full video set); otherwise the stub is RENAMED in place
 * (username + displayName/profilePicUrl/igUserId updated, id unchanged, zero
 * video rows touched). Two stubs resolving to the SAME handle in one batch
 * (plausible: `deriveCreatorUsername` keys on platformVideoId, so the same
 * author's two separate pastes get two separate stub rows) merge onto each
 * other rather than both trying to rename to the same (platform, username) —
 * `existingCreatorsByHandle` is treated as a seed, grown with each planned
 * rename as the stub list is walked.
 *
 * A stub with NO `resolvedHandle` is planned exactly as before this
 * extension (content-twin merge, or demote-if-popular) — this keeps every
 * pre-2026-07-26 caller and test byte-identical when the new fields are
 * simply omitted.
 */

/** One video owned by a `ref:` stub PublicCreator, as read from the DB. */
export interface RefStubVideoInput {
  id: string;
  platformVideoId: string;
  postUrl: string;
}

/**
 * A real author handle recovered for a stub INDEPENDENT of shared video
 * content — TikTok's stored postUrl permalink (free, `source: "permalink"`)
 * or Instagram's `/post?url=` owner lookup (billed, one call per orphan,
 * `source: "api"`). Only consulted when the stub has no content twin (see
 * `findTwin`) — a content twin always takes priority since it's free and
 * already-identified. Optional; a stub without one plans exactly as before
 * this extension (content-twin merge or demote-if-popular).
 */
export interface ResolvedStubHandle {
  handle: string;
  source: "permalink" | "api";
  displayName: string | null;
  profilePicUrl: string | null;
  platformUserId: string | null;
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
  /** See {@link ResolvedStubHandle}. */
  resolvedHandle?: ResolvedStubHandle;
  /** Overrides the generic demote reason — e.g. when the caller already
   *  spent a billed call and got back Instagram's `confirmed-gone` signal,
   *  rather than simply "no twin was found". */
  demoteReason?: string;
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
  /** Non-placeholder creators to check a `resolvedHandle` collision against
   *  — independent of `candidates` (which is scoped to shared VIDEO content;
   *  a resolved handle can collide with a creator that shares no videos with
   *  the stub at all). Only consulted for stubs carrying `resolvedHandle`;
   *  optional, defaults to none. */
  existingCreatorsByHandle?: {
    id: string;
    username: string;
    platform: string;
  }[];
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
      /** "content" — the original, free DB-twin match (shared
       *  platformVideoId/postUrl). "handle" — a resolved real handle
       *  collided with an existing creator's username, independent of any
       *  shared video content. */
      matchedVia: "content" | "handle";
      /** Only set when `matchedVia === "handle"` — how that handle was
       *  recovered. */
      resolvedVia?: "permalink" | "api";
    }
  | {
      kind: "rename";
      stubCreatorId: string;
      stubUsername: string;
      newUsername: string;
      displayName: string | null;
      profilePicUrl: string | null;
      platformUserId: string | null;
      /** FREE (TikTok's stored postUrl permalink) or BILLED (Instagram
       *  `/post?url=` owner lookup). */
      resolvedVia: "permalink" | "api";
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
  /** Stubs merged (content-twin OR resolved-handle collision) — see each
   *  merge action's `matchedVia` to split the two. */
  merges: number;
  /** Total stub videos re-pointed onto a twin, across all merges. */
  repoints: number;
  /** Total stub videos deleted as duplicates, across all merges. */
  duplicateVideoDeletions: number;
  /** Stubs with no twin AND currently isPopular (each becomes a "demote"). */
  demotes: number;
  /** Stub PublicCreator rows this plan removes (== merges — every merge
   *  empties and removes its stub; a demote never removes the row, and a
   *  rename keeps the SAME row alive under a new username). */
  stubsRemoved: number;
  /** Stubs renamed in place to a resolved real handle (no existing
   *  collision) — see each rename action's `resolvedVia`. */
  renames: number;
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

/**
 * True when `stub` already has a FREE, video-content-based twin (the exact
 * match `findTwin` performs). Exported for the repair script's orphan
 * selection: a stub with a content twin never needs a BILLED Instagram
 * `/post?url=` call to resolve, since the free merge already resolves it.
 * Pure — no I/O.
 */
export function hasContentTwin(
  stub: RefStubCreatorInput,
  candidates: readonly CandidateTwinVideoInput[],
): boolean {
  return (
    findTwin(
      stub,
      candidates.filter((c) => c.platform === stub.platform),
    ) !== undefined
  );
}

/** Decide the per-video repoint-vs-delete-duplicate split against a
 *  target's full video set — shared by BOTH merge match kinds (content-twin
 *  and resolved-handle collision), since "honour the existing collision
 *  rules" applies identically either way. Also runs the rule-5 invariant
 *  check (never delete a video with no identified surviving twin). */
function splitRepointVsDuplicate(
  stub: RefStubCreatorInput,
  targetCreatorId: string,
  targetVideos: readonly CandidateTwinVideoInput[],
): { repoint: string[]; deleteDuplicateVideos: string[] } {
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
          `twin row on target creator ${targetCreatorId}.`,
      );
    }
  }

  return { repoint, deleteDuplicateVideos };
}

/** Plan the repair for every stub in `input`. No Prisma access — pure data in, actions out. */
export function planRefCreatorRepair(input: RefCreatorRepairInput): RefCreatorRepairPlan {
  const actions: RefRepairAction[] = [];
  let repoints = 0;
  let duplicateVideoDeletions = 0;
  let merges = 0;
  let demotes = 0;
  let renames = 0;

  // Handle-collision lookup, keyed on `${platform}:${lowercased handle}` —
  // seeded from `existingCreatorsByHandle` and GROWN as this pass plans
  // renames, so two stubs resolving to the SAME real handle in one batch
  // merge onto each other instead of both trying to claim the same
  // (platform, username) unique key.
  const handleIndex = new Map<string, { creatorId: string; username: string }>();
  for (const c of input.existingCreatorsByHandle ?? []) {
    handleIndex.set(`${c.platform}:${c.username.toLowerCase()}`, {
      creatorId: c.id,
      username: c.username,
    });
  }

  for (const stub of input.stubs) {
    const sameplatformCandidates = input.candidates.filter(
      (c) => c.platform === stub.platform,
    );
    const twin = findTwin(stub, sameplatformCandidates);

    if (twin) {
      // Twin found — decide re-point vs delete PER stub video against the
      // TARGET's full existing video set on this platform, not just
      // whichever video happened to identify the twin above.
      const targetVideos = sameplatformCandidates.filter(
        (c) => c.creatorId === twin.creatorId,
      );
      const { repoint, deleteDuplicateVideos } = splitRepointVsDuplicate(
        stub,
        twin.creatorId,
        targetVideos,
      );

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
        matchedVia: "content",
      });
      continue;
    }

    // No content twin — check a resolved real handle, if the caller
    // supplied one (TikTok permalink, or a billed Instagram API result).
    if (stub.resolvedHandle) {
      const key = `${stub.platform}:${stub.resolvedHandle.handle.toLowerCase()}`;
      const collision = handleIndex.get(key);

      if (collision) {
        const targetVideos = sameplatformCandidates.filter(
          (c) => c.creatorId === collision.creatorId,
        );
        const { repoint, deleteDuplicateVideos } = splitRepointVsDuplicate(
          stub,
          collision.creatorId,
          targetVideos,
        );

        merges++;
        repoints += repoint.length;
        duplicateVideoDeletions += deleteDuplicateVideos.length;
        actions.push({
          kind: "merge",
          stubCreatorId: stub.id,
          stubUsername: stub.username,
          targetCreatorId: collision.creatorId,
          targetUsername: collision.username,
          repoint,
          deleteDuplicateVideos,
          matchedVia: "handle",
          resolvedVia: stub.resolvedHandle.source,
        });
        continue;
      }

      // No collision — rename the stub in place, and register the new
      // handle so a LATER stub in this same batch resolving to the same
      // handle merges onto THIS one instead of double-renaming.
      renames++;
      handleIndex.set(key, { creatorId: stub.id, username: stub.resolvedHandle.handle });
      actions.push({
        kind: "rename",
        stubCreatorId: stub.id,
        stubUsername: stub.username,
        newUsername: stub.resolvedHandle.handle,
        displayName: stub.resolvedHandle.displayName,
        profilePicUrl: stub.resolvedHandle.profilePicUrl,
        platformUserId: stub.resolvedHandle.platformUserId,
        resolvedVia: stub.resolvedHandle.source,
      });
      continue;
    }

    // No content twin, no resolved handle — original demote-if-popular gate.
    // Only emit a demote when there's actually something to change — an
    // already-false (or never-popular) stub plans no action, which is what
    // keeps a second run against a converged DB a no-op.
    if (stub.isPopular) {
      demotes++;
      actions.push({
        kind: "demote",
        stubCreatorId: stub.id,
        stubUsername: stub.username,
        reason:
          stub.demoteReason ?? "no real-handle twin creator found for this stub's video(s)",
      });
    }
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
      renames,
    },
  };
}
