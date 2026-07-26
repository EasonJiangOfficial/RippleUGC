/**
 * Client-safe types for the public review link.
 *
 * Pure types + no server imports, so the logged-out page, its components, and
 * the route tests all share ONE definition of the wire shape without pulling
 * Prisma into the browser bundle (same rule as lib/approval/queue-types.ts).
 */
import type { ReviewLinkState } from "./constants";

/** Inputs to the two-party auto-feedback resolution. */
export interface TwoPartyToggleInput {
  /** `User.autoFeedbackEnabled` of the post's CREATOR. */
  readonly creatorEnabled: boolean;
  /** `User.autoFeedbackEnabled` of the campaign's BRAND. */
  readonly brandEnabled: boolean;
  /** `ScheduledPost.autoFeedbackOverride` — null/undefined = inherit. */
  readonly postOverride: boolean | null | undefined;
}

/**
 * What a reviewer may currently DO with this link. Derived from post status,
 * never sent by the client.
 */
export type ReviewAction = "APPROVE" | "FEEDBACK";

/**
 * The review status the page renders. Intentionally COARSER than
 * `ScheduledPost.status`: a reviewer needs "still waiting / approved / changes
 * requested", not our publishing pipeline's internal state machine. Collapsing
 * the enum here is a privacy decision as much as a UX one — SCHEDULED,
 * PUBLISHING, PARTIALLY_PUBLISHED, FAILED and CANCELLED are brand-internal
 * operational states that an anonymous reviewer has no business reading.
 */
export type PublicReviewStatus =
  | "PENDING"
  | "APPROVED"
  | "CHANGES_REQUESTED"
  | "CLOSED";

/**
 * THE public GET payload. This is the complete, exhaustive set of fields the
 * anonymous endpoint returns — asserted by exact object equality in
 * `lib/review-link/__tests__/public-view.test.ts` so a future field added to
 * the underlying select cannot silently ride along into a public response.
 *
 * Every field is justified in `toPublicReviewView`.
 */
export interface PublicReviewView {
  /** Coarse status (see PublicReviewStatus). */
  readonly status: PublicReviewStatus;
  /** Which actions the page should offer right now. Empty once decided. */
  readonly availableActions: readonly ReviewAction[];
  /** Campaign/brief NAME only — the context needed to judge the video. */
  readonly campaignName: string | null;
  /** The caption that will be posted with the video. */
  readonly caption: string;
  /** Creator DISPLAY NAME only — never email, never id. */
  readonly creatorName: string | null;
  /** Public CDN video URL (media.rippleugc.com), or null if unavailable. */
  readonly videoUrl: string | null;
  /** Public CDN poster image, or null. */
  readonly thumbnailUrl: string | null;
  /** Feedback already left through this link, so a revisit sees it. */
  readonly submittedFeedback: string | null;
  /** ISO timestamp the link stops working — the page shows a countdown. */
  readonly expiresAt: string;
}

/** Successful public GET body. */
export interface PublicReviewOkResponse {
  readonly state: Extract<ReviewLinkState, "OK">;
  readonly review: PublicReviewView;
}

/**
 * Unusable-link body. Carries ONLY the reason — no post data whatsoever, so a
 * revoked or expired link leaks nothing about the video it used to show.
 */
export interface PublicReviewUnavailableResponse {
  readonly state: Exclude<ReviewLinkState, "OK">;
}

export type PublicReviewResponse =
  | PublicReviewOkResponse
  | PublicReviewUnavailableResponse;

/** POST /approve and /feedback success body. */
export interface PublicReviewActionResponse {
  readonly ok: true;
  /** The status AFTER the action (idempotent replays report the same value). */
  readonly status: PublicReviewStatus;
  /**
   * True when this request performed the transition; false when it was an
   * idempotent replay of an already-applied decision. The page renders the
   * same confirmation either way — this exists for tests and telemetry.
   */
  readonly applied: boolean;
}
