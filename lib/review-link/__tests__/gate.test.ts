/**
 * The two-party gate — BOTH the creator AND the brand must allow.
 *
 * This is the rule that gives the creator an effective veto over a surface
 * that publishes to THEIR connected account. The mutation "make it an OR"
 * must be killed by these tests.
 */
import { describe, it, expect } from "vitest";
import {
  resolvePublicReviewAllowed,
  publicReviewLinkAllowed,
} from "@/lib/review-link/gate";

describe("resolvePublicReviewAllowed — both parties must allow (AND, never OR)", () => {
  it("allows only when BOTH parties are on", () => {
    expect(
      resolvePublicReviewAllowed({
        creatorEnabled: true,
        brandEnabled: true,
        postOverride: null,
      }),
    ).toBe(true);
  });

  it("refuses when the CREATOR is off, even though the brand is on", () => {
    // The creator's veto: approval publishes to the creator's own account.
    expect(
      resolvePublicReviewAllowed({
        creatorEnabled: false,
        brandEnabled: true,
        postOverride: null,
      }),
    ).toBe(false);
  });

  it("refuses when the BRAND is off, even though the creator is on", () => {
    expect(
      resolvePublicReviewAllowed({
        creatorEnabled: true,
        brandEnabled: false,
        postOverride: null,
      }),
    ).toBe(false);
  });

  it("refuses when both are off", () => {
    expect(
      resolvePublicReviewAllowed({
        creatorEnabled: false,
        brandEnabled: false,
        postOverride: null,
      }),
    ).toBe(false);
  });

  it("is an AND across every combination (kills an OR mutation)", () => {
    // Exhaustive truth table. An OR implementation passes 3 of these 4 and
    // fails the two single-party rows above; this asserts the whole table so
    // the shape of the operator itself is pinned.
    const table: Array<[boolean, boolean, boolean]> = [
      [true, true, true],
      [true, false, false],
      [false, true, false],
      [false, false, false],
    ];
    for (const [creatorEnabled, brandEnabled, expected] of table) {
      expect(
        resolvePublicReviewAllowed({
          creatorEnabled,
          brandEnabled,
          postOverride: null,
        }),
      ).toBe(expected);
    }
  });
});

describe("resolvePublicReviewAllowed — the per-post override may only NARROW", () => {
  it("override=false turns the link off even when both parties are on", () => {
    expect(
      resolvePublicReviewAllowed({
        creatorEnabled: true,
        brandEnabled: true,
        postOverride: false,
      }),
    ).toBe(false);
  });

  it("override=true does NOT resurrect a link the creator switched off", () => {
    // If a post-level flag could override a person's standing "no", the veto
    // would be decorative.
    expect(
      resolvePublicReviewAllowed({
        creatorEnabled: false,
        brandEnabled: true,
        postOverride: true,
      }),
    ).toBe(false);
  });

  it("override=true does NOT resurrect a link the brand switched off", () => {
    expect(
      resolvePublicReviewAllowed({
        creatorEnabled: true,
        brandEnabled: false,
        postOverride: true,
      }),
    ).toBe(false);
  });

  it("treats null/undefined override as inherit", () => {
    for (const postOverride of [null, undefined]) {
      expect(
        resolvePublicReviewAllowed({
          creatorEnabled: true,
          brandEnabled: true,
          postOverride,
        }),
      ).toBe(true);
    }
  });
});

describe("publicReviewLinkAllowed — structural preconditions", () => {
  const base = {
    videoId: "vid-1",
    campaign: { brandId: "brand-1" },
    autoFeedbackOverride: null,
    creatorAutoFeedbackEnabled: true,
    brandAutoFeedbackEnabled: true,
  };

  it("allows a fully eligible post", () => {
    expect(publicReviewLinkAllowed(base)).toBe(true);
  });

  it("refuses a post with no video — a link to nothing is not reviewable", () => {
    expect(publicReviewLinkAllowed({ ...base, videoId: null })).toBe(false);
  });

  it("refuses a creator-only post (no brand to review on behalf of)", () => {
    expect(
      publicReviewLinkAllowed({ ...base, campaign: { brandId: null } }),
    ).toBe(false);
    expect(publicReviewLinkAllowed({ ...base, campaign: null })).toBe(false);
  });

  it("fails closed when a party's toggle is unknown", () => {
    // An absent brand has nobody to consent on its behalf.
    expect(
      publicReviewLinkAllowed({ ...base, brandAutoFeedbackEnabled: false }),
    ).toBe(false);
  });
});
