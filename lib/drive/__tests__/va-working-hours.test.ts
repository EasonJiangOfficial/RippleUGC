import { describe, it, expect } from "vitest";
import {
  DEFAULT_VA_TIMEZONE,
  DEFAULT_VA_WORKING_HOURS,
  driveImportSkipAlertMessage,
  driveWatchFolderLabel,
  isUltraCreator,
  resolveDriveImportFolderId,
  resolveDriveImportSkipReason,
  resolveVaWorkingHours,
} from "@/lib/drive/va-working-hours";

describe("resolveVaWorkingHours", () => {
  it("returns Pacific Mon–Fri 09:00–17:00 defaults when assignment is missing", () => {
    expect(resolveVaWorkingHours(null)).toEqual({
      timezone: DEFAULT_VA_TIMEZONE,
      workingHours: DEFAULT_VA_WORKING_HOURS,
    });
  });

  it("parses assignment fields when present", () => {
    expect(
      resolveVaWorkingHours({
        vaTimezone: "America/New_York",
        vaWorkingHours: { days: [2, 4], start: "10:00", end: "18:00" },
      }),
    ).toEqual({
      timezone: "America/New_York",
      workingHours: { days: [2, 4], start: "10:00", end: "18:00" },
    });
  });

  it("falls back when vaWorkingHours JSON is malformed", () => {
    expect(
      resolveVaWorkingHours({ vaWorkingHours: { days: [], start: "bad" } }),
    ).toEqual({
      timezone: DEFAULT_VA_TIMEZONE,
      workingHours: DEFAULT_VA_WORKING_HOURS,
    });
  });
});

describe("resolveDriveImportFolderId — never import from a folder known to be RAW", () => {
  // ── ULTRA ────────────────────────────────────────────────────────────────
  it("ULTRA: readyFolderId distinct from folderId AND rawFolderId → imports READY (happy path)", () => {
    expect(
      resolveDriveImportFolderId(
        { folderId: "main", rawFolderId: "raw", readyFolderId: "ready" },
        true,
      ),
    ).toBe("ready");
  });

  it("ULTRA: readyFolderId === rawFolderId → null (never import the RAW inbox)", () => {
    expect(
      resolveDriveImportFolderId(
        { folderId: "main", rawFolderId: "raw", readyFolderId: "raw" },
        true,
      ),
    ).toBeNull();
  });

  it("ULTRA: readyFolderId === folderId → null (main folder may hold raw footage)", () => {
    expect(
      resolveDriveImportFolderId(
        { folderId: "main", rawFolderId: "raw", readyFolderId: "main" },
        true,
      ),
    ).toBeNull();
  });

  it("ULTRA: readyFolderId === null → null (unchanged fail-closed pause)", () => {
    expect(
      resolveDriveImportFolderId(
        { folderId: "main", rawFolderId: "raw", readyFolderId: null },
        true,
      ),
    ).toBeNull();
  });

  // ── NON-ULTRA ──────────────────────────────────────────────────────────────
  it("NON-ULTRA + rawFolderId set + readyFolderId null → null (POST-DOWNGRADE Path 2 regression)", () => {
    // This is the routine-admin-downgrade case: an ULTRA creator whose plan is
    // flipped to a normal tier while folderId still points at the RAW inbox.
    // The old `readyFolderId ?? folderId` fallback imported the RAW inbox.
    expect(
      resolveDriveImportFolderId(
        { folderId: "raw-A", rawFolderId: "raw-A", readyFolderId: null },
        false,
      ),
    ).toBeNull();
  });

  it("NON-ULTRA + rawFolderId null + readyFolderId null → folderId (ordinary single-folder user UNAFFECTED)", () => {
    expect(
      resolveDriveImportFolderId(
        { folderId: "solo", rawFolderId: null, readyFolderId: null },
        false,
      ),
    ).toBe("solo");
  });

  it("NON-ULTRA + readyFolderId set and distinct → imports READY (opt-in two-folder flow)", () => {
    expect(
      resolveDriveImportFolderId(
        { folderId: "main", rawFolderId: null, readyFolderId: "ready" },
        false,
      ),
    ).toBe("ready");
  });

  it("NON-ULTRA + readyFolderId === rawFolderId → null (READY aliases RAW)", () => {
    expect(
      resolveDriveImportFolderId(
        { folderId: "main", rawFolderId: "raw", readyFolderId: "raw" },
        false,
      ),
    ).toBeNull();
  });

  it("NON-ULTRA + rawFolderId set + readyFolderId distinct from both → imports READY", () => {
    expect(
      resolveDriveImportFolderId(
        { folderId: "main", rawFolderId: "raw", readyFolderId: "ready" },
        false,
      ),
    ).toBe("ready");
  });
});

describe("resolveDriveImportSkipReason — names the exact misconfiguration", () => {
  it("distinguishes no-ready-folder from ready-aliases-raw and ready-aliases-main", () => {
    expect(
      resolveDriveImportSkipReason(
        { folderId: "main", rawFolderId: "raw", readyFolderId: null },
        true,
      ),
    ).toBe("no-ready-folder");
    expect(
      resolveDriveImportSkipReason(
        { folderId: "main", rawFolderId: "raw", readyFolderId: "raw" },
        true,
      ),
    ).toBe("ready-aliases-raw");
    expect(
      resolveDriveImportSkipReason(
        { folderId: "main", rawFolderId: "raw", readyFolderId: "main" },
        true,
      ),
    ).toBe("ready-aliases-main");
    // Post-downgrade non-Ultra: reason is no-ready-folder.
    expect(
      resolveDriveImportSkipReason(
        { folderId: "raw-A", rawFolderId: "raw-A", readyFolderId: null },
        false,
      ),
    ).toBe("no-ready-folder");
  });

  it("returns null when the folder is importable", () => {
    expect(
      resolveDriveImportSkipReason(
        { folderId: "main", rawFolderId: "raw", readyFolderId: "ready" },
        true,
      ),
    ).toBeNull();
  });
});

describe("driveWatchFolderLabel — blank folderName falls back to folderId (no [] logs)", () => {
  it("uses folderName when present", () => {
    expect(driveWatchFolderLabel({ folderName: "My Folder", folderId: "fid-1" })).toBe(
      "My Folder",
    );
  });
  it("falls back to folderId when folderName is the empty string", () => {
    expect(driveWatchFolderLabel({ folderName: "", folderId: "fid-1" })).toBe("fid-1");
  });
  it("falls back to folderId when folderName is whitespace-only or null", () => {
    expect(driveWatchFolderLabel({ folderName: "   ", folderId: "fid-1" })).toBe("fid-1");
    expect(driveWatchFolderLabel({ folderName: null, folderId: "fid-1" })).toBe("fid-1");
  });
});

describe("driveImportSkipAlertMessage — the operator can tell which misconfiguration", () => {
  it("distinguishes 'no READY folder' from 'READY aliases RAW'", () => {
    const noReady = driveImportSkipAlertMessage(
      { folderId: "main", folderName: "Main", rawFolderId: "raw", readyFolderId: null },
      true,
    );
    const aliasesRaw = driveImportSkipAlertMessage(
      { folderId: "main", folderName: "Main", rawFolderId: "raw", readyFolderId: "raw" },
      true,
    );
    expect(noReady).not.toBeNull();
    expect(aliasesRaw).not.toBeNull();
    expect(noReady).not.toBe(aliasesRaw);
    expect(noReady).toContain("no READY folder configured");
    expect(aliasesRaw).toContain("ALIASES the RAW inbox");
  });

  it("renders folderId instead of a blank [] when folderName is empty", () => {
    const message = driveImportSkipAlertMessage(
      { folderId: "fid-123", folderName: "", rawFolderId: "raw", readyFolderId: null },
      true,
    );
    expect(message).toContain("fid-123");
    expect(message).not.toContain('""');
  });

  it("returns null when the folder is importable (no alert)", () => {
    expect(
      driveImportSkipAlertMessage(
        { folderId: "main", folderName: "Main", rawFolderId: "raw", readyFolderId: "ready" },
        false,
      ),
    ).toBeNull();
  });
});

describe("isUltraCreator", () => {
  it("detects ULTRA plan only", () => {
    expect(isUltraCreator("ULTRA")).toBe(true);
    expect(isUltraCreator("MAX")).toBe(false);
    expect(isUltraCreator("ADMIN")).toBe(false);
  });
});
