/**
 * lib/drive/target-seeds.ts — shared PostTarget seed builder for Drive import.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { buildDriveTargetSeeds } from "@/lib/drive/target-seeds";

const folder = {
  youtubePrivacy: "public" as string | null,
  youtubeCategoryId: "24" as string | null,
  youtubeMadeForKids: false as boolean | null,
  tiktokPrivacyLevel: "PUBLIC_TO_EVERYONE" as string | null,
  tiktokAllowComment: true,
  tiktokAllowDuet: false,
  tiktokAllowStitch: false,
  tiktokIsBrandOrganic: false,
  tiktokIsBrandedContent: false,
  igTrialReelType: null as string | null,
};

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("buildDriveTargetSeeds", () => {
  it("refuses a legacy standalone Facebook choice on Boosted instead of silently dropping it", () => {
    const accounts = [{ id: "fb", platform: "FACEBOOK", username: "legacy" }];
    expect(() => buildDriveTargetSeeds({ ...folder, premiumRail: true }, accounts, "SCHEDULED", "Title", "test")).toThrow(/Instagram cross-post setting/);
    expect(buildDriveTargetSeeds({ ...folder, premiumRail: false }, accounts, "SCHEDULED", "Title", "test")).toEqual([{ connectedAccountId: "fb", status: "SCHEDULED" }]);
  });
  it("stamps sound only onto explicit Swello TikTok targets including held imports", () => {
    const sound = "https://www.tiktok.com/music/example-12345";
    const accounts = [{ id: "tt", platform: "TIKTOK", username: "tt" }, { id: "ig", platform: "INSTAGRAM", username: "ig" }];
    const seeds = buildDriveTargetSeeds({ ...folder, swelloUseAccountDefaults: true, tiktokSoundUrl: sound }, accounts, "PENDING_APPROVAL", "Title", "test");
    expect(seeds[0]).toMatchObject({ tiktokSoundUrl: sound, swelloUseAccountDefaults: true, status: "PENDING_APPROVAL" });
    expect(seeds[1]).not.toHaveProperty("tiktokSoundUrl");
    expect(buildDriveTargetSeeds({ ...folder, tiktokSoundUrl: sound }, accounts, "SCHEDULED", "Title", "test")[0]).not.toHaveProperty("tiktokSoundUrl");
    expect(buildDriveTargetSeeds({ ...folder, swelloUseAccountDefaults: true, tiktokSoundUrl: null }, accounts, "SCHEDULED", "Title", "test")[0]).not.toHaveProperty("tiktokSoundUrl");
  });
  it.each([false, true])("retains explicit Instagram crosspost %s without native Trial Reel defaults", igFacebookCrosspost => {
    expect(buildDriveTargetSeeds({ ...folder, igFacebookCrosspost, igTrialReelType: "manual" }, [
      { id: "ig", platform: "INSTAGRAM", username: "ig" },
    ], "PENDING_APPROVAL", "Title", "[test]")).toEqual([
      { connectedAccountId: "ig", status: "PENDING_APPROVAL", igFacebookCrosspost },
    ]);
  });
  it("does not stamp Trial Reels onto boosted Drive posts", () => {
    expect(buildDriveTargetSeeds({ ...folder, premiumRail: true, igTrialReelType: "manual" }, [
      { id: "ig", platform: "INSTAGRAM", username: "ig" },
    ], "SCHEDULED", "Title", "test")[0]).not.toHaveProperty("igTrialReelType");
  });
  it("persists explicit Swello consent without substituting native settings", () => {
    expect(buildDriveTargetSeeds({ ...folder, swelloUseAccountDefaults: true }, [
      { id: "tt", platform: "TIKTOK", username: "tt" },
    ], "PENDING_APPROVAL", "Title", "[test]")).toEqual([
      { connectedAccountId: "tt", status: "PENDING_APPROVAL", swelloUseAccountDefaults: true },
    ]);
  });

  it.each([null, false, undefined])("never infers consent from native defaults (%s)", consent => {
    expect(buildDriveTargetSeeds({ ...folder, swelloUseAccountDefaults: consent }, [
      { id: "tt", platform: "TIKTOK", username: "tt" },
    ], "SCHEDULED", "Title", "[test]")[0]).not.toHaveProperty("swelloUseAccountDefaults", true);
  });
  it("stamps per-platform defaults onto each account", () => {
    const seeds = buildDriveTargetSeeds(
      folder,
      [
        { id: "yt", platform: "YOUTUBE", username: "yt" },
        { id: "tt", platform: "TIKTOK", username: "tt" },
        { id: "ig", platform: "INSTAGRAM", username: "ig" },
      ],
      "SCHEDULED",
      "Title Here",
      "[test]",
    );
    expect(seeds).toHaveLength(3);
    expect(seeds[0]).toMatchObject({
      connectedAccountId: "yt",
      youtubeTitle: "Title Here",
      youtubePrivacy: "public",
      youtubeMadeForKids: false,
    });
    expect(seeds[1]).toMatchObject({
      connectedAccountId: "tt",
      tiktokPrivacyLevel: "PUBLIC_TO_EVERYONE",
    });
    expect(seeds[2]).toEqual({
      connectedAccountId: "ig",
      status: "SCHEDULED",
    });
  });

  it("skips YouTube/TikTok accounts when required folder defaults are missing", () => {
    const seeds = buildDriveTargetSeeds(
      { ...folder, youtubePrivacy: null, tiktokPrivacyLevel: null },
      [
        { id: "yt", platform: "YOUTUBE", username: "yt" },
        { id: "tt", platform: "TIKTOK", username: "tt" },
        { id: "ig", platform: "INSTAGRAM", username: "ig" },
      ],
      "PENDING_APPROVAL",
      "T",
      "[test]",
    );
    expect(seeds).toEqual([
      { connectedAccountId: "ig", status: "PENDING_APPROVAL" },
    ]);
  });
});
