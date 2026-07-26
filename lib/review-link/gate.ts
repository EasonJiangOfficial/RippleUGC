/**
 * THE gate for the anonymous public review link.
 *
 * Every surface that mints, serves, or acts on a link funnels through
 * `publicReviewLinkAllowed` — the mint endpoint, the public GET, the approve
 * POST, and the feedback POST. That is the point: the question "may this post
 * have a public link?" is answered in exactly ONE place, so it cannot drift
 * between the endpoint that creates the URL and the endpoints that honour it.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * RELATIONSHIP TO THE EXISTING "AUTO FEEDBACK" GATE — two DIFFERENT questions.
 *
 * `postNeedsApproval` (lib/approval/gate.ts) answers "must this post be HELD
 * for pre-publish brand approval at all?" from the campaign's configuration
 * (`isBrandSponsoredCampaign` AND `requireApproval` AND `approvalMode !==
 * "NONE"`). That is a BRAND-side, PER-CAMPAIGN, transport-selection decision.
 *
 * This module answers a different question: "may an ANONYMOUS LINK HOLDER
 * decide this post?" That is a per-PARTY consent decision, and the creator is
 * a party to it in a way they are not to the campaign's transport config.
 *
 * The two compose as UPSTREAM -> DOWNSTREAM, not as substitutes, and this
 * module deliberately does NOT re-check `approvalMode` / `requireApproval`:
 *   - `postNeedsApproval` is what puts a post into PENDING_APPROVAL,
 *   - and acting on the link requires the post to BE in PENDING_APPROVAL
 *     (enforced in `applyReviewLinkDecision`, and again by the atomic claim
 *     inside `handleApprovalDecision`).
 * So the upstream condition is already materialized in the post's STATUS.
 * Re-testing `approvalMode !== "NONE"` here would be a redundant second copy
 * of a rule that lives in exactly one place today — and duplicating it is how
 * the two drift.
 *
 * CONSEQUENCE WORTH KNOWING (reported, not hidden): because acting requires
 * PENDING_APPROVAL, this surface is INERT for a campaign whose Auto Feedback
 * is off. A brand turns this on by enabling Auto Feedback on the campaign AND
 * both parties enabling the toggle below. That is inherent to reusing
 * `handleApprovalDecision` rather than forking its rules, which is the right
 * trade — but it does mean shipping this does not by itself make any existing
 * post reviewable.
 * ────────────────────────────────────────────────────────────────────────────
 */
import type { TwoPartyToggleInput } from "./types";

/**
 * Resolve the two-party auto-feedback toggle for one post.
 *
 * CONFLICT RULE — BOTH PARTIES MUST ALLOW. If either the creator or the brand
 * has auto-feedback off, there is no public link. This is an AND, never an OR.
 *
 * Why the creator gets an effective veto: approving through this link publishes
 * to the CREATOR's own connected social account, and publication is
 * irreversible — no database rollback un-posts an Instagram Reel. The party
 * that bears the irreversible consequence must be able to refuse. The brand
 * likewise vetoes because it owns the campaign and the reviewer relationship.
 * Requiring both means the surface is off unless everyone exposed to it agreed.
 *
 * The per-post override may only NARROW, never widen. `false` turns the link
 * off for this one post even when both parties are on (a sensitive video the
 * brand does not want circulating). `true` does NOT resurrect a link that a
 * party has switched off — a post-level flag must never override a person's
 * standing "no", or the veto above would be decorative.
 */
export function resolvePublicReviewAllowed(input: TwoPartyToggleInput): boolean {
  const { creatorEnabled, brandEnabled, postOverride } = input;

  // Both parties must allow. Missing/unknown reads as NOT allowed — an absent
  // brand (a creator-only campaign has no brandId) has nobody to consent on
  // its behalf, so it fails closed rather than defaulting to permitted.
  const bothPartiesAllow = creatorEnabled === true && brandEnabled === true;
  if (!bothPartiesAllow) return false;

  // Override can only narrow. `null`/`undefined` = inherit the defaults.
  if (postOverride === false) return false;

  return true;
}

/**
 * Is this post eligible for a public review link at all?
 *
 * Combines the two-party toggle with the structural preconditions. A post that
 * fails ANY of these has no link and no public surface:
 *
 *  - it must belong to a campaign with a brand (the reviewer is reviewing on
 *    the brand's behalf; a creator-only post has no brand-side reviewer), and
 *  - it must have a video to watch (a link to nothing is not reviewable), and
 *  - both parties must have auto-feedback on (see resolvePublicReviewAllowed).
 *
 * NOTE this deliberately does NOT check post STATUS. Eligibility to HOLD a
 * link is separate from eligibility to ACT on it: a link stays viewable after
 * the post is approved or rejected so the reviewer sees the outcome instead of
 * a 404. The state-machine guard for acting lives in `assertActionable`.
 */
export function publicReviewLinkAllowed(post: {
  videoId: string | null;
  campaign: { brandId: string | null } | null;
  autoFeedbackOverride: boolean | null;
  creatorAutoFeedbackEnabled: boolean;
  brandAutoFeedbackEnabled: boolean;
}): boolean {
  if (post.videoId == null) return false;
  if (post.campaign?.brandId == null) return false;

  return resolvePublicReviewAllowed({
    creatorEnabled: post.creatorAutoFeedbackEnabled,
    brandEnabled: post.brandAutoFeedbackEnabled,
    postOverride: post.autoFeedbackOverride,
  });
}
