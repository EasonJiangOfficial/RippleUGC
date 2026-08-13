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
