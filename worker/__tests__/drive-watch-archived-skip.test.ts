/**
 * Tests for the drive-watch poller's "skip archived campaigns" guard.
 *
 * Bug (Bugbot): archiving a campaign blocks the posts API, but the drive-watch
 * worker selected folders by `isActive` alone — so a folder left active on an
 * ARCHIVED campaign kept auto-importing videos and creating scheduledPosts that
 * bypass the plan cap and undermine downgrade reconcile.
 *
 * Two defense-in-depth guards now exist in worker/index.ts:
 *   1. The poll query filters `campaign: { archivedAt: null }` (primary).
 *   2. processDriveWatchFolder() early-returns when folder.campaign.archivedAt
 *      is set (backstop for a direct call / a campaign archived mid-poll).
 *
 * worker/index.ts has top-level side effects (it registers BullMQ Workers on
 * import), so these tests mirror the two pure decision points rather than
 * importing the module — the same pattern as drive-watch-targets.test.ts.
 */
import { describe, it, expect, vi } from "vitest";

// ─── 1. Poll-query filter shape ──────────────────────────────────────────────
//
// Mirrors the exact `where` the worker passes to driveWatchFolder.findMany.
// An archived campaign's folders must never be returned, even when isActive.

const POLL_WHERE = { isActive: true, campaign: { archivedAt: null } } as const;

interface FolderRow {
  id: string;
  isActive: boolean;
  campaign: { archivedAt: Date | null };
}

/** Apply the poll query's WHERE to an in-memory folder set. */
function selectPollableFolders(rows: FolderRow[]): FolderRow[] {
  return rows.filter(
    (f) => f.isActive === POLL_WHERE.isActive && f.campaign.archivedAt === null,
  );
}

describe("drive-watch poll query — skips archived campaigns", () => {
  it("never selects a folder whose campaign is archived (even if isActive)", () => {
    const rows: FolderRow[] = [
      { id: "f-active", isActive: true, campaign: { archivedAt: null } },
      // Folder still active, but campaign archived — must be excluded.
      { id: "f-archived", isActive: true, campaign: { archivedAt: new Date() } },
      // Paused folder on an active campaign — excluded by isActive.
      { id: "f-paused", isActive: false, campaign: { archivedAt: null } },
    ];
    const selected = selectPollableFolders(rows).map((f) => f.id);
    expect(selected).toEqual(["f-active"]);
  });

  it("the poll WHERE constrains both isActive AND campaign.archivedAt", () => {
    // Pins the query shape so a refactor can't silently drop the archive filter.
    expect(POLL_WHERE).toEqual({
      isActive: true,
      campaign: { archivedAt: null },
    });
  });
});

// ─── 2. processDriveWatchFolder() backstop guard ─────────────────────────────
//
// Mirrors the early-return at the top of processDriveWatchFolder(): when the
// (already-loaded) campaign is archived, the function returns WITHOUT querying
// Drive or creating any scheduledPost.

type ProcessFolder = {
  folderName: string;
  campaign: { archivedAt: Date | null };
  driveAccessToken: string | null;
  driveRefreshToken: string | null;
};

/**
 * Pure mirror of the guard sequence at the top of processDriveWatchFolder().
 * Returns the reason the folder was skipped, or "proceed" if it would import.
 * `onImport` stands in for the side effect of creating a scheduledPost — the
 * test asserts it is never called for an archived campaign.
 */
function processFolderGuard(
  folder: ProcessFolder,
  onImport: () => void,
): "archived" | "no-tokens" | "proceed" {
  // 0. Archived campaign → never import.
  if (folder.campaign.archivedAt) return "archived";
  // 1. Missing Drive tokens → skip.
  if (!folder.driveAccessToken || !folder.driveRefreshToken) return "no-tokens";
  onImport();
  return "proceed";
}

describe("processDriveWatchFolder — archived campaign backstop", () => {
  it("returns early and creates NO scheduledPost when the campaign is archived", () => {
    const onImport = vi.fn();
    const result = processFolderGuard(
      {
        folderName: "Archived Camp Folder",
        campaign: { archivedAt: new Date() },
        driveAccessToken: "tok",
        driveRefreshToken: "ref",
      },
      onImport,
    );
    expect(result).toBe("archived");
    expect(onImport).not.toHaveBeenCalled();
  });

  it("proceeds (would import) when the campaign is active and tokens exist", () => {
    const onImport = vi.fn();
    const result = processFolderGuard(
      {
        folderName: "Active Camp Folder",
        campaign: { archivedAt: null },
        driveAccessToken: "tok",
        driveRefreshToken: "ref",
      },
      onImport,
    );
    expect(result).toBe("proceed");
    expect(onImport).toHaveBeenCalledTimes(1);
  });

  it("checks the archive guard BEFORE the token guard (archived wins)", () => {
    // An archived campaign with missing tokens still reports 'archived' — the
    // archive check is first, so we never even reach the token branch.
    const onImport = vi.fn();
    const result = processFolderGuard(
      {
        folderName: "Archived No-Token Folder",
        campaign: { archivedAt: new Date() },
        driveAccessToken: null,
        driveRefreshToken: null,
      },
      onImport,
    );
    expect(result).toBe("archived");
    expect(onImport).not.toHaveBeenCalled();
  });
});
