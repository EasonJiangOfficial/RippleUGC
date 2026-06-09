/**
 * Tests for the Drive watch folder PostTarget-building logic.
 *
 * The publish worker throws for:
 *   - YOUTUBE targets with null youtubePrivacy or null youtubeMadeForKids
 *   - TIKTOK targets with null tiktokPrivacyLevel
 *
 * The drive-watch path must propagate per-platform defaults from the
 * DriveWatchFolder row to each PostTarget it creates. These tests exercise
 * the pure decision logic extracted from processDriveWatchFolder().
 */

import { describe, it, expect } from "vitest";

// ─── Types (mirrors worker logic) ────────────────────────────────────────────

interface Account {
  id: string;
  platform: string;
  username: string;
}

interface FolderPlatformDefaults {
  youtubePrivacy: string | null;
  youtubeCategoryId: string | null;
  youtubeMadeForKids: boolean | null | undefined;
  tiktokPrivacyLevel: string | null;
  tiktokAllowComment: boolean;
  tiktokAllowDuet: boolean;
  tiktokAllowStitch: boolean;
  tiktokIsBrandOrganic: boolean;
  tiktokIsBrandedContent: boolean;
  // Instagram Trial Reel default — null = normal reels. Unlike the
  // TikTok/YouTube fields above, null never causes the account to be
  // skipped (IG has no required per-post settings).
  igTrialReelType: string | null;
}

type PostTargetData = {
  connectedAccountId: string;
  tiktokPrivacyLevel?: string;
  tiktokAllowComment?: boolean;
  tiktokAllowDuet?: boolean;
  tiktokAllowStitch?: boolean;
  tiktokIsBrandOrganic?: boolean;
  tiktokIsBrandedContent?: boolean;
  youtubeTitle?: string;
  youtubePrivacy?: string;
  youtubeCategoryId?: string;
  youtubeMadeForKids?: boolean;
  igTrialReelType?: string;
};

type BuildResult =
  | { kind: "ok"; targets: PostTargetData[] }
  | { kind: "skip"; reason: string };

/**
 * Pure logic extracted from processDriveWatchFolder() in worker/index.ts.
 * Returns either a list of PostTarget data objects or a skip signal with a
 * reason (when all accounts were filtered out due to missing settings).
 *
 * The skip signal mirrors the worker's all-skipped branch, which deletes the
 * Video row to clear the `driveFileId` dedup marker (so the file is retried on
 * a later poll once folder defaults are configured). `videoTitle` is derived
 * from the video filename and capped at 100 chars to match the normal
 * POST /api/posts YouTube title.
 */
function buildDrivePostTargets(
  accounts: Account[],
  folder: FolderPlatformDefaults,
  scheduledPostId: string,
  status: string,
  videoTitle = "video",
): BuildResult {
  const targets: PostTargetData[] = [];
  const youtubeTitle = videoTitle.slice(0, 100);

  for (const account of accounts) {
    if (account.platform === "YOUTUBE") {
      if (
        !folder.youtubePrivacy ||
        folder.youtubeMadeForKids === null ||
        folder.youtubeMadeForKids === undefined
      ) {
        // Skip this account — missing required YouTube settings
        continue;
      }
      targets.push({
        connectedAccountId: account.id,
        youtubeTitle,
        youtubePrivacy: folder.youtubePrivacy,
        youtubeCategoryId: folder.youtubeCategoryId ?? "24",
        youtubeMadeForKids: folder.youtubeMadeForKids,
      });
    } else if (account.platform === "TIKTOK") {
      if (!folder.tiktokPrivacyLevel) {
        // Skip this account — missing required TikTok privacy level
        continue;
      }
      targets.push({
        connectedAccountId: account.id,
        tiktokPrivacyLevel: folder.tiktokPrivacyLevel,
        tiktokAllowComment: folder.tiktokAllowComment,
        tiktokAllowDuet: folder.tiktokAllowDuet,
        tiktokAllowStitch: folder.tiktokAllowStitch,
        tiktokIsBrandOrganic: folder.tiktokIsBrandOrganic,
        tiktokIsBrandedContent: folder.tiktokIsBrandedContent,
      });
    } else if (account.platform === "INSTAGRAM") {
      // Instagram is never skipped — but the folder's Trial Reel default
      // (when set) is stamped onto the target so the publish dispatch sends
      // PFM the trial_reel_type. Null default = a plain target, identical to
      // pre-feature behavior.
      targets.push({
        connectedAccountId: account.id,
        ...(folder.igTrialReelType
          ? { igTrialReelType: folder.igTrialReelType }
          : {}),
      });
    } else {
      // Facebook + other platforms need no extra fields
      targets.push({ connectedAccountId: account.id });
    }
  }

  if (targets.length === 0) {
    return {
      kind: "skip",
      reason:
        "All accounts were skipped due to missing platform settings (YouTube/TikTok defaults not configured on this watch folder).",
    };
  }
  return { kind: "ok", targets };
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function makeAccount(overrides: Partial<Account> = {}): Account {
  return { id: "acc-1", platform: "INSTAGRAM", username: "test", ...overrides };
}

function folderWithAll(): FolderPlatformDefaults {
  return {
    youtubePrivacy: "public",
    youtubeCategoryId: "24",
    youtubeMadeForKids: false,
    tiktokPrivacyLevel: "PUBLIC_TO_EVERYONE",
    tiktokAllowComment: true,
    tiktokAllowDuet: false,
    tiktokAllowStitch: false,
    tiktokIsBrandOrganic: false,
    tiktokIsBrandedContent: false,
    igTrialReelType: "manual",
  };
}

function folderEmpty(): FolderPlatformDefaults {
  return {
    youtubePrivacy: null,
    youtubeCategoryId: null,
    youtubeMadeForKids: null,
    tiktokPrivacyLevel: null,
    tiktokAllowComment: true,
    tiktokAllowDuet: false,
    tiktokAllowStitch: false,
    tiktokIsBrandOrganic: false,
    tiktokIsBrandedContent: false,
    igTrialReelType: null,
  };
}

// ─── Instagram ────────────────────────────────────────────────────────────────

describe("buildDrivePostTargets — Instagram", () => {
  it("creates a plain target for an Instagram account (no extra fields)", () => {
    const accounts = [makeAccount({ platform: "INSTAGRAM" })];
    const result = buildDrivePostTargets(accounts, folderEmpty(), "post-1", "SCHEDULED");
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;
    expect(result.targets).toHaveLength(1);
    expect(result.targets[0].connectedAccountId).toBe("acc-1");
    expect(result.targets[0].youtubePrivacy).toBeUndefined();
    expect(result.targets[0].tiktokPrivacyLevel).toBeUndefined();
  });

  it("creates targets for multiple Instagram accounts", () => {
    const accounts = [
      makeAccount({ id: "acc-1" }),
      makeAccount({ id: "acc-2" }),
    ];
    const result = buildDrivePostTargets(accounts, folderEmpty(), "post-1", "SCHEDULED");
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;
    expect(result.targets).toHaveLength(2);
  });
});

// ─── Instagram Trial Reel default ─────────────────────────────────────────────

describe("buildDrivePostTargets — Instagram Trial Reel folder default", () => {
  it("stamps the folder's 'manual' default onto the IG target", () => {
    const accounts = [makeAccount({ platform: "INSTAGRAM", id: "ig-1" })];
    const folder = { ...folderEmpty(), igTrialReelType: "manual" };
    const result = buildDrivePostTargets(accounts, folder, "post-1", "SCHEDULED");
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;
    expect(result.targets[0].igTrialReelType).toBe("manual");
  });

  it("stamps the folder's 'performance' default onto the IG target", () => {
    const accounts = [makeAccount({ platform: "INSTAGRAM", id: "ig-1" })];
    const folder = { ...folderEmpty(), igTrialReelType: "performance" };
    const result = buildDrivePostTargets(accounts, folder, "post-1", "SCHEDULED");
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;
    expect(result.targets[0].igTrialReelType).toBe("performance");
  });

  it("leaves igTrialReelType unset when the folder default is null (normal reel)", () => {
    const accounts = [makeAccount({ platform: "INSTAGRAM", id: "ig-1" })];
    const result = buildDrivePostTargets(accounts, folderEmpty(), "post-1", "SCHEDULED");
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;
    expect(result.targets[0].igTrialReelType).toBeUndefined();
    // The key must be absent entirely (not present-with-undefined) so the
    // createMany row matches the pre-feature shape byte-for-byte.
    expect("igTrialReelType" in result.targets[0]).toBe(false);
  });

  it("a null folder default never skips the IG account (unlike TikTok/YouTube)", () => {
    const accounts = [makeAccount({ platform: "INSTAGRAM", id: "ig-1" })];
    const result = buildDrivePostTargets(accounts, folderEmpty(), "post-1", "SCHEDULED");
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;
    expect(result.targets).toHaveLength(1);
  });

  it("does NOT stamp igTrialReelType on TikTok or YouTube targets", () => {
    const accounts = [
      makeAccount({ id: "tt-1", platform: "TIKTOK" }),
      makeAccount({ id: "yt-1", platform: "YOUTUBE" }),
    ];
    // Folder carries an IG default — non-IG targets must not pick it up.
    const result = buildDrivePostTargets(accounts, folderWithAll(), "post-1", "SCHEDULED");
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;
    expect(result.targets).toHaveLength(2);
    for (const t of result.targets) {
      expect(t.igTrialReelType).toBeUndefined();
    }
  });

  it("does NOT stamp igTrialReelType on Facebook targets (plain target)", () => {
    const accounts = [makeAccount({ id: "fb-1", platform: "FACEBOOK" })];
    const result = buildDrivePostTargets(accounts, folderWithAll(), "post-1", "SCHEDULED");
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;
    expect(result.targets[0].igTrialReelType).toBeUndefined();
  });

  it("stamps the default per IG account in a mixed-platform folder", () => {
    const accounts = [
      makeAccount({ id: "ig-1", platform: "INSTAGRAM" }),
      makeAccount({ id: "ig-2", platform: "INSTAGRAM" }),
      makeAccount({ id: "tt-1", platform: "TIKTOK" }),
    ];
    const folder = { ...folderWithAll(), igTrialReelType: "performance" };
    const result = buildDrivePostTargets(accounts, folder, "post-1", "SCHEDULED");
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;
    const ig = result.targets.filter((t) => t.connectedAccountId.startsWith("ig-"));
    expect(ig).toHaveLength(2);
    for (const t of ig) expect(t.igTrialReelType).toBe("performance");
    const tt = result.targets.find((t) => t.connectedAccountId === "tt-1");
    expect(tt?.igTrialReelType).toBeUndefined();
  });
});

// ─── YouTube ──────────────────────────────────────────────────────────────────

describe("buildDrivePostTargets — YouTube", () => {
  it("propagates youtube settings when folder has all required fields", () => {
    const accounts = [makeAccount({ platform: "YOUTUBE", id: "yt-1" })];
    const folder = folderWithAll();
    const result = buildDrivePostTargets(accounts, folder, "post-1", "SCHEDULED");
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;
    const t = result.targets[0];
    expect(t.youtubePrivacy).toBe("public");
    expect(t.youtubeCategoryId).toBe("24");
    expect(t.youtubeMadeForKids).toBe(false);
  });

  it("skips YouTube account when youtubePrivacy is null", () => {
    const accounts = [makeAccount({ platform: "YOUTUBE" })];
    const folder = { ...folderWithAll(), youtubePrivacy: null };
    const result = buildDrivePostTargets(accounts, folder, "post-1", "SCHEDULED");
    expect(result.kind).toBe("skip");
  });

  it("skips YouTube account when youtubeMadeForKids is null", () => {
    const accounts = [makeAccount({ platform: "YOUTUBE" })];
    const folder = { ...folderWithAll(), youtubeMadeForKids: null };
    const result = buildDrivePostTargets(accounts, folder, "post-1", "SCHEDULED");
    expect(result.kind).toBe("skip");
  });

  it("skips YouTube account when youtubeMadeForKids is undefined", () => {
    const accounts = [makeAccount({ platform: "YOUTUBE" })];
    const folder: FolderPlatformDefaults = { ...folderWithAll(), youtubeMadeForKids: undefined };
    const result = buildDrivePostTargets(accounts, folder, "post-1", "SCHEDULED");
    expect(result.kind).toBe("skip");
  });

  it("defaults youtubeCategoryId to '24' (Entertainment) when folder has null", () => {
    const accounts = [makeAccount({ platform: "YOUTUBE", id: "yt-1" })];
    const folder = { ...folderWithAll(), youtubeCategoryId: null };
    const result = buildDrivePostTargets(accounts, folder, "post-1", "SCHEDULED");
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;
    expect(result.targets[0].youtubeCategoryId).toBe("24");
  });

  it("preserves custom youtubeCategoryId when provided", () => {
    const accounts = [makeAccount({ platform: "YOUTUBE", id: "yt-1" })];
    const folder = { ...folderWithAll(), youtubeCategoryId: "10" };
    const result = buildDrivePostTargets(accounts, folder, "post-1", "SCHEDULED");
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;
    expect(result.targets[0].youtubeCategoryId).toBe("10");
  });

  it("supports madeForKids: true for COPPA compliance", () => {
    const accounts = [makeAccount({ platform: "YOUTUBE", id: "yt-1" })];
    const folder = { ...folderWithAll(), youtubeMadeForKids: true };
    const result = buildDrivePostTargets(accounts, folder, "post-1", "SCHEDULED");
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;
    expect(result.targets[0].youtubeMadeForKids).toBe(true);
  });

  it("sets youtubeTitle from the video filename (matches normal POST /api/posts path)", () => {
    const accounts = [makeAccount({ platform: "YOUTUBE", id: "yt-1" })];
    const result = buildDrivePostTargets(
      accounts,
      folderWithAll(),
      "post-1",
      "SCHEDULED",
      "My Cool Clip",
    );
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;
    expect(result.targets[0].youtubeTitle).toBe("My Cool Clip");
  });

  it("truncates youtubeTitle to 100 chars (YouTube Data API limit)", () => {
    const accounts = [makeAccount({ platform: "YOUTUBE", id: "yt-1" })];
    const longTitle = "x".repeat(150);
    const result = buildDrivePostTargets(
      accounts,
      folderWithAll(),
      "post-1",
      "SCHEDULED",
      longTitle,
    );
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;
    expect(result.targets[0].youtubeTitle).toHaveLength(100);
  });
});

// ─── TikTok ───────────────────────────────────────────────────────────────────

describe("buildDrivePostTargets — TikTok", () => {
  it("propagates tiktok settings when folder has all required fields", () => {
    const accounts = [makeAccount({ platform: "TIKTOK", id: "tt-1" })];
    const folder = folderWithAll();
    const result = buildDrivePostTargets(accounts, folder, "post-1", "SCHEDULED");
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;
    const t = result.targets[0];
    expect(t.tiktokPrivacyLevel).toBe("PUBLIC_TO_EVERYONE");
    expect(t.tiktokAllowComment).toBe(true);
    expect(t.tiktokAllowDuet).toBe(false);
    expect(t.tiktokAllowStitch).toBe(false);
    expect(t.tiktokIsBrandOrganic).toBe(false);
    expect(t.tiktokIsBrandedContent).toBe(false);
  });

  it("skips TikTok account when tiktokPrivacyLevel is null", () => {
    const accounts = [makeAccount({ platform: "TIKTOK" })];
    const folder = { ...folderWithAll(), tiktokPrivacyLevel: null };
    const result = buildDrivePostTargets(accounts, folder, "post-1", "SCHEDULED");
    expect(result.kind).toBe("skip");
  });

  it("propagates all interaction flags correctly", () => {
    const accounts = [makeAccount({ platform: "TIKTOK", id: "tt-1" })];
    const folder = {
      ...folderWithAll(),
      tiktokAllowComment: false,
      tiktokAllowDuet: true,
      tiktokAllowStitch: true,
      tiktokIsBrandOrganic: true,
      tiktokIsBrandedContent: true,
    };
    const result = buildDrivePostTargets(accounts, folder, "post-1", "SCHEDULED");
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;
    const t = result.targets[0];
    expect(t.tiktokAllowComment).toBe(false);
    expect(t.tiktokAllowDuet).toBe(true);
    expect(t.tiktokAllowStitch).toBe(true);
    expect(t.tiktokIsBrandOrganic).toBe(true);
    expect(t.tiktokIsBrandedContent).toBe(true);
  });

  it("supports SELF_ONLY privacy level", () => {
    const accounts = [makeAccount({ platform: "TIKTOK", id: "tt-1" })];
    const folder = { ...folderWithAll(), tiktokPrivacyLevel: "SELF_ONLY" };
    const result = buildDrivePostTargets(accounts, folder, "post-1", "SCHEDULED");
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;
    expect(result.targets[0].tiktokPrivacyLevel).toBe("SELF_ONLY");
  });
});

// ─── Mixed platform scenarios ─────────────────────────────────────────────────

describe("buildDrivePostTargets — mixed platforms", () => {
  it("creates targets for IG + YouTube + TikTok when folder is fully configured", () => {
    const accounts = [
      makeAccount({ id: "ig-1", platform: "INSTAGRAM" }),
      makeAccount({ id: "yt-1", platform: "YOUTUBE" }),
      makeAccount({ id: "tt-1", platform: "TIKTOK" }),
    ];
    const result = buildDrivePostTargets(accounts, folderWithAll(), "post-1", "SCHEDULED");
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;
    expect(result.targets).toHaveLength(3);
  });

  it("still creates IG target when YouTube settings are missing (partial success)", () => {
    const accounts = [
      makeAccount({ id: "ig-1", platform: "INSTAGRAM" }),
      makeAccount({ id: "yt-1", platform: "YOUTUBE" }),
    ];
    // YouTube settings missing → YouTube target skipped, Instagram proceeds
    const result = buildDrivePostTargets(accounts, folderEmpty(), "post-1", "SCHEDULED");
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;
    expect(result.targets).toHaveLength(1);
    expect(result.targets[0].connectedAccountId).toBe("ig-1");
  });

  it("returns skip when only YouTube+TikTok selected and neither has settings", () => {
    const accounts = [
      makeAccount({ id: "yt-1", platform: "YOUTUBE" }),
      makeAccount({ id: "tt-1", platform: "TIKTOK" }),
    ];
    const result = buildDrivePostTargets(accounts, folderEmpty(), "post-1", "SCHEDULED");
    expect(result.kind).toBe("skip");
  });

  it("returns skip reason when all accounts are skipped", () => {
    const accounts = [makeAccount({ platform: "YOUTUBE" })];
    const result = buildDrivePostTargets(accounts, folderEmpty(), "post-1", "SCHEDULED");
    expect(result.kind).toBe("skip");
    if (result.kind !== "skip") return;
    expect(result.reason).toMatch(/missing platform settings/i);
  });

  it("returns skip when no accounts are provided", () => {
    const result = buildDrivePostTargets([], folderWithAll(), "post-1", "SCHEDULED");
    expect(result.kind).toBe("skip");
  });
});

// ─── All-skipped dedup-clear contract ─────────────────────────────────────────
//
// When buildDrivePostTargets returns `skip`, the worker MUST delete the Video
// row it just created. The Video row carries the `driveFileId` dedup marker the
// poll reads at the top of processDriveWatchFolder() — leaving it behind would
// permanently mark the Drive file as "already imported", so it could never be
// re-scheduled even after the user configures the folder's YouTube/TikTok
// defaults. Deleting the Video also removes the orphaned ScheduledPost via the
// ScheduledPost.video → onDelete: Cascade relation.
//
// This simulates a poll cycle: an empty folder skips the file (clearing the
// marker), then a configured folder re-picks the same file and schedules it.

interface FakeVideo {
  id: string;
  driveFileId: string;
}

/**
 * Mirrors the worker's dedup + skip-cleanup contract against an in-memory
 * Video store. Returns the resulting build result and whether the dedup marker
 * survived (true) or was cleared (false) after processing.
 */
function simulatePoll(
  store: FakeVideo[],
  driveFileId: string,
  accounts: Account[],
  folder: FolderPlatformDefaults,
): { result: BuildResult; markerRemains: boolean } {
  // Dedup check: skip files whose driveFileId already has a Video row.
  if (store.some((v) => v.driveFileId === driveFileId)) {
    return { result: { kind: "skip", reason: "already imported" }, markerRemains: true };
  }
  // Create the Video row (dedup marker) up front, like the worker does.
  const video: FakeVideo = { id: `vid-${store.length + 1}`, driveFileId };
  store.push(video);

  const result = buildDrivePostTargets(accounts, folder, "post-1", "SCHEDULED");
  if (result.kind === "skip") {
    // All targets skipped → worker deletes the Video, clearing the marker.
    const idx = store.findIndex((v) => v.id === video.id);
    if (idx !== -1) store.splice(idx, 1);
  }
  const markerRemains = store.some((v) => v.driveFileId === driveFileId);
  return { result, markerRemains };
}

describe("buildDrivePostTargets — all-skipped clears the dedup marker", () => {
  it("clears the driveFileId marker when all accounts are skipped", () => {
    const store: FakeVideo[] = [];
    const accounts = [makeAccount({ platform: "YOUTUBE", id: "yt-1" })];
    const { result, markerRemains } = simulatePoll(store, "drive-abc", accounts, folderEmpty());
    expect(result.kind).toBe("skip");
    // Marker must be gone so the file is eligible for a future retry.
    expect(markerRemains).toBe(false);
    expect(store).toHaveLength(0);
  });

  it("re-picks the file on a later poll once folder defaults are configured", () => {
    const store: FakeVideo[] = [];
    const accounts = [makeAccount({ platform: "YOUTUBE", id: "yt-1" })];

    // Poll 1: folder has no YouTube defaults → skip + clear marker.
    const first = simulatePoll(store, "drive-abc", accounts, folderEmpty());
    expect(first.result.kind).toBe("skip");
    expect(first.markerRemains).toBe(false);

    // Poll 2: folder now configured → the SAME file is re-picked and scheduled.
    const second = simulatePoll(store, "drive-abc", accounts, folderWithAll());
    expect(second.result.kind).toBe("ok");
    if (second.result.kind === "ok") {
      expect(second.result.targets).toHaveLength(1);
    }
    expect(second.markerRemains).toBe(true); // marker now persists (success path)
  });

  it("keeps the dedup marker on the normal success path (does NOT re-import)", () => {
    const store: FakeVideo[] = [];
    const accounts = [makeAccount({ platform: "INSTAGRAM", id: "ig-1" })];

    // Poll 1: success → marker persists.
    const first = simulatePoll(store, "drive-xyz", accounts, folderWithAll());
    expect(first.result.kind).toBe("ok");
    expect(first.markerRemains).toBe(true);

    // Poll 2: same file is now deduped (skipped, not re-scheduled).
    const second = simulatePoll(store, "drive-xyz", accounts, folderWithAll());
    expect(second.result.kind).toBe("skip");
    if (second.result.kind === "skip") {
      expect(second.result.reason).toBe("already imported");
    }
    expect(store).toHaveLength(1);
  });
});
