/**
 * The review-link gate, REWRITTEN 2026-07-26 for the rule that replaced the
 * two-party opt-in.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * WHAT THIS FILE USED TO ASSERT, AND WHY EACH ASSERTION IS NOW DIFFERENT.
 *
 * The previous version pinned three properties. None was wrong; all three were
 * about a gate the owner has since removed ("There shouldn't be auto feedback.
 * The link itself should be just on all posts, on all Ripple rows If a Creator
 * has a video attached to the row"). Each is rewritten, not deleted:
 *
 *  1. "both parties must allow (AND, never OR)" — a 4-row truth table over
 *     `creatorEnabled` x `brandEnabled`. That gate is GONE, so the property it
 *     protected is gone with it. What replaces it below is the inverse
 *     property, and it is the one that now matters: NEITHER party's flag is
 *     consulted, so a post whose creator and brand both have auto-feedback OFF
 *     still gets a link. That is the whole point of the change, and it is
 *     asserted directly rather than left implicit.
 *  2. "the per-post override may only NARROW" — SURVIVES, unchanged in spirit
 *     and strengthened in scope. `autoFeedbackOverride` is now the per-post
 *     kill switch, and the "may only narrow" property is re-expressed as: no
 *     per-post value can override the account-wide switch.
 *  3. "structural preconditions" — the `videoId != null` half SURVIVES and is
 *     now load-bearing (it is also the mint trigger). The
 *     `campaign.brandId != null` half is DELIBERATELY DROPPED; a test now
 *     pins the new behaviour so the drop cannot silently regress back.
 * ────────────────────────────────────────────────────────────────────────────
 */
import { describe, it, expect } from "vitest";
import {
  reviewLinkSwitchedOff,
  publicReviewLinkAllowed,
} from "@/lib/review-link/gate";

/** A post that qualifies for a link under the new rule: it has a video. */
const base = {
  videoId: "vid-1",
  autoFeedbackOverride: null,
  ownerLinksDisabled: false,
  // A post that never involved an editor: no phase, no delivered cut. So
  // `videoId` IS the finished video, which is what makes `base` eligible.
  creativePhase: "NOT_STARTED",
  // No named job out: since 2026-10-13 the clocks are REQUIRED inputs, because
  // they, not the column, say the clips are at an editor.
  editClaimDueAt: null,
  editDeliveryDueAt: null,
  editedVideoId: null,
  // MOVED, 2026-09-05: `plannedEditRequests` became a REQUIRED gate input when
  // reason 3 of the editor hold (a paid Ripple-pool edit still AVAILABLE or
  // CLAIMED) was found to be fail-open here. Empty is "no editing job", which
  // is what makes `base` an ordinary eligible post.
  plannedEditRequests: [],
  // Owner 2026-10-23 ("do A"): a link exists only while approval is on. The
  // creator's own hold on a campaign-less post is the simplest "on".
  creatorRequireApproval: true,
  campaign: null,
} as const;

describe("publicReviewLinkAllowed — a video is the only requirement", () => {
  it("allows a post that simply has a video attached", () => {
    expect(publicReviewLinkAllowed(base)).toBe(true);
  });

  it("refuses a post with no video — a link to nothing is not reviewable", () => {
    // SURVIVES from the old suite. Also the mint trigger: this is the single
    // column all seven attach paths write.
    expect(publicReviewLinkAllowed({ ...base, videoId: null })).toBe(false);
  });

  it("REPLACES the two-party gate: neither party's consent flag is consulted", () => {
    // THE regression test for the owner's ruling. The old gate required
    // `creatorAutoFeedbackEnabled && brandAutoFeedbackEnabled`, both of which
    // default to false and were never writable by any UI — which is exactly why
    // 0 of 3,985 posts ever got a link. If anyone re-introduces a consent term,
    // this fails.
    //
    // Passing the dead flags explicitly (cast, since they are no longer part of
    // the input type) proves they are IGNORED rather than merely absent.
    const withBothPartiesOff = {
      ...base,
      creatorAutoFeedbackEnabled: false,
      brandAutoFeedbackEnabled: false,
    } as unknown as typeof base;
    expect(publicReviewLinkAllowed(withBothPartiesOff)).toBe(true);
  });

  it("REPLACES the brand-campaign precondition: a creator-own row still gets a link", () => {
    // The old gate refused any post whose campaign had no brandId (1,776
    // own-campaign rows + 159 campaign-less rows). Dropped on purpose — the
    // owner asked for "all Ripple rows", and the slide-out affordance exists so
    // the CREATOR can preview their own link. Safety is preserved elsewhere:
    // ACTING still requires PENDING_APPROVAL, which only a brand-sponsored
    // campaign with approval configured ever produces.
    const creatorOwnRow = {
      ...base,
      campaign: null,
    } as unknown as typeof base;
    expect(publicReviewLinkAllowed(creatorOwnRow)).toBe(true);
  });
});

describe("publicReviewLinkAllowed — the two kill switches", () => {
  it("the PER-POST switch turns the link off for that post alone", () => {
    expect(
      publicReviewLinkAllowed({ ...base, autoFeedbackOverride: false }),
    ).toBe(false);
  });

  it("the ACCOUNT-WIDE switch turns every link off for that owner", () => {
    expect(publicReviewLinkAllowed({ ...base, ownerLinksDisabled: true })).toBe(
      false,
    );
  });

  it("no per-post value can override the account-wide switch", () => {
    // The surviving "may only NARROW" property, re-expressed for the switches
    // that actually exist now. If a row-level flag could resurrect a link for a
    // user who switched their links off, the account-wide kill would be
    // decorative — the same failure the old test guarded against.
    for (const autoFeedbackOverride of [true, false, null]) {
      expect(
        publicReviewLinkAllowed({
          ...base,
          autoFeedbackOverride,
          ownerLinksDisabled: true,
        }),
      ).toBe(false);
    }
  });

  it("treats null/undefined per-post override as 'allowed', never as 'off'", () => {
    // Polarity is the whole lesson of the removed gate: a default that means
    // "off" makes the feature dead on arrival. `null` is the value on all 3,985
    // existing rows, so if it read as "off" nothing would ever get a link.
    for (const autoFeedbackOverride of [null, undefined]) {
      expect(
        reviewLinkSwitchedOff({
          postOverride: autoFeedbackOverride,
          ownerLinksDisabled: false,
        }),
      ).toBe(false);
    }
  });

  it("reviewLinkSwitchedOff is an OR over the two switches", () => {
    // Exhaustive truth table over (postOverride === false, ownerLinksDisabled).
    // Pins the operator shape so an AND mutation — which would require BOTH
    // switches to be thrown before a link died — is killed.
    const table: Array<[boolean | null, boolean, boolean]> = [
      [null, false, false],
      [false, false, true],
      [null, true, true],
      [false, true, true],
    ];
    for (const [postOverride, ownerLinksDisabled, expected] of table) {
      expect(reviewLinkSwitchedOff({ postOverride, ownerLinksDisabled })).toBe(
        expected,
      );
    }
  });

  it("a switched-off post with no video is still refused (video check is independent)", () => {
    expect(
      publicReviewLinkAllowed({
        videoId: null,
        autoFeedbackOverride: false,
        ownerLinksDisabled: true,
        creativePhase: "NOT_STARTED",
        editClaimDueAt: null,
        editDeliveryDueAt: null,
        editedVideoId: null,
        plannedEditRequests: [],
        creatorRequireApproval: true,
        campaign: null,
      }),
    ).toBe(false);
  });
});
