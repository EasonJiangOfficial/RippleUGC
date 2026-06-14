/**
 * Shared named TS types for the Community feature.
 *
 * A Community is a `User` with `role = BRAND` and `orgType = COMMUNITY`.
 * Community is a LAYER ABOVE BRANDS: every aggregation groups by member
 * `userId` across ALL their campaigns/brands, never a single `campaignId`.
 *
 * Money MUST NEVER reach the member-facing path — that is enforced here by
 * type (the member-facing `CommunityMemberRow` has no earnings field) and by
 * test. Leader-facing earnings live in a separate `*WithEarnings` shape.
 *
 * See docs/plans/community-feature.md.
 */

/** Leaderboard / aggregation time window. */
export type LeaderboardWindow = "7d" | "30d" | "all";

/**
 * One member's cross-brand activity rollup. NO earnings field by design —
 * this is the shape both the leader and the member-facing paths render.
 * Leader-facing earnings are layered on separately (see
 * `CommunityMemberRowWithEarnings`) so money can never leak to members.
 */
export interface CommunityMemberRow {
  creatorId: string;
  name: string | null;
  image: string | null;
  totalViews: number;
  videoCount: number;
  brandCount: number;
  /** Distinct brand names across the member's campaigns (brandId != null). */
  brands: string[];
  /**
   * Distinct campaign names across the member's own Campaign rows (the campaigns
   * the leader has placed them into). Surfaced on the creators page + available
   * to the dashboard. Money-free.
   */
  campaigns: string[];
  /** Count of {@link campaigns} (convenience for sortable table columns). */
  campaignCount: number;
}

/**
 * Leader-only extension of {@link CommunityMemberRow} carrying read-only
 * earnings METRICS (no payout processing). `totalEarnings` is a plain number
 * already serialized from Prisma.Decimal via `toNum` at the boundary.
 */
export interface CommunityMemberRowWithEarnings extends CommunityMemberRow {
  totalEarnings: number;
}

/**
 * One connected-account handle on a leaderboard entry: platform + bare
 * username (no "@"). Money-free and email-free by design — safe to serialize
 * on any leaderboard payload.
 */
export interface LeaderboardAccount {
  platform: "INSTAGRAM" | "TIKTOK" | "YOUTUBE" | "FACEBOOK";
  username: string;
  /**
   * Server-resolved public profile URL (new tab) or null when none can be
   * built. Computed via `buildProfileUrlMap` so YouTube uses the channel id
   * and TikTok the real @handle from a permalink — the stored `username`
   * alone yields a 404 for both (see lib/account-profile-url.ts).
   */
  profileUrl?: string | null;
}

/** A single ranked leaderboard entry (no money). */
export interface CommunityLeaderboardEntry {
  rank: number;
  creatorId: string;
  name: string | null;
  image: string | null;
  totalViews: number;
  videoCount: number;
  /**
   * LEADER-ONLY total earnings (read-only metric). Set ONLY by leader-facing
   * builders (rankLeaderboard with an earnings map); member-facing payloads
   * never populate it - pinned by test.
   */
  totalEarnings?: number;
  /**
   * Per-platform @handles. The unified-leaderboard payloads decorate EVERY
   * ranked row (cards + the all-creators medal rows render them at any
   * depth); capped consumers may decorate only their top rows. Populated by
   * `attachLeaderboardAccounts` — brand-scoped (`campaign.brandId`) or
   * community-scoped (all the member's accounts) exactly like the
   * `aggregateTopCreators` accounts pattern. Optional: plain `rankLeaderboard`
   * output omits it.
   */
  accounts?: LeaderboardAccount[];
}

/** Leader dashboard response. Members array MAY carry earnings (leader only). */
export interface CommunityDashboardResponse {
  communityName: string;
  totalMembers: number;
  totalVideos: number;
  totalViews: number;
  members: CommunityMemberRowWithEarnings[];
  leaderboard: CommunityLeaderboardEntry[];
}

/** Member-facing community response. NO money anywhere. */
export interface CommunityMemberFacingResponse {
  communityName: string;
  totalMembers: number;
  totalVideos: number;
  totalViews: number;
  members: CommunityMemberRow[];
  leaderboard: CommunityLeaderboardEntry[];
}

/** Signed payload carried in the `rc_impersonate` httpOnly cookie. */
export interface ImpersonationClaim {
  sessionId: string;
  leaderId: string;
  creatorId: string;
}
