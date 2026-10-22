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
  // SPEC CHANGE (owner 2026-10-21, verbatim): "turn off boosted posting across
  // the board for everyone, swello is disconinuiign services". A folder's saved
  // Swello choices are never stamped onto an imported target any more; every
  // seed is built from the folder's NATIVE settings. These replace the tests
  // that pinned the Swello TikTok/YouTube/Instagram seeds.
  it("never stamps any Swello intent column, whatever the folder saved", () => {
    const accounts = [
      { id: "tt", platform: "TIKTOK", username: "tt" },
      { id: "ig", platform: "INSTAGRAM", username: "ig" },
      { id: "yt", platform: "YOUTUBE", username: "yt" },
    ];
    const seeds = buildDriveTargetSeeds(
      { ...folder, premiumRail: true, swelloUseAccountDefaults: true, tiktokSoundUrl: "https://www.tiktok.com/music/x-1", igFacebookCrosspost: true, swelloTrialReel: true },
      accounts, "SCHEDULED", "Title", "test",
    );
    expect(seeds).toHaveLength(3);
    for (const seed of seeds) {
      for (const key of ["swelloUseAccountDefaults", "tiktokSoundUrl", "igFacebookCrosspost", "swelloTrialReel"]) {
        expect(seed).not.toHaveProperty(key);
      }
    }
    expect(seeds[0]).toMatchObject({ connectedAccountId: "tt", tiktokPrivacyLevel: "PUBLIC_TO_EVERYONE" });
    expect(seeds[2]).toMatchObject({ connectedAccountId: "yt", youtubePrivacy: "public", youtubeTitle: "Title" });
  });
  it("a TikTok account with only Swello account defaults and no native privacy is skipped, not seeded", () => {
    expect(buildDriveTargetSeeds({ ...folder, tiktokPrivacyLevel: null, swelloUseAccountDefaults: true }, [
      { id: "tt", platform: "TIKTOK", username: "tt" },
    ], "SCHEDULED", "Title", "[test]")).toEqual([]);
  });
  it("an Instagram cross-post choice keeps the native Trial Reel default", () => {
    expect(buildDriveTargetSeeds({ ...folder, igFacebookCrosspost: false, igTrialReelType: "manual" }, [
      { id: "ig", platform: "INSTAGRAM", username: "ig" },
    ], "SCHEDULED", "Title", "[test]")).toEqual([{ connectedAccountId: "ig", status: "SCHEDULED", igTrialReelType: "manual" }]);
  });
  it("refuses a legacy standalone Facebook choice on Boosted instead of silently dropping it", () => {
    const accounts = [{ id: "fb", platform: "FACEBOOK", username: "legacy" }];
    expect(() => buildDriveTargetSeeds({ ...folder, premiumRail: true }, accounts, "SCHEDULED", "Title", "test")).toThrow(/Instagram cross-post setting/);
    expect(buildDriveTargetSeeds({ ...folder, premiumRail: false }, accounts, "SCHEDULED", "Title", "test")).toEqual([{ connectedAccountId: "fb", status: "SCHEDULED" }]);
  });
  it("seeds Snapchat with no settings on a Boosted folder and refuses it on a normal one", () => {
    const snap = [{ id: "sc", platform: "SNAPCHAT", username: "kenthustles" }];
    expect(buildDriveTargetSeeds({ ...folder, premiumRail: true }, snap, "SCHEDULED", "Title", "test")).toEqual([{ connectedAccountId: "sc", status: "SCHEDULED" }]);
    expect(() => buildDriveTargetSeeds({ ...folder, premiumRail: false }, snap, "SCHEDULED", "Title", "test")).toThrow(/Boosted posting has ended, and Snapchat only posted through it/);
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



  it("the normal rail still stamps the native YouTube title, privacy and category", () => {
    expect(buildDriveTargetSeeds({ ...folder, youtubeCategoryId: null, premiumRail: false }, [{ id: "yt", platform: "YOUTUBE", username: "yt" }], "SCHEDULED", "Title Here", "[test]")).toEqual([
      { connectedAccountId: "yt", status: "SCHEDULED", youtubeTitle: "Title Here", youtubePrivacy: "public", youtubeCategoryId: "24", youtubeMadeForKids: false },
    ]);
    expect(buildDriveTargetSeeds({ ...folder, youtubePrivacy: "unlisted", premiumRail: false }, [{ id: "yt", platform: "YOUTUBE", username: "yt" }], "SCHEDULED", "T", "[test]")[0]).toMatchObject({ youtubePrivacy: "unlisted" });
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
