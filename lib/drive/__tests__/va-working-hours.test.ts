import { describe, it, expect } from "vitest";
import {
  driveImportSkipAlertMessage,
  driveWatchFolderLabel,
  resolveDriveImportFolderId,
  resolveDriveImportSkipReason,
} from "@/lib/drive/va-working-hours";

describe("resolveDriveImportFolderId — never import from a folder known to be RAW", () => {
  it("rawFolderId set + readyFolderId null → null (never fall back to the main folder)", () => {
    // The main folder can still point at the RAW inbox; the old
    // `readyFolderId ?? folderId` fallback imported unedited footage.
    expect(
      resolveDriveImportFolderId({
        folderId: "raw-A",
        rawFolderId: "raw-A",
        readyFolderId: null,
      }),
    ).toBeNull();
  });

  it("rawFolderId null + readyFolderId null → folderId (ordinary single-folder user UNAFFECTED)", () => {
    expect(
      resolveDriveImportFolderId({
        folderId: "solo",
        rawFolderId: null,
        readyFolderId: null,
      }),
    ).toBe("solo");
  });

  it("readyFolderId set and distinct → imports READY (opt-in two-folder flow)", () => {
    expect(
      resolveDriveImportFolderId({
        folderId: "main",
        rawFolderId: null,
        readyFolderId: "ready",
      }),
    ).toBe("ready");
  });

  it("readyFolderId === rawFolderId → null (READY aliases RAW)", () => {
    expect(
      resolveDriveImportFolderId({
        folderId: "main",
        rawFolderId: "raw",
        readyFolderId: "raw",
      }),
    ).toBeNull();
  });

  it("rawFolderId set + readyFolderId distinct from both → imports READY", () => {
    expect(
      resolveDriveImportFolderId({
        folderId: "main",
        rawFolderId: "raw",
        readyFolderId: "ready",
      }),
    ).toBe("ready");
  });

  // ── Blank folderId (2026-07-11 alert-storm incident) ──────────────────────
  // The exact prod-corrupt shape: DriveWatchFolder rows persisted mid-setup
  // (OAuth connected, folder never picked) with folderId "" AND folderName ""
  // — see app/api/oauth/google-drive/callback/route.ts's stub-row create.
  it("blank folderId + no raw/ready → null (the exact prod-corrupt shape)", () => {
    expect(
      resolveDriveImportFolderId({
        folderId: "",
        rawFolderId: null,
        readyFolderId: null,
      }),
    ).toBeNull();
  });

  it("whitespace-only folderId + no raw/ready → null", () => {
    expect(
      resolveDriveImportFolderId({
        folderId: "   ",
        rawFolderId: null,
        readyFolderId: null,
      }),
    ).toBeNull();
  });

  it("blank readyFolderId (not null) + no raw → null, not the blank id", () => {
    expect(
      resolveDriveImportFolderId({
        folderId: "main",
        rawFolderId: null,
        readyFolderId: "",
      }),
    ).toBeNull();
  });

  it("rawFolderId set + blank readyFolderId → null", () => {
    expect(
      resolveDriveImportFolderId({
        folderId: "main",
        rawFolderId: "raw",
        readyFolderId: "  ",
      }),
    ).toBeNull();
  });

  // ── Regression guard: a legitimately configured folder still imports ──────
  it("REGRESSION GUARD: a normal single-folder (non-blank) config is unaffected", () => {
    expect(
      resolveDriveImportFolderId({
        folderId: "legit-folder-id",
        rawFolderId: null,
        readyFolderId: null,
      }),
    ).toBe("legit-folder-id");
  });
});

describe("resolveDriveImportSkipReason — names the exact misconfiguration", () => {
  it("distinguishes no-ready-folder from ready-aliases-raw", () => {
    expect(
      resolveDriveImportSkipReason({
        folderId: "main",
        rawFolderId: "raw",
        readyFolderId: null,
      }),
    ).toBe("no-ready-folder");
    expect(
      resolveDriveImportSkipReason({
        folderId: "main",
        rawFolderId: "raw",
        readyFolderId: "raw",
      }),
    ).toBe("ready-aliases-raw");
  });

  it("returns null when the folder is importable", () => {
    expect(
      resolveDriveImportSkipReason({
        folderId: "main",
        rawFolderId: "raw",
        readyFolderId: "ready",
      }),
    ).toBeNull();
  });

  // ── Resolver-drift regression: the two resolvers must NEVER disagree ──────
  // Before the fix, resolveDriveImportFolderId returned "" (kind: "import")
  // for this exact shape while this resolver returned null ("importable") —
  // the worker's own falsy check then paused on `importFolderId=""`, but the
  // alert message computed from a null skip reason came out blank. Both MUST
  // now agree: a named skip reason whenever the folder id resolver returns
  // null (or an empty/blank string).
  it("names 'folder-not-selected' for the exact prod-corrupt shape (blank folderId, no raw/ready)", () => {
    expect(
      resolveDriveImportSkipReason({
        folderId: "",
        rawFolderId: null,
        readyFolderId: null,
      }),
    ).toBe("folder-not-selected");
  });

  it("names 'folder-not-selected' for whitespace-only folderId", () => {
    expect(
      resolveDriveImportSkipReason({
        folderId: "   ",
        rawFolderId: null,
        readyFolderId: null,
      }),
    ).toBe("folder-not-selected");
  });

  it("distinguishes 'no-ready-folder' (readyFolderId null) from 'folder-not-selected' (readyFolderId blank)", () => {
    expect(
      resolveDriveImportSkipReason({
        folderId: "main",
        rawFolderId: "raw",
        readyFolderId: null,
      }),
    ).toBe("no-ready-folder");
    expect(
      resolveDriveImportSkipReason({
        folderId: "main",
        rawFolderId: "raw",
        readyFolderId: "",
      }),
    ).toBe("folder-not-selected");
  });
});

describe("driveWatchFolderLabel — blank folderName falls back to folderId, then to row id (no [] logs)", () => {
  it("uses folderName when present", () => {
    expect(
      driveWatchFolderLabel({ folderName: "My Folder", folderId: "fid-1", id: "row-1" }),
    ).toBe("My Folder");
  });
  it("falls back to folderId when folderName is the empty string", () => {
    expect(driveWatchFolderLabel({ folderName: "", folderId: "fid-1", id: "row-1" })).toBe(
      "fid-1",
    );
  });
  it("falls back to folderId when folderName is whitespace-only or null", () => {
    expect(
      driveWatchFolderLabel({ folderName: "   ", folderId: "fid-1", id: "row-1" }),
    ).toBe("fid-1");
    expect(
      driveWatchFolderLabel({ folderName: null, folderId: "fid-1", id: "row-1" }),
    ).toBe("fid-1");
  });
  it("falls back to the row id when BOTH folderName and folderId are blank (the prod-corrupt shape)", () => {
    expect(driveWatchFolderLabel({ folderName: "", folderId: "", id: "row-abc123" })).toBe(
      "row row-abc123",
    );
    expect(
      driveWatchFolderLabel({ folderName: "   ", folderId: "  ", id: "row-abc123" }),
    ).toBe("row row-abc123");
  });
});

describe("driveImportSkipAlertMessage — the operator can tell which misconfiguration", () => {
  it("distinguishes 'no READY folder' from 'READY aliases RAW'", () => {
    const noReady = driveImportSkipAlertMessage({
      folderId: "main",
      folderName: "Main",
      rawFolderId: "raw",
      readyFolderId: null,
      id: "row-1",
      userId: "user-1",
    });
    const aliasesRaw = driveImportSkipAlertMessage({
      folderId: "main",
      folderName: "Main",
      rawFolderId: "raw",
      readyFolderId: "raw",
      id: "row-1",
      userId: "user-1",
    });
    expect(noReady).not.toBeNull();
    expect(aliasesRaw).not.toBeNull();
    expect(noReady).not.toBe(aliasesRaw);
    expect(noReady).toContain("no READY folder configured");
    expect(aliasesRaw).toContain("ALIASES the RAW inbox");
  });

  it("renders folderId instead of a blank [] when folderName is empty", () => {
    const message = driveImportSkipAlertMessage({
      folderId: "fid-123",
      folderName: "",
      rawFolderId: "raw",
      readyFolderId: null,
      id: "row-1",
      userId: "user-1",
    });
    expect(message).toContain("fid-123");
    expect(message).not.toContain('""');
  });

  it("returns null when the folder is importable (no alert)", () => {
    expect(
      driveImportSkipAlertMessage({
        folderId: "main",
        folderName: "Main",
        rawFolderId: "raw",
        readyFolderId: "ready",
        id: "row-1",
        userId: "user-1",
      }),
    ).toBeNull();
  });

  // ── The exact prod-corrupt shape: NAMED, non-blank, identifies the row ────
  it("names the row id + user id for the prod-corrupt shape — NEVER a blank message", () => {
    const message = driveImportSkipAlertMessage({
      folderId: "",
      folderName: "",
      rawFolderId: null,
      readyFolderId: null,
      id: "cljw8f9k30000abcd1234",
      userId: "usr_9f8e7d6c5b",
    });
    expect(message).not.toBeNull();
    expect(message).not.toBe("");
    expect(message!.trim().length).toBeGreaterThan(0);
    expect(message).toContain("cljw8f9k30000abcd1234");
    expect(message).toContain("usr_9f8e7d6c5b");
    expect(message).not.toContain('""');
    expect(message).not.toContain("[]");
  });

  it("names the row id + user id for whitespace-only folderId/folderName too", () => {
    const message = driveImportSkipAlertMessage({
      folderId: "   ",
      folderName: "   ",
      rawFolderId: null,
      readyFolderId: null,
      id: "row-ws",
      userId: "user-ws",
    });
    expect(message).not.toBeNull();
    expect(message).toContain("row-ws");
    expect(message).toContain("user-ws");
  });
});
