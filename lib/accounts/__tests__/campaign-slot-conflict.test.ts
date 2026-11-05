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
import { campaignPlatformHolderWhere, campaignPlatformTakenMessage } from "@/lib/accounts/campaign-slot-conflict";
import { sameRailWhere } from "@/lib/connected-account/rails";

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

// The ONE holder predicate (the student's attach and Page switch, a coach's
// assign). A slot is per platform per deal PER RAIL: the rail filter must be
// in the where, or a partner handle blocks the creator's own login account.
describe("campaignPlatformHolderWhere", () => {
  it("a live account on this deal and platform, not this one, on the SAME rail", () => {
    expect(
      campaignPlatformHolderWhere({ campaignId: "d1", platform: "FACEBOOK", accountId: "a1", rail: sameRailWhere(true) }),
    ).toEqual({
      campaignId: "d1",
      platform: "FACEBOOK",
      disconnectedAt: null,
      id: { not: "a1" },
      accessToken: { not: "" },
    });
    expect(
      campaignPlatformHolderWhere({ campaignId: "d1", platform: "FACEBOOK", accountId: "a1", rail: sameRailWhere(false) }),
    ).toMatchObject({ accessToken: "" });
  });
});
