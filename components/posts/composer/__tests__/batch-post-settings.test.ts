import { describe, expect, it } from "vitest";
import { batchPostCost, batchPostLeadTime, batchPlatformGaps, seedBatchPostSettings, resolveBatchPostSettings, serializeBatchPostSettings, type BatchPostSettingsByRef } from "../batch-post-settings";

const accounts = [
  { id: "normal-ig", platform: "INSTAGRAM", provider: "META" },
  { id: "boosted-ig", platform: "INSTAGRAM", provider: "PARTNER" },
  { id: "boosted-tt", platform: "TIKTOK", provider: "PARTNER" },
  { id: "other-deal", platform: "YOUTUBE", provider: "PARTNER" },
] as const;
const tt = { privacyLevel: "SELF_ONLY" as const, allowComment: false, allowDuet: false, allowStitch: false, disclosureEnabled: false, isBrandOrganic: false, isBrandedContent: false };
const settings: BatchPostSettingsByRef = {
  first: { rail: "BOOSTED", selectedAccountIds: ["boosted-ig", "boosted-tt", "other-deal"], tiktokByAccount: { "boosted-tt": tt }, youtubeByAccount: {}, instagramByAccount: {}, facebookByAccount: { "boosted-ig": false } },
  second: { rail: "NORMAL", selectedAccountIds: ["normal-ig", "boosted-ig"], tiktokByAccount: {}, youtubeByAccount: {}, instagramByAccount: { "normal-ig": { trialReel: true, trialReelType: "manual" } }, facebookByAccount: {} },
};

describe("batch post settings", () => {
  it("serializes boosted consent rather than native settings and validates the same row", () => {
    const account = { id: "boosted-tt", platform: "TIKTOK", provider: "PARTNER", username: "creator", swelloTikTokDefaultsAvailable: true };
    const row = resolveBatchPostSettings({ ref: "first", settingsByRef: settings, campaignAccounts: [account] });
    expect(batchPlatformGaps(row)).toHaveLength(1);
    const consented = { ...row, swelloDefaultsByAccount: { "boosted-tt": true }, swelloSoundByAccount: {} };
    expect(batchPlatformGaps(consented)).toEqual([]);
    expect(serializeBatchPostSettings(consented).tiktokSettings).toEqual({ "boosted-tt": { mode: "SWELLO_ACCOUNT_DEFAULTS", soundUrl: null } });
    expect(serializeBatchPostSettings(row).tiktokSettings).toBeUndefined();
  });

  it("resets only a changed deal's row to eligible normal accounts", () => {
    const changed: BatchPostSettingsByRef = { ...settings, first: seedBatchPostSettings("NORMAL", accounts.slice(0, 3)) };
    expect(changed.first.selectedAccountIds).toEqual(["normal-ig"]);
    expect(changed.first.rail).toBe("NORMAL");
    expect(changed.first.tiktokByAccount).toEqual({});
    expect(changed.second).toBe(settings.second);
  });
  it("keeps different choices for two videos using the same campaign accounts and mixed rails", () => {
    const first = resolveBatchPostSettings({ ref: "first", settingsByRef: settings, campaignAccounts: accounts.slice(0, 3) });
    const second = resolveBatchPostSettings({ ref: "second", settingsByRef: settings, campaignAccounts: accounts.slice(0, 3) });
    expect(first.selectedAccountIds).toEqual(["boosted-ig", "boosted-tt"]);
    expect(second.selectedAccountIds).toEqual(["normal-ig"]);
    expect([first.rail, second.rail]).toEqual(["BOOSTED", "NORMAL"]);
  });

  it("filters selections and maps to the video's campaign and rail while retaining explicit Facebook false", () => {
    const resolved = resolveBatchPostSettings({ ref: "first", settingsByRef: settings, campaignAccounts: accounts.slice(0, 2) });
    expect(serializeBatchPostSettings(resolved)).toEqual({ premiumRail: true, accountIds: ["boosted-ig"], instagramSettings: { "boosted-ig": { mode: "SWELLO", facebookCrosspost: false } } });
  });

  it("does not inherit another video's account or platform choice", () => {
    const absent = resolveBatchPostSettings({ ref: "missing", settingsByRef: settings, campaignAccounts: accounts });
    expect(absent.selectedAccountIds).toEqual([]);
    expect(serializeBatchPostSettings(absent)).toEqual({ premiumRail: false, accountIds: [] });
  });

  it("prices each boosted destination at 0.5 credits including Facebook", () => {
    const firstWithFacebook = { ...settings, first: { ...settings.first, facebookByAccount: { "boosted-ig": true } } };
    expect(batchPostCost(resolveBatchPostSettings({ ref: "first", settingsByRef: firstWithFacebook, campaignAccounts: accounts.slice(0, 3) }))).toEqual({ destinations: 3, credits: 1.5 });
    expect(batchPostCost(resolveBatchPostSettings({ ref: "second", settingsByRef: settings, campaignAccounts: accounts }))).toEqual({ destinations: 1, credits: 0 });
    expect(batchPostCost(resolveBatchPostSettings({ ref: "missing", settingsByRef: settings, campaignAccounts: accounts }))).toEqual({ destinations: 0, credits: 0 });
  });

  it("uses the shared normal and boosted lead-time policy", () => {
    expect(batchPostLeadTime(resolveBatchPostSettings({ ref: "first", settingsByRef: settings, campaignAccounts: accounts })).label).toBe("3 hours");
    expect(batchPostLeadTime(resolveBatchPostSettings({ ref: "second", settingsByRef: settings, campaignAccounts: accounts })).label).toBe("30 seconds");
  });

  it("uses the approval hold for Normal posts without changing planning or Boosted lead time", () => {
    const normal = resolveBatchPostSettings({ ref: "second", settingsByRef: settings, campaignAccounts: accounts });
    expect(batchPostLeadTime(normal, { creatorRequireApproval: true }).label).toBe("5 minutes");
    expect(batchPostLeadTime(normal, { creatorRequireApproval: true, planning: true }).label).toBe("30 seconds");
    expect(batchPostLeadTime(resolveBatchPostSettings({ ref: "first", settingsByRef: settings, campaignAccounts: accounts }), { creatorRequireApproval: true }).label).toBe("3 hours");
  });

  it("uses the shared brand approval policy per row", () => {
    const normal = resolveBatchPostSettings({ ref: "second", settingsByRef: settings, campaignAccounts: accounts });
    const brand = { brandId: "brand-1", brand: { orgType: "BRAND" }, requireApproval: true, approvalMode: "ON_SITE" };
    expect(batchPostLeadTime(normal, { campaign: brand, creatorRequireApproval: false }).label).toBe("5 minutes");
    expect(batchPostLeadTime(normal, { campaign: { ...brand, requireApproval: false }, creatorRequireApproval: true }).label).toBe("30 seconds");
    expect(batchPostLeadTime(normal, { campaign: { ...brand, approvalMode: "NONE" }, creatorRequireApproval: true }).label).toBe("30 seconds");
  });

  it("preserves unknown boosted Instagram Facebook consent while seeding explicit choices", () => {
    const instagram = (boostedFacebookCrosspost?: boolean | null) => ({
      id: `ig-${String(boostedFacebookCrosspost)}`,
      platform: "INSTAGRAM",
      provider: "PARTNER",
      boostedFacebookCrosspost,
    });
    const seeded = seedBatchPostSettings("BOOSTED", [instagram(undefined), instagram(null), instagram(false), instagram(true)]);
    expect(seeded.facebookByAccount).toEqual({
      "ig-undefined": null,
      "ig-null": null,
      "ig-false": false,
      "ig-true": true,
    });
  });
});
