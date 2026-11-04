/**
 * The wire shapes of a community coach's "Add a UGC deal" popup
 * (GET /api/org/members/[creatorId]/joinable, POST .../deals/join, POST .../deals).
 *
 * ⛔ CLIENT-SAFE: types only. No prisma, no next, no server module.
 */

/** One open UGC deal the STUDENT can join: the creator join card, plus the terms a coach prefills. */
export interface JoinableDeal {
  id: string;
  name: string;
  description: string | null;
  color: string;
  /** A ready-to-render URL, or null (show the color dot). */
  logoUrl: string | null;
  brandLabel: string;
  niche: string | null;
  /** The brand sets the terms: name, hashtags, posts per day and pay are read-only. */
  brandSponsored: boolean;
  paymentPerVideo: number | null;
  basePayMinViews: number;
  cpmRate: number | null;
  cpmViewUnit: number;
  cpmCapViews: number | null;
  viewBonuses: { views: number; bonus: number }[];
  defaultHashtags: string | null;
  /** Posts per day. */
  dailyVideos: number;
}

/**
 * An account the coach picked that did not go on the new deal. The deal is
 * still made: a bind failure never undoes a committed create or join.
 */
export interface AccountBindError {
  accountId: string;
  /** One plain sentence for the coach. */
  error: string;
}
