/**
 * The wire shapes of a community coach's "Add a UGC deal" popup
 * (GET /api/org/members/[creatorId]/joinable, POST .../deals/join, POST .../deals).
 *
 * ⛔ CLIENT-SAFE: types only. No prisma, no next, no server module.
 */
import type { DealEditableValues } from "@/lib/campaigns/deal-fields";

/**
 * The master's pay values the creator card leaves out: the rest of
 * DEAL_EDITABLE_FIELDS' pay. With the card's six they are the master's whole
 * pay, so a coach's form shows, and diffs against, what the replica gets.
 */
export type JoinableDealMorePay = Pick<
  DealEditableValues,
  | "viewBonusMode"
  | "cpmTiers"
  | "cpmMode"
  | "cpmMinViews"
  | "tierEvaluationMode"
  | "viewAggregationMode"
  | "viewFreezeDays"
  | "retainerEnabled"
  | "retainerAmount"
  | "flatRateEnabled"
  | "flatRateAmount"
>;

/** One open UGC deal the STUDENT can join: the creator join card, plus the terms a coach prefills. */
// ponytail: optional only so the creator card mapper (toCoachJoinableDeal in
// lib/campaign/joinable-list.ts) and the review-harness fixtures still type.
// The coach list (coachJoinableDeals) always sends all of them; make them
// required once those carry them.
export interface JoinableDeal extends Partial<JoinableDealMorePay> {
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
