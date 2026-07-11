/**
 * lib/messaging/__tests__/shared-feedback-title.test.ts — task #30, R6.
 *
 * The Slack + Discord shared-feedback poster (lib/messaging/slack.ts,
 * lib/messaging/discord.ts) titles a reasoned reject "Brand feedback on a recent
 * submission" for a brand-sponsored campaign, but an Ultra creator's own /
 * community post is reviewed by the Ripple team (the VA), never a brand. Both
 * providers now derive the title from `sharedFeedbackTitle(isBrandSponsored)`.
 */
import { describe, it, expect } from "vitest";
import { sharedFeedbackTitle } from "@/lib/messaging/discord";

describe("sharedFeedbackTitle", () => {
  it("is brand copy for a brand-sponsored campaign", () => {
    expect(sharedFeedbackTitle(true)).toBe("Brand feedback on a recent submission");
  });

  it("is Ripple-team copy for a non-brand-sponsored (own / community) campaign", () => {
    expect(sharedFeedbackTitle(false)).toBe(
      "Ripple team feedback on a recent submission",
    );
    expect(sharedFeedbackTitle(false)).not.toContain("Brand");
  });
});
