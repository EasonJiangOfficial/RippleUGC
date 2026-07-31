import { describe, it, expect } from "vitest";
import {
  DEFAULT_VA_TIMEZONE,
  DEFAULT_VA_WORKING_HOURS,
  driveImportSkipAlertMessage,
  driveWatchFolderLabel,
  isVaManagedDriveOwner,
  resolveDriveImportFolderId,
  resolveDriveImportSkipReason,
  resolveVaWorkingHours,
} from "@/lib/drive/va-working-hours";

import { ENTITLED_PLAN_FIELDS } from "@/lib/va/__tests__/fixtures/managed-fulfilment";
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

  // ── Blank folderId (2026-07-11 alert-storm incident) ──────────────────────
  // The exact prod-corrupt shape: DriveWatchFolder rows persisted mid-setup
  // (OAuth connected, folder never picked) with folderId "" AND folderName ""
  // — see app/api/oauth/google-drive/callback/route.ts's stub-row create.
  it("NON-ULTRA + blank folderId + no raw/ready → null (the exact prod-corrupt shape)", () => {
    expect(
      resolveDriveImportFolderId(
        { folderId: "", rawFolderId: null, readyFolderId: null },
        false,
      ),
    ).toBeNull();
  });

  it("NON-ULTRA + whitespace-only folderId + no raw/ready → null", () => {
    expect(
      resolveDriveImportFolderId(
        { folderId: "   ", rawFolderId: null, readyFolderId: null },
        false,
      ),
    ).toBeNull();
  });

  it("NON-ULTRA + blank readyFolderId (not null) + no raw → null, not the blank id", () => {
    expect(
      resolveDriveImportFolderId(
        { folderId: "main", rawFolderId: null, readyFolderId: "" },
        false,
      ),
    ).toBeNull();
  });

  it("ULTRA + blank readyFolderId (empty string, not null) → null", () => {
    expect(
      resolveDriveImportFolderId(
        { folderId: "main", rawFolderId: "raw", readyFolderId: "" },
        true,
      ),
    ).toBeNull();
  });

  it("NON-ULTRA + rawFolderId set + blank readyFolderId → null", () => {
    expect(
      resolveDriveImportFolderId(
        { folderId: "main", rawFolderId: "raw", readyFolderId: "  " },
        false,
      ),
    ).toBeNull();
  });

  // ── Regression guard: a legitimately configured folder still imports ──────
  it("REGRESSION GUARD: a normal single-folder (non-blank) config is unaffected", () => {
    expect(
      resolveDriveImportFolderId(
        { folderId: "legit-folder-id", rawFolderId: null, readyFolderId: null },
        false,
      ),
    ).toBe("legit-folder-id");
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

  // ── Resolver-drift regression: the two resolvers must NEVER disagree ──────
  // Before the fix, resolveDriveImportFolderId returned "" (kind: "import")
  // for this exact shape while this resolver returned null ("importable") —
  // the worker's own falsy check then paused on `importFolderId=""`, but the
  // alert message computed from a null skip reason came out blank. Both MUST
  // now agree: a named skip reason whenever the folder id resolver returns
  // null (or an empty/blank string).
  it("names 'folder-not-selected' for the exact prod-corrupt shape (blank folderId, no raw/ready)", () => {
    expect(
      resolveDriveImportSkipReason(
        { folderId: "", rawFolderId: null, readyFolderId: null },
        false,
      ),
    ).toBe("folder-not-selected");
  });

  it("names 'folder-not-selected' for whitespace-only folderId", () => {
    expect(
      resolveDriveImportSkipReason(
        { folderId: "   ", rawFolderId: null, readyFolderId: null },
        false,
      ),
    ).toBe("folder-not-selected");
  });

  it("distinguishes 'no-ready-folder' (readyFolderId null) from 'folder-not-selected' (readyFolderId blank)", () => {
    expect(
      resolveDriveImportSkipReason(
        { folderId: "main", rawFolderId: "raw", readyFolderId: null },
        true,
      ),
    ).toBe("no-ready-folder");
    expect(
      resolveDriveImportSkipReason(
        { folderId: "main", rawFolderId: "raw", readyFolderId: "" },
        true,
      ),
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
    const noReady = driveImportSkipAlertMessage(
      {
        folderId: "main",
        folderName: "Main",
        rawFolderId: "raw",
        readyFolderId: null,
        id: "row-1",
        userId: "user-1",
      },
      true,
    );
    const aliasesRaw = driveImportSkipAlertMessage(
      {
        folderId: "main",
        folderName: "Main",
        rawFolderId: "raw",
        readyFolderId: "raw",
        id: "row-1",
        userId: "user-1",
      },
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
      {
        folderId: "fid-123",
        folderName: "",
        rawFolderId: "raw",
        readyFolderId: null,
        id: "row-1",
        userId: "user-1",
      },
      true,
    );
    expect(message).toContain("fid-123");
    expect(message).not.toContain('""');
  });

  it("returns null when the folder is importable (no alert)", () => {
    expect(
      driveImportSkipAlertMessage(
        {
          folderId: "main",
          folderName: "Main",
          rawFolderId: "raw",
          readyFolderId: "ready",
          id: "row-1",
          userId: "user-1",
        },
        false,
      ),
    ).toBeNull();
  });

  // ── The exact prod-corrupt shape: NAMED, non-blank, identifies the row ────
  it("names the row id + user id for the prod-corrupt shape — NEVER a blank message", () => {
    const message = driveImportSkipAlertMessage(
      {
        folderId: "",
        folderName: "",
        rawFolderId: null,
        readyFolderId: null,
        id: "cljw8f9k30000abcd1234",
        userId: "usr_9f8e7d6c5b",
      },
      false,
    );
    expect(message).not.toBeNull();
    expect(message).not.toBe("");
    expect(message!.trim().length).toBeGreaterThan(0);
    expect(message).toContain("cljw8f9k30000abcd1234");
    expect(message).toContain("usr_9f8e7d6c5b");
    expect(message).not.toContain('""');
    expect(message).not.toContain("[]");
  });

  it("names the row id + user id for whitespace-only folderId/folderName too", () => {
    const message = driveImportSkipAlertMessage(
      {
        folderId: "   ",
        folderName: "   ",
        rawFolderId: null,
        readyFolderId: null,
        id: "row-ws",
        userId: "user-ws",
      },
      false,
    );
    expect(message).not.toBeNull();
    expect(message).toContain("row-ws");
    expect(message).toContain("user-ws");
  });
});

describe("isVaManagedDriveOwner", () => {
  // Was `isUltraCreator(plan)` — `plan === "ULTRA"` — until spec Q17 deleted the
  // tier. Same gate, re-keyed to roster MEMBERSHIP: it decides whether the
  // worker HOLDS a creator's Drive footage for an editor or lets it flow to
  // auto-publish, and "a VA is handling this creator's footage" is a roster
  // fact, not a billing one.
  it("detects a ROSTERED owner only", () => {
    expect(isVaManagedDriveOwner({ managedByVa: { id: "va-assignment-1" }, ...ENTITLED_PLAN_FIELDS })).toBe(true);
    // Every unrostered owner — including the 140 paying PRO/MAX rows — is false.
    expect(isVaManagedDriveOwner({ managedByVa: null })).toBe(false);
  });

  it("fails CLOSED on a missing row or an omitted relation", () => {
    // Unmanaged is the safe answer: a mistakenly-managed owner would have their
    // footage held forever, and a mistakenly-unmanaged one would auto-publish
    // RAW footage — so an unknown owner must never read as managed.
    expect(isVaManagedDriveOwner(null)).toBe(false);
    expect(isVaManagedDriveOwner(undefined)).toBe(false);
    expect(isVaManagedDriveOwner({})).toBe(false);
  });
});
