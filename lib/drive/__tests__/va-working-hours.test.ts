import { describe, it, expect } from "vitest";
import {
  DEFAULT_VA_TIMEZONE,
  DEFAULT_VA_WORKING_HOURS,
  isUltraCreator,
  resolveDriveImportFolderId,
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

describe("resolveDriveImportFolderId", () => {
  const folder = {
    folderId: "legacy-folder",
    readyFolderId: "ready-folder",
  };

  it("ULTRA watches readyFolderId", () => {
    expect(resolveDriveImportFolderId(folder, true)).toBe("ready-folder");
  });

  it("ULTRA with no readyFolderId FAILS CLOSED (null = skip import, never the legacy folder)", () => {
    // Inc 8: the legacy single folder may be the RAW inbox for Ultra — falling
    // back to it violated the never-import-raw rule. The worker treats null as
    // "skip this folder + record a DRIVE_READY_FOLDER_MISSING alert".
    expect(
      resolveDriveImportFolderId({ ...folder, readyFolderId: null }, true),
    ).toBeNull();
  });

  it("non-ULTRA honors a configured readyFolderId (opt-in two-folder flow)", () => {
    expect(resolveDriveImportFolderId(folder, false)).toBe("ready-folder");
  });

  it("non-ULTRA with no readyFolderId watches folderId (the default)", () => {
    expect(
      resolveDriveImportFolderId({ ...folder, readyFolderId: null }, false),
    ).toBe("legacy-folder");
  });
});

describe("isUltraCreator", () => {
  it("detects ULTRA plan only", () => {
    expect(isUltraCreator("ULTRA")).toBe(true);
    expect(isUltraCreator("MAX")).toBe(false);
    expect(isUltraCreator("ADMIN")).toBe(false);
  });
});
