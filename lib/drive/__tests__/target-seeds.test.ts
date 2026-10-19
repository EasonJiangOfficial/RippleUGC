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
  it("stamps a Boosted trial reel onto Instagram seeds of a Boosted folder only", () => {
    const ig = [{ id: "ig", platform: "INSTAGRAM", username: "ig" }];
    expect(buildDriveTargetSeeds({ ...folder, premiumRail: true, igFacebookCrosspost: true, swelloTrialReel: true }, ig, "SCHEDULED", "Title", "test")).toEqual([
      { connectedAccountId: "ig", status: "SCHEDULED", igFacebookCrosspost: true, swelloTrialReel: true },
    ]);
    expect(buildDriveTargetSeeds({ ...folder, premiumRail: false, igFacebookCrosspost: false, swelloTrialReel: true }, ig, "SCHEDULED", "Title", "test")[0]).not.toHaveProperty("swelloTrialReel");
    expect(buildDriveTargetSeeds({ ...folder, premiumRail: true, igFacebookCrosspost: false, swelloTrialReel: null }, ig, "SCHEDULED", "Title", "test")[0]).not.toHaveProperty("swelloTrialReel");
  });
  it("seeds Snapchat with no settings on a Boosted folder and refuses it on a normal one", () => {
    const snap = [{ id: "sc", platform: "SNAPCHAT", username: "kenthustles" }];
    expect(buildDriveTargetSeeds({ ...folder, premiumRail: true }, snap, "SCHEDULED", "Title", "test")).toEqual([{ connectedAccountId: "sc", status: "SCHEDULED" }]);
    expect(() => buildDriveTargetSeeds({ ...folder, premiumRail: false }, snap, "SCHEDULED", "Title", "test")).toThrow(/Snapchat posts only through Boosted posting/);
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

  it("boosted, public and not for kids → a Swello YouTube seed with no title, category or privacy (it follows the caption)", () => {
    const seeds = buildDriveTargetSeeds({ ...folder, premiumRail: true }, [{ id: "yt", platform: "YOUTUBE", username: "yt" }], "SCHEDULED", "Title Here", "[test]");
    expect(seeds).toEqual([{ connectedAccountId: "yt", status: "SCHEDULED", swelloUseAccountDefaults: true, youtubeMadeForKids: false }]);
    expect(console.warn).not.toHaveBeenCalled();
  });

  it.each([
    { youtubePrivacy: "unlisted", youtubeMadeForKids: false },
    { youtubePrivacy: "private", youtubeMadeForKids: false },
    { youtubePrivacy: null, youtubeMadeForKids: false },
    { youtubePrivacy: "public", youtubeMadeForKids: null },
    { youtubePrivacy: "public", youtubeMadeForKids: true },
  ])("boosted YouTube with %j is skipped with a warning", (settings) => {
    const seeds = buildDriveTargetSeeds({ ...folder, ...settings, premiumRail: true }, [
      { id: "yt", platform: "YOUTUBE", username: "creator" },
      { id: "ig", platform: "INSTAGRAM", username: "ig" },
    ], "SCHEDULED", "Title", "[test]");
    expect(seeds).toEqual([{ connectedAccountId: "ig", status: "SCHEDULED" }]);
    expect(console.warn).toHaveBeenCalledWith("[test] Skipping YouTube @creator: boosted posting is public and not made for kids. Set that in the Drive folder settings.");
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
