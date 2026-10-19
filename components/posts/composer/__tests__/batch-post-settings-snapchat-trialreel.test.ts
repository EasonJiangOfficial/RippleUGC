import { describe, expect, it } from "vitest";
import { batchPlatformGaps, batchPostCost, resolveBatchPostSettings, seedBatchPostSettings, serializeBatchPostSettings, type BatchPostSettings } from "../batch-post-settings";

const ig = { id: "ig", platform: "INSTAGRAM", provider: "PARTNER", username: "kentinvests", swelloInstagramAvailable: true, swelloFacebookCrosspostAvailable: true, swelloTrialReelAvailable: true, boostedFacebookCrosspost: true };
const snap = { id: "sc", platform: "SNAPCHAT", provider: "PARTNER", username: "kenthustles" };
const base: BatchPostSettings = { rail: "BOOSTED", selectedAccountIds: ["ig", "sc"], tiktokByAccount: {}, youtubeByAccount: {}, instagramByAccount: {}, facebookByAccount: { ig: null } };
const resolve = (row: BatchPostSettings, accounts: readonly (typeof ig | typeof snap)[] = [ig, snap]) => resolveBatchPostSettings({ ref: "r", settingsByRef: { r: row }, campaignAccounts: accounts });

describe("Boosted Snapchat in the composer settings", () => {
  it("is never preselected, but stays a Boosted account", () => {
    expect(seedBatchPostSettings("BOOSTED", [ig, snap]).selectedAccountIds).toEqual(["ig"]);
  });
  it("has no settings gap and no settings on the wire", () => {
    const row = resolve(base);
    expect(batchPlatformGaps(row)).toEqual([]);
    const body = serializeBatchPostSettings(row);
    expect(body.accountIds).toEqual(["ig", "sc"]);
    expect(JSON.stringify(body)).not.toContain('"sc":');
  });
  it("costs 0.5 like every platform: IG + Facebook + Snapchat is 1.5 (owner 2026-10-19)", () => {
    expect(batchPostCost(resolve(base))).toEqual({ destinations: 3, credits: 1.5 });
    expect(batchPostCost(resolve({ ...base, selectedAccountIds: ["sc"] }, [snap]))).toEqual({ destinations: 1, credits: 0.5 });
  });
});

describe("Boosted Instagram trial reel in the composer settings", () => {
  it("sends trialReel with the Facebook value the creator sees (the deal default, frozen)", () => {
    const body = serializeBatchPostSettings(resolve({ ...base, trialReelByAccount: { ig: true } }));
    expect(body.instagramSettings).toEqual({ ig: { mode: "SWELLO", facebookCrosspost: true, trialReel: true } });
    const off = serializeBatchPostSettings(resolve({ ...base, facebookByAccount: { ig: false }, trialReelByAccount: { ig: true } }));
    expect(off.instagramSettings).toEqual({ ig: { mode: "SWELLO", facebookCrosspost: false, trialReel: true } });
  });
  it("leaves the wire untouched while the trial reel is off", () => {
    expect(serializeBatchPostSettings(resolve(base)).instagramSettings).toBeUndefined();
    expect(serializeBatchPostSettings(resolve({ ...base, trialReelByAccount: { ig: false } })).instagramSettings).toBeUndefined();
  });
  it("blocks a trial reel on an account Swello has not made eligible", () => {
    const ineligible = { ...ig, swelloTrialReelAvailable: false };
    expect(batchPlatformGaps(resolve({ ...base, trialReelByAccount: { ig: true } }, [ineligible, snap]))).toEqual([{ username: "kentinvests", reason: "swello-trial-reel" }]);
    expect(batchPlatformGaps(resolve({ ...base, trialReelByAccount: { ig: true } }))).toEqual([]);
  });
});
