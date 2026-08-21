/**
 * The 409 a creator hits when a campaign's platform slot is already taken.
 *
 * Two things were wrong with the sentence it replaces — "This campaign already
 * has a instagram account (@old). Remove it first." — and only one of them was
 * cosmetic:
 *   1. "a instagram" (article + a raw lowercased DB enum on a customer's
 *      screen);
 *   2. "Remove it first" named an action the UI did not offer. The accounts
 *      card rendered Reconnect INSTEAD OF Disconnect for any flagged row, and
 *      under the Post for Me cutover every stored row is flagged — so the
 *      creator was told to do something with no control to do it with.
 * The button is now always rendered, and this copy names it.
 */
import { describe, it, expect } from "vitest";
import { campaignPlatformTakenMessage } from "@/lib/accounts/campaign-slot-conflict";

describe("campaignPlatformTakenMessage", () => {
  it("uses the human platform label, never the raw enum or a broken article", () => {
    const msg = campaignPlatformTakenMessage("INSTAGRAM", "old");
    expect(msg).toContain("Instagram");
    expect(msg).not.toContain("a instagram");
    expect(msg).not.toContain("INSTAGRAM");
  });

  it("names the handle that is in the way, with the @", () => {
    expect(campaignPlatformTakenMessage("TIKTOK", "old")).toContain("@old");
    expect(campaignPlatformTakenMessage("TIKTOK", "old")).toContain("TikTok");
  });

  it("points at Disconnect — the control that actually exists", () => {
    const msg = campaignPlatformTakenMessage("YOUTUBE", "old");
    expect(msg).toContain("Disconnect");
    expect(msg).not.toContain("Remove it first");
  });
});

describe("the handle in the message", () => {
  it("does not print '@@name' for a YouTube row, which stores its own @", () => {
    // YouTube's handle format INCLUDES the "@", so those ConnectedAccount rows
    // are stored as "@name". A bare `@${username}` renders "@@name".
    const msg = campaignPlatformTakenMessage("YOUTUBE", "@rippleugc");
    expect(msg).toContain("@rippleugc");
    expect(msg).not.toContain("@@");
  });

  it("tolerates surrounding whitespace on a stored handle", () => {
    expect(campaignPlatformTakenMessage("TIKTOK", "  spacey  ")).toContain(
      "(@spacey)",
    );
  });
});

describe("the platform in the message", () => {
  it("labels a lowercase platform value too — the label map is case-blind", () => {
    // Both call sites pass the Prisma enum today, but the parameter is a bare
    // `string`; a lowercased producer must not fall through to raw output.
    expect(campaignPlatformTakenMessage("tiktok", "old")).toContain("TikTok");
  });

  it("falls back to the raw value for an unmapped platform rather than blanking", () => {
    // A NEW platform should read oddly, not vanish mid-sentence.
    const msg = campaignPlatformTakenMessage("THREADS", "old");
    expect(msg).toContain("THREADS");
    expect(msg).toContain("Disconnect");
  });
});
