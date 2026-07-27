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

/** All rows sharing one `(platform, lower(btrim(username)))` fold. */
export interface DedupeGroup {
  platform: Platform;
  /** The canonical username every row in the group folds to. */
  fold: string;
  rows: DedupeCandidateRow[];
  /**
   * How many DISTINCT `ConnectedAccount.platformUserId` values the platform
   * currently associates with this fold. 1 ⇒ one real account wore both
   * rows; ≥2 ⇒ the string is a display name shared by several real accounts.
   */
  distinctPlatformUserIds: number;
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
   * `platformVideoId`s the survivor already holds AND a loser also holds.
   * Re-pointing these would violate `@@unique([creatorId, platformVideoId])`,
   * so the loser's copy is DELETED instead of moved. These are the only
   * PublicCreatorVideo rows this merge destroys, and the count is exactly the
   * expected drop in the table's total.
   */
  duplicateVideoIds: string[];
  /** Loser-held `platformVideoId`s that move to the survivor. */
  repointedVideoIds: string[];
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

  const displayName = pickDisplayName(group.rows, group.fold);
  if (survivor.displayName === null && displayName) {
    absorbed.displayName = displayName;
  }

  const canonicalUsername = group.fold;
  const usernameRewrite =
    survivor.username === canonicalUsername
      ? null
      : { from: survivor.username, to: canonicalUsername };

  const survivorVideoIds = new Set(survivor.platformVideoIds);
  const duplicateVideoIds: string[] = [];
  const repointedVideoIds: string[] = [];
  const claimed = new Set(survivorVideoIds);
  for (const loser of losers) {
    for (const videoId of loser.platformVideoIds) {
      if (claimed.has(videoId)) duplicateVideoIds.push(videoId);
      else {
        claimed.add(videoId);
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
