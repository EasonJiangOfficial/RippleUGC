import { describe, expect, it, vi } from "vitest";
import { instagramSettingsSchema, instagramTargetFields, lockSwelloInstagramInTx, hasExplicitSwelloIntent } from "../instagram-settings";
import { lockSwelloTikTokDefaultsInTx, SwelloTikTokSettingsRefusal } from "../tiktok-settings";

// A fully owned Boosted Instagram account; one field varies per case.
function db(platform: "INSTAGRAM" | "TIKTOK", mapping: { trialReelEligible?: boolean | null; facebookLinked?: boolean | null } = {}) {
  const row = {
    id: "map", creatorMappingId: "cm", connectedAccountId: "acc", platform, remoteAccountId: 749,
    facebookLinked: mapping.facebookLinked ?? null, trialReelEligible: mapping.trialReelEligible ?? null,
    creatorMapping: { revokedAt: null, creatorUserId: "user", campaignId: "camp" },
    connectedAccount: { userId: "user", campaignId: "camp", disconnectedAt: null, platform, provider: "PARTNER", accessToken: "", providerAccountId: "749", platformUserId: "partner:swello:749" },
  };
  return {
    $queryRaw: vi.fn(),
    campaign: { findUnique: async () => ({ id: "camp", userId: "user", archivedAt: null, fulfilment: "BOOSTED" }) },
    swelloAccountMapping: { findUnique: async () => row },
  };
}
const base = { userId: "user", campaignId: "camp", premiumRail: true, accountIds: ["acc"] };

describe("C2: the save lock refuses a trial reel the account cannot post", () => {
  it("passes only for an Instagram account the locked mapping marks eligible", async () => {
    await expect(lockSwelloTikTokDefaultsInTx(db("INSTAGRAM", { trialReelEligible: true }) as never, { ...base, platform: "INSTAGRAM", requireTrialReelEligible: true })).resolves.toBeUndefined();
  });
  it.each([false, null])("refuses when eligibility is %s", async trialReelEligible => {
    await expect(lockSwelloTikTokDefaultsInTx(db("INSTAGRAM", { trialReelEligible }) as never, { ...base, platform: "INSTAGRAM", requireTrialReelEligible: true })).rejects.toBeInstanceOf(SwelloTikTokSettingsRefusal);
  });
  it("refuses on any non-Instagram platform even if a mapping says eligible", async () => {
    await expect(lockSwelloTikTokDefaultsInTx(db("TIKTOK", { trialReelEligible: true }) as never, { ...base, platform: "TIKTOK", requireTrialReelEligible: true })).rejects.toBeInstanceOf(SwelloTikTokSettingsRefusal);
  });
  it("asks nothing of eligibility when no trial reel was requested", async () => {
    await expect(lockSwelloTikTokDefaultsInTx(db("INSTAGRAM", { trialReelEligible: false }) as never, { ...base, platform: "INSTAGRAM" })).resolves.toBeUndefined();
  });
});

describe("C1: the Swello Instagram input", () => {
  it("parses trialReel only on the strict Swello shape, never mixed with native trial types", () => {
    expect(instagramSettingsSchema.safeParse({ mode: "SWELLO", facebookCrosspost: false, trialReel: true }).success).toBe(true);
    expect(instagramSettingsSchema.safeParse({ mode: "SWELLO", trialReel: true }).success).toBe(false);
    expect(instagramSettingsSchema.safeParse({ mode: "SWELLO", facebookCrosspost: false, trialReel: "yes" }).success).toBe(false);
    expect(instagramSettingsSchema.safeParse({ mode: "SWELLO", facebookCrosspost: false, trialReel: true, trialReelType: "manual" }).success).toBe(false);
  });
  it("writes swelloTrialReel true only for trialReel true, else null; intent stays explicit", () => {
    for (const [trialReel, stored] of [[true, true], [false, null], [undefined, null]] as const) {
      const fields = instagramTargetFields(instagramSettingsSchema.parse({ mode: "SWELLO", facebookCrosspost: true, ...(trialReel === undefined ? {} : { trialReel }) }));
      expect(fields).toEqual({ igFacebookCrosspost: true, swelloTrialReel: stored });
      expect(hasExplicitSwelloIntent(fields)).toBe(true);
    }
  });
  it("lockSwelloInstagramInTx asks the lock for eligibility exactly when trialReel is true", async () => {
    const eligible = db("INSTAGRAM", { trialReelEligible: false });
    await expect(lockSwelloInstagramInTx(eligible as never, { ...base, settings: { acc: { mode: "SWELLO", facebookCrosspost: false, trialReel: true } } })).rejects.toBeInstanceOf(SwelloTikTokSettingsRefusal);
    await expect(lockSwelloInstagramInTx(eligible as never, { ...base, settings: { acc: { mode: "SWELLO", facebookCrosspost: false, trialReel: false } } })).resolves.toBeUndefined();
    await expect(lockSwelloInstagramInTx(db("INSTAGRAM", { trialReelEligible: true }) as never, { ...base, settings: { acc: { mode: "SWELLO", facebookCrosspost: false, trialReel: true } } })).resolves.toBeUndefined();
  });
});
