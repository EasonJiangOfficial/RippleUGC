import { describe, expect, it } from "vitest";
import { facebookChoice, previewsFacebookCrosspost, batchPostCost, batchPostLeadTime, batchPlatformGaps, seedBatchPostSettings, resolveBatchPostSettings, serializeBatchPostSettings, type BatchPostSettingsByRef } from "../batch-post-settings";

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

  // Spec change 2026-10-21 (owner: "disable the credits system except for
  // editing"): posting costs 0 credits on every row, an old boosted one
  // included. Was "prices each boosted destination at 0.5 credits".
  it("quotes 0 credits for posting on every row, boosted or not", () => {
    const firstWithFacebook = { ...settings, first: { ...settings.first, facebookByAccount: { "boosted-ig": true } } };
    const boosted = resolveBatchPostSettings({ ref: "first", settingsByRef: firstWithFacebook, campaignAccounts: accounts.slice(0, 3) });
    expect(batchPostCost(boosted)).toEqual({ destinations: boosted.accounts.length, credits: 0 });
    expect(batchPostCost(resolveBatchPostSettings({ ref: "second", settingsByRef: settings, campaignAccounts: accounts }))).toEqual({ destinations: 1, credits: 0 });
    expect(batchPostCost(resolveBatchPostSettings({ ref: "missing", settingsByRef: settings, campaignAccounts: accounts }))).toEqual({ destinations: 0, credits: 0 });
  });

  it("uses the shared normal and boosted lead-time policy", () => {
    expect(batchPostLeadTime(resolveBatchPostSettings({ ref: "first", settingsByRef: settings, campaignAccounts: accounts })).label).toBe("3 hours");
    expect(batchPostLeadTime(resolveBatchPostSettings({ ref: "second", settingsByRef: settings, campaignAccounts: accounts })).label).toBe("30 seconds");
  });

  it("uses the approval hold for Normal posts without changing planning lead time", () => {
    const normal = resolveBatchPostSettings({ ref: "second", settingsByRef: settings, campaignAccounts: accounts });
    expect(batchPostLeadTime(normal, { creatorRequireApproval: true }).label).toBe("5 minutes");
    expect(batchPostLeadTime(normal, { creatorRequireApproval: true, planning: true }).label).toBe("30 seconds");
  });

  // Ruling 2026-10-17: approval closes 3h before a Boosted post goes out, so a
  // HELD Boosted row needs 4 hours; the server's POST door refuses the same.
  it("a held Boosted row needs 4 hours; unheld or planned Boosted keeps 3", () => {
    const boosted = resolveBatchPostSettings({ ref: "first", settingsByRef: settings, campaignAccounts: accounts });
    expect(batchPostLeadTime(boosted, { creatorRequireApproval: true }).label).toBe("4 hours");
    expect(batchPostLeadTime(boosted, { creatorRequireApproval: false }).label).toBe("3 hours");
    expect(batchPostLeadTime(boosted, { creatorRequireApproval: true, planning: true }).label).toBe("3 hours");
  });

  it("uses the shared brand approval policy per row", () => {
    const normal = resolveBatchPostSettings({ ref: "second", settingsByRef: settings, campaignAccounts: accounts });
    const brand = { brandId: "brand-1", brand: { orgType: "BRAND" }, requireApproval: true, approvalMode: "ON_SITE" };
    expect(batchPostLeadTime(normal, { campaign: brand, creatorRequireApproval: false }).label).toBe("5 minutes");
    expect(batchPostLeadTime(normal, { campaign: { ...brand, requireApproval: false }, creatorRequireApproval: true }).label).toBe("30 seconds");
    expect(batchPostLeadTime(normal, { campaign: { ...brand, approvalMode: "NONE" }, creatorRequireApproval: true }).label).toBe("30 seconds");
  });

  it("seeds every Instagram account null so it follows the UGC deal, whatever the deal says", () => {
    const instagram = (boostedFacebookCrosspost?: boolean | null) => ({
      id: `ig-${String(boostedFacebookCrosspost)}`,
      platform: "INSTAGRAM",
      provider: "PARTNER",
      boostedFacebookCrosspost,
      swelloInstagramAvailable: true,
      swelloFacebookCrosspostAvailable: true,
    });
    const seeded = seedBatchPostSettings("BOOSTED", [instagram(undefined), instagram(null), instagram(false), instagram(true)]);
    expect(seeded.facebookByAccount).toEqual({
      "ig-undefined": null,
      "ig-null": null,
      "ig-false": null,
      "ig-true": null,
    });
    // Posting is free since 2026-10-21, so nothing is priced.
    const resolved = resolveBatchPostSettings({ ref: "row", settingsByRef: { row: seeded }, campaignAccounts: [instagram(true), instagram(false)] });
    expect(batchPostCost(resolved).credits).toBe(0);
    expect(serializeBatchPostSettings(resolved)).not.toHaveProperty("instagramSettings");
    expect(batchPlatformGaps(resolved)).toEqual([]);
  });

  it("seeds every eligible Boosted platform after a Normal to Boosted rail switch", () => {
    const seeded = seedBatchPostSettings("BOOSTED", [
      { id: "tt", platform: "TIKTOK", provider: "PARTNER", swelloTikTokDefaultsAvailable: true },
      { id: "yt", platform: "YOUTUBE", provider: "PARTNER", swelloYouTubeDefaultsAvailable: true },
      { id: "ig", platform: "INSTAGRAM", provider: "PARTNER", swelloInstagramAvailable: true, boostedFacebookCrosspost: null },
    ]);
    expect(seeded.swelloDefaultsByAccount).toEqual({ tt: true, yt: true });
    expect(seeded.facebookByAccount).toEqual({ ig: null });
  });
  it("always stores a per-post OFF as false; an ON follows the deal only when the deal is ON", () => {
    const on = { boostedFacebookCrosspost: true, swelloFacebookCrosspostAvailable: true };
    const off = { boostedFacebookCrosspost: false, swelloFacebookCrosspostAvailable: true };
    const unlinked = { boostedFacebookCrosspost: true, swelloFacebookCrosspostAvailable: false };
    expect(facebookChoice(true, on)).toBeNull();
    expect(facebookChoice(false, on)).toBe(false);
    // An OFF must stick: storing null here lets a later deal-ON or relink re-enable and bill it.
    expect(facebookChoice(false, off)).toBe(false);
    expect(facebookChoice(true, off)).toBe(true);
    expect(facebookChoice(false, unlinked)).toBe(false);
    expect(facebookChoice(true, unlinked)).toBeNull();
  });
  it("previews the extra Facebook platform only for an explicit choice or a deal ON with the Page linked", () => {
    expect(previewsFacebookCrosspost(undefined, { boostedFacebookCrosspost: true, swelloFacebookCrosspostAvailable: false })).toBe(false);
    expect(previewsFacebookCrosspost(null, { boostedFacebookCrosspost: true })).toBe(false);
    expect(previewsFacebookCrosspost(undefined, { boostedFacebookCrosspost: true, swelloFacebookCrosspostAvailable: true })).toBe(true);
    expect(previewsFacebookCrosspost(undefined, { boostedFacebookCrosspost: false, swelloFacebookCrosspostAvailable: true })).toBe(false);
    expect(previewsFacebookCrosspost(true, { boostedFacebookCrosspost: false, swelloFacebookCrosspostAvailable: false })).toBe(true);
    expect(previewsFacebookCrosspost(false, { boostedFacebookCrosspost: true, swelloFacebookCrosspostAvailable: true })).toBe(false);
  });
  it("seeds no Facebook choice for a Boosted Instagram account Swello cannot post to, even with the deal ON", () => {
    const seeded = seedBatchPostSettings("BOOSTED", [{ id: "ig", platform: "INSTAGRAM", provider: "PARTNER", swelloInstagramAvailable: false, swelloFacebookCrosspostAvailable: true, boostedFacebookCrosspost: true }]);
    expect(seeded.facebookByAccount).toEqual({ ig: null });
    const resolved = resolveBatchPostSettings({ ref: "row", settingsByRef: { row: seeded }, campaignAccounts: [{ id: "ig", platform: "INSTAGRAM", provider: "PARTNER", swelloInstagramAvailable: false, swelloFacebookCrosspostAvailable: true, boostedFacebookCrosspost: true }] });
    expect(serializeBatchPostSettings(resolved)).not.toHaveProperty("instagramSettings");
    expect(batchPostCost(resolved).destinations).toBe(1);
  });
  it("does not carry a saved Facebook-on preference through lost eligibility", () => {
    const seeded = seedBatchPostSettings("BOOSTED", [{ id: "ig", platform: "INSTAGRAM", provider: "PARTNER", swelloInstagramAvailable: true, swelloFacebookCrosspostAvailable: false, boostedFacebookCrosspost: true }]);
    expect(seeded.facebookByAccount).toEqual({ ig: null });
    const resolved = resolveBatchPostSettings({ ref: "row", settingsByRef: { row: seeded }, campaignAccounts: [{ id: "ig", platform: "INSTAGRAM", provider: "PARTNER", swelloInstagramAvailable: true, swelloFacebookCrosspostAvailable: false }] });
    expect(batchPlatformGaps(resolved)).toEqual([]);
    expect(batchPostCost(resolved)).toEqual({ destinations: 1, credits: 0 });
  });
  it("flags an explicit Facebook ON without a linked Page, never a null", () => {
    const account = { id: "ig", platform: "INSTAGRAM", provider: "PARTNER", username: "ig", swelloInstagramAvailable: true, swelloFacebookCrosspostAvailable: false };
    const row = (facebook: boolean | null) => ({ ...seedBatchPostSettings("BOOSTED", [account]), facebookByAccount: { ig: facebook }, accounts: [account] });
    expect(batchPlatformGaps(row(null))).toEqual([]);
    expect(batchPlatformGaps(row(true))).toEqual([{ username: "ig", reason: "swello-facebook" }]);
  });
  it("gates a boosted YouTube title only when it is over 100 characters, and omits a blank one", () => {
    const account = { id: "yt", platform: "YOUTUBE", provider: "PARTNER", username: "yt", swelloYouTubeDefaultsAvailable: true };
    const row = (title: string) => ({ ...seedBatchPostSettings("BOOSTED", [account]), youtubeByAccount: { yt: { title, madeForKids: false } as never }, swelloDefaultsByAccount: { yt: true }, accounts: [account] });
    expect(batchPlatformGaps(row(""))).toEqual([]);
    expect(batchPlatformGaps(row("x".repeat(100)))).toEqual([]);
    expect(batchPlatformGaps(row("x".repeat(101)))).toEqual([{ username: "yt", reason: "youtube-title" }]);
    expect(serializeBatchPostSettings(row("   ")).youtubeSettings).toEqual({ yt: { mode: "SWELLO_ACCOUNT_DEFAULTS", madeForKids: false } });
    expect(serializeBatchPostSettings(row(" Hello ")).youtubeSettings).toEqual({ yt: { mode: "SWELLO_ACCOUNT_DEFAULTS", title: "Hello", madeForKids: false } });
  });
});
