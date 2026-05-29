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
}

type PostTargetData = {
  connectedAccountId: string;
  tiktokPrivacyLevel?: string;
  tiktokAllowComment?: boolean;
  tiktokAllowDuet?: boolean;
  tiktokAllowStitch?: boolean;
  tiktokIsBrandOrganic?: boolean;
  tiktokIsBrandedContent?: boolean;
  youtubePrivacy?: string;
  youtubeCategoryId?: string;
  youtubeMadeForKids?: boolean;
};

type BuildResult =
  | { kind: "ok"; targets: PostTargetData[] }
  | { kind: "skip"; reason: string };

/**
 * Pure logic extracted from processDriveWatchFolder() in worker/index.ts.
 * Returns either a list of PostTarget data objects or a skip signal with a
 * reason (when all accounts were filtered out due to missing settings).
 */
function buildDrivePostTargets(
  accounts: Account[],
  folder: FolderPlatformDefaults,
  scheduledPostId: string,
  status: string,
): BuildResult {
  const targets: PostTargetData[] = [];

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
    } else {
      // Instagram + other platforms need no extra fields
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
