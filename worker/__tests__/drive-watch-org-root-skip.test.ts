/**
 * Tests for the drive-watch poller's "skip org-root program campaign" guard
 * (dual-account F1 — task #75 D5).
 *
 * Leak: an isCreatorEnabled brand owner's session userId IS the brand id, so
 * their org's ROOT program campaign has `userId === brandId`. The RECURRING
 * drive-watch poller must NEVER auto-import into that row — every post it minted
 * would become a pay-cycle entry with creatorId === brandId (the org paying its
 * own owner, the F1/#821 self-payment leak). The real guard lives in
 * worker/index.ts::processDriveWatchFolder() at the top, right AFTER the
 * archived-campaign backstop and BEFORE any Drive token fetch / scheduledPost
 * create:
 *
 *     if (folder.campaign.archivedAt) { ...skip... }          // 0. archived
 *     if (isOrgRootBrandCampaign(folder.campaign)) { ...skip... } // 1. org-root
 *     // 2. token fetch → import
 *
 * worker/index.ts registers BullMQ Workers at import time (top-level side
 * effects), so — exactly like drive-watch-archived-skip.test.ts — we mirror the
 * guard's control flow here rather than importing the module. Crucially this
 * mirror calls the REAL `isOrgRootBrandCampaign` predicate (a pure, side-effect
 * free lib import), so the decision logic under test is the shipped code, not a
 * reimplementation: a regression in the predicate WILL fail these tests. What
 * the mirror cannot catch is the literal call-site in worker/index.ts being
 * deleted — see the module-level note in drive-watch-archived-skip.test.ts.
 */
import { describe, it, expect, vi } from "vitest";
import { isOrgRootBrandCampaign } from "@/lib/campaigns/creator-scope";

const BRAND = "brand-1";
const CREATOR = "creator-1";
const OTHER_BRAND = "brand-OTHER";

type ProcessFolder = {
  folderName: string;
  campaign: { userId: string; brandId: string | null; archivedAt: Date | null };
  driveAccessToken: string | null;
  driveRefreshToken: string | null;
};

/**
 * Pure mirror of the guard sequence at the top of processDriveWatchFolder(),
 * delegating the org-root decision to the REAL predicate. Returns the reason the
 * folder was skipped, or "proceed" if it would import. `onImport` stands in for
 * the scheduledPost-creating side effect — the test asserts it never runs for an
 * org-root campaign.
 */
function processFolderGuard(
  folder: ProcessFolder,
  onImport: () => void,
): "archived" | "org-root" | "no-tokens" | "proceed" {
  // 0. Archived campaign → never import (checked first).
  if (folder.campaign.archivedAt) return "archived";
  // 1. Org-root program campaign → never auto-import (self-payment leak).
  if (isOrgRootBrandCampaign(folder.campaign)) return "org-root";
  // 2. Missing Drive tokens → skip.
  if (!folder.driveAccessToken || !folder.driveRefreshToken) return "no-tokens";
  onImport();
  return "proceed";
}

function folder(over: Partial<ProcessFolder["campaign"]>): ProcessFolder {
  return {
    folderName: "Folder",
    campaign: { userId: CREATOR, brandId: null, archivedAt: null, ...over },
    driveAccessToken: "tok",
    driveRefreshToken: "ref",
  };
}

describe("processDriveWatchFolder — org-root program campaign backstop (task #75 D5)", () => {
  // Adversarial 1: the ONE row that MUST be skipped — the org-root program
  // campaign (userId === brandId). No scheduledPost may ever be minted here.
  it("SKIPS an org-root campaign (userId === brandId) and creates NO scheduledPost", () => {
    const onImport = vi.fn();
    const result = processFolderGuard(
      folder({ userId: BRAND, brandId: BRAND }),
      onImport,
    );
    expect(result).toBe("org-root");
    expect(onImport).not.toHaveBeenCalled();
  });

  // Adversarial 2: the guard must not lean on tokens — an org-root row with
  // VALID tokens (the dangerous case: it WOULD import) is still skipped.
  it("SKIPS an org-root campaign even when Drive tokens are present (would otherwise import)", () => {
    const onImport = vi.fn();
    const f = folder({ userId: BRAND, brandId: BRAND });
    f.driveAccessToken = "valid";
    f.driveRefreshToken = "valid";
    const result = processFolderGuard(f, onImport);
    expect(result).toBe("org-root");
    expect(onImport).not.toHaveBeenCalled();
  });

  // Happy path: a personal creator campaign (brandId null) imports normally.
  it("proceeds (would import) for a personal creator campaign (brandId null)", () => {
    const onImport = vi.fn();
    const result = processFolderGuard(folder({ brandId: null }), onImport);
    expect(result).toBe("proceed");
    expect(onImport).toHaveBeenCalledTimes(1);
  });

  // Happy path / no over-blocking: a replica the enabled owner joined in ANOTHER
  // org (brandId ≠ userId) is a real creator campaign and must still import.
  it("proceeds for a replica campaign (brandId ≠ userId), incl. an enabled owner's join", () => {
    const onImport = vi.fn();
    // Enabled brand owner (userId === BRAND) joined OTHER_BRAND's program.
    const result = processFolderGuard(
      folder({ userId: BRAND, brandId: OTHER_BRAND }),
      onImport,
    );
    expect(result).toBe("proceed");
    expect(onImport).toHaveBeenCalledTimes(1);
  });

  // Order proof: the archived guard wins over org-root (archived is checked
  // first), so an archived org-root row reports "archived" — pins the sequence
  // so a refactor can't reorder the two skip branches unnoticed.
  it("reports 'archived' (not 'org-root') for an archived org-root row — archived is checked first", () => {
    const onImport = vi.fn();
    const result = processFolderGuard(
      folder({ userId: BRAND, brandId: BRAND, archivedAt: new Date() }),
      onImport,
    );
    expect(result).toBe("archived");
    expect(onImport).not.toHaveBeenCalled();
  });
});
