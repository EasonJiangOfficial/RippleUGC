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
  // ⛳ MOVED TO THE NEW RULING (2026-09-10). This used to assert a consenting
  // TikTok seed carried ONLY the consent flag — no `tiktokPrivacyLevel` at all,
  // because Swello was to supply the account's defaults. With dispatch off
  // Swello supplies nothing and all three legacy publishers refuse a TikTok
  // target with a null privacy level, so that seed was unpublishable on every
  // rail. Consent is a settings preference, not ownership
  // (lib/swello/transport-selection.ts): the seed now carries the folder's
  // privacy level too, which the legacy rail needs and Swello's snapshot
  // builder tolerates and does not send (lib/swello/schedule-snapshot.ts:72).
  it("persists explicit Swello consent alongside a legacy-publishable privacy level", () => {
    expect(buildDriveTargetSeeds({ ...folder, swelloUseAccountDefaults: true }, [
      { id: "tt", platform: "TIKTOK", username: "tt" },
    ], "PENDING_APPROVAL", "Title", "[test]")).toEqual([
      { connectedAccountId: "tt", status: "PENDING_APPROVAL", swelloUseAccountDefaults: true, tiktokPrivacyLevel: "PUBLIC_TO_EVERYONE" },
    ]);
  });

  // ⛔ AND THE MISSING VALUE IS NEVER GUESSED. A privacy level is the post's
  // audience; the folder's own unconfigured-TikTok ruling (skip + warn + retry
  // once configured) is the answer for a consenting folder too.
  it("skips a consenting TikTok account when the folder has no privacy level, and says why", () => {
    const warn = vi.spyOn(console, "warn");
    expect(buildDriveTargetSeeds({ ...folder, swelloUseAccountDefaults: true, tiktokPrivacyLevel: null }, [
      { id: "tt", platform: "TIKTOK", username: "tt" },
    ], "SCHEDULED", "Title", "[test]")).toEqual([]);
    expect(warn.mock.calls[0][0]).toContain("no TikTok privacy level configured");
    expect(warn.mock.calls[0][0]).toContain("Swello account defaults are a posting preference");
  });

  // The commercial-disclosure flags are refused OUTRIGHT by Swello's snapshot
  // builder, so a consenting seed must not carry the folder's copies of them.
  it("keeps the folder's commercial-disclosure flags off a consenting seed", () => {
    const [seed] = buildDriveTargetSeeds(
      { ...folder, swelloUseAccountDefaults: true, tiktokIsBrandOrganic: true, tiktokIsBrandedContent: true, tiktokAllowComment: true },
      [{ id: "tt", platform: "TIKTOK", username: "tt" }], "SCHEDULED", "Title", "[test]",
    );
    expect(seed).not.toHaveProperty("tiktokIsBrandOrganic");
    expect(seed).not.toHaveProperty("tiktokIsBrandedContent");
    expect(seed).not.toHaveProperty("tiktokAllowComment");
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
