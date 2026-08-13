/**
 * PURE planning layer for the PublicCreator case-collision merge — the
 * decision half of scripts/dedupe-public-creators.ts, split out so every
 * judgement it makes (which row survives, which pairs are too ambiguous to
 * touch, which videos are genuine duplicates, how admin flags combine) is
 * unit-testable without a database.
 *
 * No I/O, no Prisma, no clock. Feed it rows, get a plan.
 *
 * ─── Background ────────────────────────────────────────────────────────────
 * Postgres unique indexes are case-sensitive, so `@@unique([platform,
 * username])` admitted both ("YOUTUBE","Eason Jiang") and ("YOUTUBE","eason
 * jiang"). Production held 76 such two-row groups on 2026-07-26. See
 * lib/inspiration/creator-identity.ts for the producers and
 * prisma/migrations/20260726140000_public_creator_ci_unique_username for the
 * constraint that stops new ones.
 */
import type { Platform } from "@prisma/client";
import {
  canonicalCreatorUsername,
  isHandleShapedUsername,
} from "@/lib/inspiration/creator-identity";

/** One PublicCreator row, reduced to what a merge decision needs. */
export interface DedupeCandidateRow {
  id: string;
  platform: Platform;
  username: string;
  displayName: string | null;
  source: "ADMIN" | "PLATFORM";
  createdAt: Date;
  isPopular: boolean;
  promotedByAdmin: boolean;
  excludedByAdmin: boolean;
  autoActive: boolean;
  maxVideoViews: number;
  igUserId: string | null;
  sourcedFromConnectedAccountId: string | null;
  followerCount: number | null;
  profilePicUrl: string | null;
  profileSyncedAt: Date | null;
  popularNicheId: string | null;
  popularCampaignId: string | null;
  refreshTargetCount: number;
  /** `PublicCreatorVideo.platformVideoId` values held by this row. */
  platformVideoIds: string[];
}

/**
 * How a group was discovered. Defaults to `"fold"` (the ORIGINAL #1104
 * username-fold signal) when omitted, so every pre-existing fixture/call
 * site that never set it keeps behaving exactly as before.
 *
 *  - `"fold"`: rows share `lower(btrim(username))` — case/whitespace
 *    duplicates. classifyGroup applies the original evidence ladder
 *    (video overlap / handle uniqueness / connected identity).
 *  - `"identity"`: rows share a non-null `igUserId` across DIFFERENT
 *    usernames — a RENAME. DEFINITIVE (the provider's own numeric account
 *    id), so classifyGroup always returns "same-account" for these. A
 *    handle rename can never be seen by the username fold, which is
 *    exactly why this signal exists (see module doc).
 *  - `"video-overlap"`: rows share >= CROSS_FOLD_VIDEO_OVERLAP_THRESHOLD
 *    provider video ids across DIFFERENT usernames with NO matching
 *    igUserId. WEAK evidence alone — could be one person legitimately
 *    running several distinct accounts (cross-posting), or a scrape
 *    mis-attribution — so classifyGroup always returns "ambiguous" for
 *    these; never merged without --force, same as the original 9
 *    ambiguous YouTube fold groups.
 */
export type GroupKind = "fold" | "identity" | "video-overlap";

/** All rows one grouping signal considers the same real-world account. */
export interface DedupeGroup {
  platform: Platform;
  /**
   * For `kind: "fold"` (default): the canonical username every row in the
   * group folds to. For `"identity"` / `"video-overlap"` groups (which by
   * construction span DIFFERENT usernames) this is a cosmetic label for
   * reporting only — e.g. `"nickdpredicts ↔ talkswitnick"` — never a real
   * fold, and never consulted by classifyGroup for those kinds.
   */
  fold: string;
  rows: DedupeCandidateRow[];
  /**
   * How many DISTINCT `ConnectedAccount.platformUserId` values the platform
   * currently associates with this fold. 1 ⇒ one real account wore both
   * rows; ≥2 ⇒ the string is a display name shared by several real accounts.
   * Meaningless (and unused) for `"identity"` / `"video-overlap"` groups.
   */
  distinctPlatformUserIds: number;
  /** See {@link GroupKind}. Omitted ⇒ `"fold"`. */
  kind?: GroupKind;
}

export type GroupVerdict = "same-account" | "ambiguous";

export interface GroupClassification {
  verdict: GroupVerdict;
  /** Which signal decided it — printed in the report, never inferred later. */
  reason: string;
}

/**
 * Decide whether a fold group is confidently ONE creator or two different
 * ones wearing the same string. Signals, strongest first:
 *
 *  1. SHARED VIDEO IDS. `platformVideoId` is provider-issued and unforgeable;
 *     if both rows hold the same video, they scraped the same account. This
 *     is the only signal that is evidence rather than inference.
 *  2. THE FOLD IS A REAL HANDLE ON A HANDLE-KEYED PLATFORM. Instagram and
 *     TikTok usernames are globally unique on the platform, so two rows for
 *     `@rence` on TikTok ARE @rence — no amount of connected-account noise
 *     changes that. (YouTube is excluded precisely because its stored
 *     "username" is a channel TITLE, which is not unique and not addressable.)
 *  3. A SINGLE CONNECTED IDENTITY. Both rows derive from
 *     `ConnectedAccount.username`; if the platform maps this fold to exactly
 *     one `platformUserId`, one account produced both.
 *
 * Anything else is AMBIGUOUS and must not be merged. In production all nine
 * ambiguous groups are YouTube titles mapping to 2–5 distinct channel ids
 * ("Maria" → 5, "Jake" → 4, "Alex" → 3), all owned by single users running
 * several channels under one display name. Both rows in each pair have zero
 * videos and were never successfully scraped, so nothing in our data can say
 * which channel either row meant. Merging them CONFLATES real accounts rather
 * than de-duplicating one; leaving them split preserves an ambiguity a future
 * channel-id backfill can still resolve.
 */
export function classifyGroup(group: DedupeGroup): GroupClassification {
  if (group.kind === "identity") {
    return {
      verdict: "same-account",
      reason: `equal non-null igUserId across ${group.rows.length} rows — same provider account under a different handle (a rename), independent of the username fold`,
    };
  }
  if (group.kind === "video-overlap") {
    return {
      verdict: "ambiguous",
      reason:
        "shares provider video id(s) across DIFFERENT usernames with no matching igUserId — evidence alone, not proof: could be one person cross-posting under several real accounts, or a scrape mis-attribution",
    };
  }
  const overlap = duplicatePlatformVideoIds(group.rows);
  if (overlap.length > 0) {
    return {
      verdict: "same-account",
      reason: `shares ${overlap.length} provider video id(s)`,
    };
  }
  if (
    (group.platform === "INSTAGRAM" || group.platform === "TIKTOK") &&
    isHandleShapedUsername(group.fold)
  ) {
    return {
      verdict: "same-account",
      reason: `${group.platform} handles are globally unique — the fold IS the identity`,
    };
  }
  if (group.distinctPlatformUserIds === 1) {
    return {
      verdict: "same-account",
      reason: "fold resolves to exactly 1 connected platform identity",
    };
  }
  return {
    verdict: "ambiguous",
    reason:
      group.distinctPlatformUserIds > 1
        ? `fold maps to ${group.distinctPlatformUserIds} distinct platform identities`
        : "no video overlap and no connected identity to disambiguate",
  };
}

/** `platformVideoId`s held by more than one row in the group. */
export function duplicatePlatformVideoIds(
  rows: readonly DedupeCandidateRow[],
): string[] {
  const seen = new Set<string>();
  const dupes = new Set<string>();
  for (const row of rows) {
    const own = new Set(row.platformVideoIds);
    for (const id of own) {
      if (seen.has(id)) dupes.add(id);
      else seen.add(id);
    }
  }
  return [...dupes];
}

/**
 * Pick the row that survives the merge — the ANCHORED identity, not merely
 * the fattest row.
 *
 * Ordering, highest priority first:
 *   1. MOST REFRESH TARGETS. `RefreshTarget` is what every
 *      `CampaignRefreshLink` renders through (858 links in production), and
 *      it is the row the rest of the system already resolves this handle to
 *      (see lib/refresh/targets.ts::resolvePublicCreatorIdentity, which
 *      adopts target-first). Choosing the anchored row means the merge
 *      re-points ZERO targets and ZERO campaign links in the overwhelmingly
 *      common case — the least-mutation outcome, and therefore the safest.
 *   2. MOST VIDEOS, then 3. HIGHEST maxVideoViews — the brief's "richer data"
 *      tie-breakers. Note videos are never LOST either way: the loser's are
 *      re-pointed onto the survivor, so this only decides which row's id the
 *      merged history hangs off.
 *   4. OLDEST createdAt, then 5. lowest id — total, deterministic order, so
 *      the same input always produces the same plan. Oldest-wins also matches
 *      resolvePublicCreatorIdentity's #SEC-7 adoption rule.
 */
export function pickSurvivor(
  rows: readonly DedupeCandidateRow[],
): DedupeCandidateRow {
  if (rows.length === 0) throw new Error("pickSurvivor: empty group");
  return [...rows].sort(compareSurvivorPreference)[0];
}

function compareSurvivorPreference(
  a: DedupeCandidateRow,
  b: DedupeCandidateRow,
): number {
  if (a.refreshTargetCount !== b.refreshTargetCount)
    return b.refreshTargetCount - a.refreshTargetCount;
  if (a.platformVideoIds.length !== b.platformVideoIds.length)
    return b.platformVideoIds.length - a.platformVideoIds.length;
  if (a.maxVideoViews !== b.maxVideoViews) return b.maxVideoViews - a.maxVideoViews;
  const t = a.createdAt.getTime() - b.createdAt.getTime();
  if (t !== 0) return t;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Scalar columns the survivor may absorb from a loser when it has none. */
export interface AbsorbedFields {
  igUserId?: string;
  sourcedFromConnectedAccountId?: string;
  followerCount?: number;
  profilePicUrl?: string;
  profileSyncedAt?: Date;
  popularNicheId?: string;
  popularCampaignId?: string;
  displayName?: string;
}

/** Admin/popularity flags after combining every row in the group. */
export interface MergedFlags {
  /**
   * OR across the group. An admin's removal is never undone by a merge —
   * "never resurrect something an admin removed".
   */
  excludedByAdmin: boolean;
  /**
   * OR across the group, but LOSES to excludedByAdmin. The two columns are
   * mutually exclusive by construction everywhere else (every write path that
   * sets one clears the other), and a merge must not be the one place that
   * produces a row with both set.
   */
  promotedByAdmin: boolean;
  /** OR across the group — any live backing account keeps the row active. */
  autoActive: boolean;
}

/**
 * One exact (creatorId, platformVideoId) row applyMerge must act on.
 * Precise per-row instructions rather than a flat `platformVideoId[]` list
 * scoped to `{ creatorId: { in: loserIds } }` — see finding 3 / #1104-repair:
 * on a 3+-row group, a video id held by TWO losers but not the survivor must
 * lose only the SECOND holder's copy, and a batched `creatorId: { in:
 * loserIds }` predicate cannot express "all but one of these losers" — it
 * either matches all of them (deleting the video from the corpus entirely,
 * the bug) or none.
 */
export interface VideoRowInstruction {
  creatorId: string;
  platformVideoId: string;
}

export interface MergePlan {
  platform: Platform;
  fold: string;
  survivorId: string;
  loserIds: string[];
  /** Survivor's username after canonicalization (may equal its current one). */
  canonicalUsername: string;
  /** Set when the survivor's stored username is not already canonical. */
  usernameRewrite: { from: string; to: string } | null;
  flags: MergedFlags;
  absorbed: AbsorbedFields;
  /**
   * `platformVideoId`s deleted rather than moved — reporting/gate-(c) view.
   * On a group larger than 2 rows the SAME id can appear more than once
   * (one entry per redundant holder deleted), so `.length` is the number of
   * ROWS deleted, not the number of distinct ids — exactly the count gate
   * (c) needs to balance the projected `PublicCreatorVideo` total. See
   * `videoDeletions` for the exact (creatorId, platformVideoId) rows this
   * summarizes — applyMerge executes THAT, never a re-derivation from this
   * flat list.
   */
  duplicateVideoIds: string[];
  /** Loser-held `platformVideoId`s that move to the survivor (reporting view; see `videoRepoints`). */
  repointedVideoIds: string[];
  /**
   * Exact rows to DELETE. Every entry's `platformVideoId` is already held by
   * the survivor OR by an earlier (donors-ordered) loser — the row is
   * strictly redundant. Executing these individually (never a batched
   * `creatorId: { in: loserIds } `) is what makes a 3+-row group safe: only
   * the SPECIFIC redundant holder is deleted, never every holder of an id
   * that happens to repeat across losers.
   */
  videoDeletions: VideoRowInstruction[];
  /**
   * Exact rows to REPOINT onto the survivor — exactly ONE holder per
   * distinct `platformVideoId` not already on the survivor (the first
   * holder encountered in donors order; every OTHER holder of that same id
   * is a `videoDeletions` entry instead, never a second repoint of the same
   * id, which would violate `@@unique([creatorId, platformVideoId])`).
   */
  videoRepoints: VideoRowInstruction[];
}

/**
 * Build the full merge plan for a confidently-same-account group.
 *
 * Throws on an ambiguous group rather than quietly returning something —
 * "don't merge the ambiguous ones" is a safety property, and a planner that
 * silently produced a plan for one would make that property depend on every
 * caller remembering to check first.
 */
export function planMerge(group: DedupeGroup): MergePlan {
  const classification = classifyGroup(group);
  if (classification.verdict !== "same-account") {
    throw new Error(
      `planMerge refused an ambiguous group (${group.platform} "${group.fold}"): ${classification.reason}`,
    );
  }

  const survivor = pickSurvivor(group.rows);
  const losers = group.rows.filter((r) => r.id !== survivor.id);

  const excludedByAdmin = group.rows.some((r) => r.excludedByAdmin);
  const flags: MergedFlags = {
    excludedByAdmin,
    promotedByAdmin: !excludedByAdmin && group.rows.some((r) => r.promotedByAdmin),
    autoActive: group.rows.some((r) => r.autoActive),
  };

  // Fill-if-null from the losers, oldest-first so the result is deterministic
  // and the longest-standing value wins a contest between two non-null ones.
  const donors = [...losers].sort(
    (a, b) => a.createdAt.getTime() - b.createdAt.getTime(),
  );
  const absorbed: AbsorbedFields = {};
  const absorb = <K extends keyof AbsorbedFields>(
    key: K,
    current: AbsorbedFields[K] | null,
    pick: (row: DedupeCandidateRow) => AbsorbedFields[K] | null,
  ): void => {
    if (current !== null && current !== undefined) return;
    for (const donor of donors) {
      const value = pick(donor);
      if (value !== null && value !== undefined) {
        absorbed[key] = value;
        return;
      }
    }
  };
  absorb("igUserId", survivor.igUserId, (r) => r.igUserId);
  absorb(
    "sourcedFromConnectedAccountId",
    survivor.sourcedFromConnectedAccountId,
    (r) => r.sourcedFromConnectedAccountId,
  );
  absorb("followerCount", survivor.followerCount, (r) => r.followerCount);
  absorb("profilePicUrl", survivor.profilePicUrl, (r) => r.profilePicUrl);
  absorb("profileSyncedAt", survivor.profileSyncedAt, (r) => r.profileSyncedAt);
  absorb("popularNicheId", survivor.popularNicheId, (r) => r.popularNicheId);
  absorb("popularCampaignId", survivor.popularCampaignId, (r) => r.popularCampaignId);

  // `pickDisplayName`'s username-rescue fallback assumes every row's
  // username is a variant of the SAME handle (the fold) — exactly true for
  // "fold" groups, but never true for "identity"/"video-overlap"
  // (cross-fold) groups, where the two rows are genuinely DIFFERENT real
  // handles. Passing the cosmetic "A ↔ B" label as `fold` there would never
  // match either username, so the fallback would "rescue" one handle as a
  // fake displayName for the other — nonsensical (a handle is not a display
  // name). Cross-fold groups therefore only ever absorb an EXISTING
  // displayName, never synthesize one from the other row's handle.
  const displayName =
    group.kind === "identity" || group.kind === "video-overlap"
      ? group.rows.map((r) => r.displayName?.trim()).find((d): d is string => !!d) ?? null
      : pickDisplayName(group.rows, group.fold);
  if (survivor.displayName === null && displayName) {
    absorbed.displayName = displayName;
  }

  // Rename-class ("identity") merges must NOT force the survivor onto the
  // group's cosmetic label — group.fold there is a "usernameA ↔ usernameB"
  // display string, not a real shared fold, and the two rows are genuinely
  // different real handles (one is the account's CURRENT handle). The
  // survivor keeps its own handle; only a hygiene canonicalization of that
  // SAME handle (trim/case) is ever applied, never a cross-handle rewrite.
  // Only "fold" groups (the original case/whitespace-collision class) ever
  // rewrite the survivor onto a shared canonical fold.
  const canonicalUsername =
    group.kind === "identity"
      ? canonicalCreatorUsername(survivor.username)
      : group.fold;
  const usernameRewrite =
    survivor.username === canonicalUsername
      ? null
      : { from: survivor.username, to: canonicalUsername };

  // `claimedBy` tracks, per distinct platformVideoId, WHICH row (the
  // survivor, or the first loser encountered in donors/oldest-first order)
  // already "owns" it in the merged result. Every OTHER holder of that same
  // id — a second, third, ... loser — is redundant and gets its OWN
  // (creatorId, platformVideoId) deletion instruction, never a batched one
  // scoped to every loser. This is the finding-3 fix: on a 2-row group there
  // is only ever at most one other holder, so this reduces to the original
  // behavior exactly (see the existing fixture tests below); on a 3+-row
  // group it is what stops a video held by two losers (but not the
  // survivor) from being deleted from BOTH instead of moved from one.
  const claimedBy = new Map<string, string>();
  for (const videoId of survivor.platformVideoIds) claimedBy.set(videoId, survivor.id);
  const duplicateVideoIds: string[] = [];
  const repointedVideoIds: string[] = [];
  const videoDeletions: VideoRowInstruction[] = [];
  const videoRepoints: VideoRowInstruction[] = [];
  for (const loser of donors) {
    for (const videoId of new Set(loser.platformVideoIds)) {
      if (claimedBy.has(videoId)) {
        // Survivor, or an earlier loser, already holds this id — THIS
        // loser's copy specifically is the redundant one.
        videoDeletions.push({ creatorId: loser.id, platformVideoId: videoId });
        duplicateVideoIds.push(videoId);
      } else {
        claimedBy.set(videoId, loser.id);
        videoRepoints.push({ creatorId: loser.id, platformVideoId: videoId });
        repointedVideoIds.push(videoId);
      }
    }
  }

  return {
    platform: group.platform,
    fold: group.fold,
    survivorId: survivor.id,
    loserIds: losers.map((r) => r.id),
    canonicalUsername,
    usernameRewrite,
    flags,
    absorbed,
    duplicateVideoIds,
    repointedVideoIds,
    videoDeletions,
    videoRepoints,
  };
}

/**
 * The best human-readable name available anywhere in the group.
 *
 * An existing `displayName` always wins. Otherwise the group's own usernames
 * ARE the source: exactly one side of every collision is a legacy row whose
 * "username" is the display string the provider gave us ("Ryan Vee Thomas",
 * "Loki | Fitness and Health", "HENRYSCreations"). Merging discards one of
 * those strings, so it is captured here before it is lost — which is also the
 * cheapest available fix for `displayName` being NULL on 630/630 rows.
 *
 * A username that merely differs in CASE from the canonical fold
 * ("Rence" → "rence") still counts: it is a better label to render than the
 * flattened form, and it is the only capitalization signal we have. A
 * username identical to the fold carries nothing and is skipped, leaving the
 * field for lib/scrape/public-creator-profile-sync.ts to fill properly.
 */
export function pickDisplayName(
  rows: readonly DedupeCandidateRow[],
  fold: string,
): string | null {
  for (const row of rows) {
    const existing = row.displayName?.trim();
    if (existing) return existing;
  }
  // Prefer the most information-dense candidate: the longest trimmed username
  // that is not already the bare fold. Length is a proxy for "has spaces and
  // real words" vs "is the handle again".
  const candidates = rows
    .map((r) => r.username.trim())
    .filter((u) => u.length > 0 && u !== fold)
    .sort((a, b) => b.length - a.length || (a < b ? -1 : 1));
  return candidates[0] ?? null;
}

/**
 * Rows that are NOT in any collision group but whose username is not stored
 * in canonical form — the trailing-space / mixed-case singletons. Folding
 * them is collision-free by construction (they are, by definition, the only
 * row at their fold) and is what lets the partial unique index eventually
 * cover the whole table.
 */
export interface NormalizePlan {
  id: string;
  from: string;
  to: string;
  /** Display string rescued out of `username`, or null if there is none. */
  displayName: string | null;
}

export function planNormalize(
  row: Pick<DedupeCandidateRow, "id" | "username" | "displayName">,
): NormalizePlan | null {
  const to = canonicalCreatorUsername(row.username);
  if (!to || to === row.username) return null;
  const rawTrimmed = row.username.trim();
  return {
    id: row.id,
    from: row.username,
    to,
    displayName:
      row.displayName === null && rawTrimmed !== to ? rawTrimmed : null,
  };
}

/**
 * ─── Cross-fold rename detection (finding 1, 2026-07-26) ───────────────────
 *
 * PR #1104 merged only CASE-FOLD duplicates — groups under
 * `lower(btrim(username))`. That definition structurally cannot see a handle
 * RENAME: two rows for the same real account under two DIFFERENT handles
 * never share a fold, so they were invisible to the original detector and
 * the partial unique index it shipped. A production probe (2026-07-26) found
 * exactly this: 3 Instagram accounts each holding two `PublicCreator` rows —
 * one per handle the account has worn — proven by a shared, provider-issued,
 * numeric `igUserId`.
 *
 * The functions below are the pure "how do we FIND a rename" half. What to
 * do once found is unchanged: `classifyGroup` treats an `"identity"`-kind
 * group as definitively the same account (the numeric id IS the account),
 * and a `"video-overlap"`-kind group — evidence that is real but not proof —
 * as ambiguous, exactly like the original 9 ambiguous YouTube fold groups.
 */

/** A PublicCreator row reduced to what cross-fold video-overlap detection needs. */
export interface VideoOverlapCandidateRow {
  id: string;
  platform: Platform;
  /** Canonical username — used only to tell rows in the SAME fold apart (excluded). */
  fold: string;
  platformVideoIds: readonly string[];
}

/** A pair of DIFFERENT-fold rows sharing provider video ids on one platform. */
export interface VideoOverlapPair {
  platform: Platform;
  aId: string;
  bId: string;
  sharedVideoIds: string[];
}

/**
 * Minimum shared provider video ids for a cross-fold pair to be surfaced at
 * all. Chosen from production evidence, not guessed: it is the LOWEST count
 * among the two real corroborated pairs found in production (samba.liftz /
 * tradingwifniki, 3 shared ids; nik1talks / nik1vibez, 7). A threshold of 3
 * surfaces every pair with at least as much evidence as the weakest
 * confirmed case, while suppressing the far more common single-shared-id
 * accident (a duet, a repost, a scrape mis-attribution touching just one
 * id) that carries no real signal alone in a corpus this size. Below-
 * threshold overlap is invisible to this detector entirely — it is not
 * reported as ambiguous, it is simply not considered evidence.
 *
 * This is independent of, and does not gate, the "identity" (igUserId)
 * signal — a proven pair is proven regardless of how many videos it shares.
 */
export const CROSS_FOLD_VIDEO_OVERLAP_THRESHOLD = 3;

/**
 * Find every pair of DIFFERENT-fold, same-platform rows sharing at least
 * `threshold` provider video ids. Pure, no I/O — callers load rows and
 * (separately) decide whether a pair is already accounted for by a stronger
 * signal (e.g. a matching `igUserId`) before treating it as ambiguous.
 *
 * Implemented as an inverted index (videoId -> holder ids) rather than an
 * O(n^2) row-pair scan: only rows that actually share at least one video id
 * ever get compared, which is the overwhelming majority-empty case in a
 * corpus where most creators share nothing.
 */
export function findCrossFoldVideoOverlapPairs(
  rows: readonly VideoOverlapCandidateRow[],
  threshold: number = CROSS_FOLD_VIDEO_OVERLAP_THRESHOLD,
): VideoOverlapPair[] {
  const foldById = new Map(rows.map((r) => [r.id, r.fold]));
  const platformById = new Map(rows.map((r) => [r.id, r.platform]));

  // videoId key -> holder row ids (scoped per platform so two platforms can
  // never be compared even if a provider video id string were to collide).
  const holdersByVideo = new Map<string, Set<string>>();
  for (const row of rows) {
    for (const videoId of new Set(row.platformVideoIds)) {
      const key = `${row.platform}\u0000${videoId}`;
      let holders = holdersByVideo.get(key);
      if (!holders) holdersByVideo.set(key, (holders = new Set()));
      holders.add(row.id);
    }
  }

  const sharedByPair = new Map<
    string,
    { platform: Platform; aId: string; bId: string; sharedVideoIds: string[] }
  >();
  for (const [key, holders] of holdersByVideo) {
    if (holders.size < 2) continue;
    const videoId = key.slice(key.indexOf("\u0000") + 1);
    const ids = [...holders].sort();
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        const aId = ids[i];
        const bId = ids[j];
        if (foldById.get(aId) === foldById.get(bId)) continue; // same fold — not this detector's job
        const pairKey = `${aId}|${bId}`;
        let entry = sharedByPair.get(pairKey);
        if (!entry) {
          sharedByPair.set(
            pairKey,
            (entry = {
              platform: platformById.get(aId)!,
              aId,
              bId,
              sharedVideoIds: [],
            }),
          );
        }
        entry.sharedVideoIds.push(videoId);
      }
    }
  }

  return [...sharedByPair.values()]
    .filter((p) => p.sharedVideoIds.length >= threshold)
    .sort((a, b) => (a.aId < b.aId ? -1 : a.aId > b.aId ? 1 : a.bId < b.bId ? -1 : 1));
}
