/**
 * Tests for pure logic extracted from components/posts/BatchDriveModal.tsx.
 *
 * BatchDriveModal is a multi-step batch-upload flow. These tests cover the
 * pure utility functions and decision logic embedded in the component:
 *
 *   - formatBytes()          – human-readable file size
 *   - toDatetimeLocal()      – convert Date → datetime-local string
 *   - shouldRenderModal()    – visibility gate (mirrors AnimatePresence + open)
 *   - buildAutoSchedules()   – auto-fill schedule entries from startDate + interval
 *   - validateSubmit()       – pre-flight validation before calling the API
 *   - buildBatchPayload()    – assembles the POST body for /api/videos/from-drive-batch
 *
 * No DOM / React rendering is required.
 */
import { describe, it, expect } from "vitest";

// ─── Types (mirrors component) ───────────────────────────────────────────────

interface DriveFile {
  readonly id: string;
  readonly name: string;
  readonly size: string; // string from API, parsed with parseInt
  readonly mimeType: string;
}

interface ScheduleEntry {
  readonly fileId: string;
  readonly scheduledAt: string; // ISO 8601
}

type TikTokPrivacyLevel =
  | "PUBLIC_TO_EVERYONE"
  | "MUTUAL_FOLLOW_FRIENDS"
  | "FOLLOWER_OF_CREATOR"
  | "SELF_ONLY";

interface TikTokSettings {
  privacyLevel: TikTokPrivacyLevel | "";
  allowComment: boolean;
  allowDuet: boolean;
  allowStitch: boolean;
  disclosureEnabled: boolean;
  isBrandOrganic: boolean;
  isBrandedContent: boolean;
}

interface SubmitValidationInput {
  selectedFileIds: Set<string>;
  campaignId: string;
  selectedAccountIds: Set<string>;
  files: DriveFile[];
  schedules: ScheduleEntry[];
}

// ─── Extracted logic (mirrors components/posts/BatchDriveModal.tsx) ──────────

function formatBytes(bytes: number): string {
  if (bytes === 0) return "0 B";
  const k = 1024;
  const sizes = ["B", "KB", "MB", "GB"];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`;
}

function toDatetimeLocal(date: Date): string {
  const pad = (n: number) => n.toString().padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function shouldRenderModal(open: boolean): boolean {
  return open === true;
}

function buildAutoSchedules(
  startDateLocal: string,
  intervalHoursStr: string,
  files: DriveFile[],
  selectedFileIds: Set<string>
): ScheduleEntry[] {
  if (!startDateLocal) return [];
  const start = new Date(startDateLocal);
  const interval = parseFloat(intervalHoursStr) || 2;
  const selectedFiles = files.filter((f) => selectedFileIds.has(f.id));
  return selectedFiles.map((f, i) => {
    const scheduled = new Date(start.getTime() + i * interval * 60 * 60 * 1000);
    return { fileId: f.id, scheduledAt: scheduled.toISOString() };
  });
}

type ValidationResult =
  | { ok: true }
  | { ok: false; message: string };

function validateSubmit(input: SubmitValidationInput): ValidationResult {
  const { selectedFileIds, campaignId, selectedAccountIds, files, schedules } = input;

  if (selectedFileIds.size === 0) {
    return { ok: false, message: "Select at least one video." };
  }
  if (!campaignId) {
    return { ok: false, message: "Select a campaign." };
  }
  if (selectedAccountIds.size === 0) {
    return { ok: false, message: "Select at least one account." };
  }

  const selectedFiles = files.filter((f) => selectedFileIds.has(f.id));
  const missingSchedule = selectedFiles.find(
    (f) => !schedules.find((s) => s.fileId === f.id)
  );
  if (missingSchedule) {
    return {
      ok: false,
      message: `Missing schedule for "${missingSchedule.name}". Use "Auto-fill schedules" or set individual times.`,
    };
  }

  return { ok: true };
}

function buildBatchPayload(
  files: DriveFile[],
  selectedFileIds: Set<string>,
  schedules: ScheduleEntry[],
  campaignId: string,
  selectedAccountIds: Set<string>
): { files: object[] } {
  const selectedFiles = files.filter((f) => selectedFileIds.has(f.id));
  return {
    files: selectedFiles.map((f) => {
      const schedule = schedules.find((s) => s.fileId === f.id)!;
      return {
        driveFileId: f.id,
        filename: f.name,
        scheduledAt: schedule.scheduledAt,
        campaignId,
        accountIds: Array.from(selectedAccountIds),
      };
    }),
  };
}

/**
 * Mirrors `isTikTokSettingsValid` in components/posts/BatchDriveModal.tsx,
 * which itself mirrors TikTokPostSettings.tsx. Compliance-critical rules:
 * privacy required, branded content not allowed with SELF_ONLY, and at least
 * one disclosure sub-option when disclosure is enabled.
 */
function isTikTokSettingsValid(s: TikTokSettings): boolean {
  if (!s.privacyLevel) return false;
  if (s.isBrandedContent && s.privacyLevel === "SELF_ONLY") return false;
  if (s.disclosureEnabled && !s.isBrandOrganic && !s.isBrandedContent) {
    return false;
  }
  return true;
}

/**
 * Mirrors the per-account TikTok wire-payload mapping in the component's
 * handleSubmit: the UI-only `disclosureEnabled` master toggle is stripped, but
 * the two persisted disclosure booleans are kept (from-drive-batch only
 * accepts isBrandOrganic / isBrandedContent).
 */
function toTikTokWire(s: TikTokSettings): Record<string, unknown> {
  const { disclosureEnabled: _drop, ...wire } = s;
  return wire;
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function makeFile(overrides: Partial<DriveFile> = {}): DriveFile {
  return {
    id: "file-1",
    name: "video.mp4",
    size: "10485760", // 10 MB
    mimeType: "video/mp4",
    ...overrides,
  };
}

// ─── formatBytes ─────────────────────────────────────────────────────────────

describe("formatBytes()", () => {
  it("returns '0 B' for 0 bytes", () => {
    expect(formatBytes(0)).toBe("0 B");
  });

  it("formats bytes (< 1 KB)", () => {
    expect(formatBytes(512)).toBe("512 B");
  });

  it("formats kilobytes", () => {
    expect(formatBytes(1024)).toBe("1 KB");
    expect(formatBytes(2048)).toBe("2 KB");
  });

  it("formats megabytes", () => {
    expect(formatBytes(1024 * 1024)).toBe("1 MB");
    expect(formatBytes(10 * 1024 * 1024)).toBe("10 MB");
  });

  it("formats gigabytes", () => {
    expect(formatBytes(1024 * 1024 * 1024)).toBe("1 GB");
  });

  it("rounds to 1 decimal place", () => {
    // 1536 bytes = 1.5 KB
    expect(formatBytes(1536)).toBe("1.5 KB");
  });

  it("handles fractional MB correctly", () => {
    // 1.5 MB
    expect(formatBytes(1024 * 1024 * 1.5)).toBe("1.5 MB");
  });
});

// ─── toDatetimeLocal ─────────────────────────────────────────────────────────

describe("toDatetimeLocal()", () => {
  it("formats a Date into datetime-local input format", () => {
    const date = new Date(2025, 5, 15, 14, 30); // local June 15, 14:30
    const result = toDatetimeLocal(date);
    expect(result).toBe("2025-06-15T14:30");
  });

  it("pads single-digit month", () => {
    const date = new Date(2025, 0, 5, 9, 5); // Jan 5, 09:05
    const result = toDatetimeLocal(date);
    expect(result).toBe("2025-01-05T09:05");
  });

  it("pads single-digit day", () => {
    const date = new Date(2025, 11, 7, 0, 0); // Dec 7, 00:00
    const result = toDatetimeLocal(date);
    expect(result).toBe("2025-12-07T00:00");
  });

  it("handles midnight (00:00)", () => {
    const date = new Date(2025, 5, 15, 0, 0);
    expect(toDatetimeLocal(date)).toBe("2025-06-15T00:00");
  });

  it("handles end of day (23:59)", () => {
    const date = new Date(2025, 5, 15, 23, 59);
    expect(toDatetimeLocal(date)).toBe("2025-06-15T23:59");
  });

  it("output matches the pattern YYYY-MM-DDTHH:MM", () => {
    const date = new Date(2025, 3, 10, 8, 45);
    expect(toDatetimeLocal(date)).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
  });
});

// ─── shouldRenderModal ───────────────────────────────────────────────────────

describe("shouldRenderModal()", () => {
  it("returns true when open is true", () => {
    expect(shouldRenderModal(true)).toBe(true);
  });

  it("returns false when open is false", () => {
    expect(shouldRenderModal(false)).toBe(false);
  });
});

// ─── buildAutoSchedules ──────────────────────────────────────────────────────

describe("buildAutoSchedules()", () => {
  const files: DriveFile[] = [
    makeFile({ id: "f1", name: "video1.mp4" }),
    makeFile({ id: "f2", name: "video2.mp4" }),
    makeFile({ id: "f3", name: "video3.mp4" }),
  ];

  it("returns empty array when startDate is empty", () => {
    const result = buildAutoSchedules("", "2", files, new Set(["f1", "f2"]));
    expect(result).toHaveLength(0);
  });

  it("schedules the first file at the exact start time", () => {
    const selectedIds = new Set(["f1", "f2"]);
    const result = buildAutoSchedules("2025-06-15T10:00", "2", files, selectedIds);
    expect(result[0].fileId).toBe("f1");
    expect(new Date(result[0].scheduledAt).toISOString()).toBe(
      new Date("2025-06-15T10:00").toISOString()
    );
  });

  it("spaces subsequent files by the interval in hours", () => {
    const selectedIds = new Set(["f1", "f2", "f3"]);
    const result = buildAutoSchedules("2025-06-15T10:00", "3", files, selectedIds);
    const t0 = new Date(result[0].scheduledAt).getTime();
    const t1 = new Date(result[1].scheduledAt).getTime();
    const t2 = new Date(result[2].scheduledAt).getTime();
    expect(t1 - t0).toBe(3 * 60 * 60 * 1000);
    expect(t2 - t0).toBe(6 * 60 * 60 * 1000);
  });

  it("defaults to 2-hour interval when intervalHours is not a number", () => {
    const selectedIds = new Set(["f1", "f2"]);
    const result = buildAutoSchedules("2025-06-15T10:00", "invalid", files, selectedIds);
    const t0 = new Date(result[0].scheduledAt).getTime();
    const t1 = new Date(result[1].scheduledAt).getTime();
    expect(t1 - t0).toBe(2 * 60 * 60 * 1000);
  });

  it("only includes selected files", () => {
    const selectedIds = new Set(["f1", "f3"]); // skip f2
    const result = buildAutoSchedules("2025-06-15T10:00", "2", files, selectedIds);
    expect(result).toHaveLength(2);
    expect(result.map((r) => r.fileId)).toEqual(["f1", "f3"]);
  });

  it("returns empty array when no files are selected", () => {
    const result = buildAutoSchedules("2025-06-15T10:00", "2", files, new Set());
    expect(result).toHaveLength(0);
  });

  it("supports fractional hour intervals (0.5 = 30 min)", () => {
    const selectedIds = new Set(["f1", "f2"]);
    const result = buildAutoSchedules("2025-06-15T10:00", "0.5", files, selectedIds);
    const t0 = new Date(result[0].scheduledAt).getTime();
    const t1 = new Date(result[1].scheduledAt).getTime();
    expect(t1 - t0).toBe(0.5 * 60 * 60 * 1000);
  });

  it("schedule entries have valid ISO scheduledAt strings", () => {
    const selectedIds = new Set(["f1"]);
    const result = buildAutoSchedules("2025-06-15T10:00", "2", files, selectedIds);
    expect(() => new Date(result[0].scheduledAt)).not.toThrow();
    expect(isNaN(new Date(result[0].scheduledAt).getTime())).toBe(false);
  });
});

// ─── validateSubmit ──────────────────────────────────────────────────────────

describe("validateSubmit()", () => {
  const baseFiles: DriveFile[] = [
    makeFile({ id: "f1", name: "video1.mp4" }),
    makeFile({ id: "f2", name: "video2.mp4" }),
  ];

  const baseSchedules: ScheduleEntry[] = [
    { fileId: "f1", scheduledAt: "2025-06-15T10:00:00.000Z" },
    { fileId: "f2", scheduledAt: "2025-06-15T12:00:00.000Z" },
  ];

  function validInput(overrides: Partial<SubmitValidationInput> = {}): SubmitValidationInput {
    return {
      selectedFileIds: new Set(["f1", "f2"]),
      campaignId: "camp-1",
      selectedAccountIds: new Set(["acc-1"]),
      files: baseFiles,
      schedules: baseSchedules,
      ...overrides,
    };
  }

  it("returns ok: true when all fields are valid", () => {
    const result = validateSubmit(validInput());
    expect(result.ok).toBe(true);
  });

  it("rejects when no files are selected", () => {
    const result = validateSubmit(validInput({ selectedFileIds: new Set() }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain("at least one video");
  });

  it("rejects when campaignId is empty string", () => {
    const result = validateSubmit(validInput({ campaignId: "" }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain("campaign");
  });

  it("rejects when no accounts are selected", () => {
    const result = validateSubmit(validInput({ selectedAccountIds: new Set() }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain("at least one account");
  });

  it("rejects when a selected file is missing a schedule", () => {
    const result = validateSubmit(
      validInput({ schedules: [{ fileId: "f1", scheduledAt: "2025-06-15T10:00:00.000Z" }] })
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.message).toContain("Missing schedule");
      expect(result.message).toContain("video2.mp4");
    }
  });

  it("missing schedule error mentions the file name", () => {
    const result = validateSubmit(
      validInput({
        files: [makeFile({ id: "f1", name: "mySpecialVideo.mp4" })],
        selectedFileIds: new Set(["f1"]),
        schedules: [], // no schedule for f1
      })
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain("mySpecialVideo.mp4");
  });

  it("accepts when only some files are selected and all have schedules", () => {
    const result = validateSubmit(
      validInput({
        selectedFileIds: new Set(["f1"]),
        schedules: [{ fileId: "f1", scheduledAt: "2025-06-15T10:00:00.000Z" }],
      })
    );
    expect(result.ok).toBe(true);
  });
});

// ─── buildBatchPayload ───────────────────────────────────────────────────────

describe("buildBatchPayload()", () => {
  const files: DriveFile[] = [
    makeFile({ id: "f1", name: "video1.mp4" }),
    makeFile({ id: "f2", name: "video2.mp4" }),
  ];
  const schedules: ScheduleEntry[] = [
    { fileId: "f1", scheduledAt: "2025-06-15T10:00:00.000Z" },
    { fileId: "f2", scheduledAt: "2025-06-15T12:00:00.000Z" },
  ];

  it("includes only selected files in the payload", () => {
    const payload = buildBatchPayload(
      files,
      new Set(["f1"]),
      schedules,
      "camp-1",
      new Set(["acc-1"])
    );
    expect(payload.files).toHaveLength(1);
  });

  it("includes all selected files when all are selected", () => {
    const payload = buildBatchPayload(
      files,
      new Set(["f1", "f2"]),
      schedules,
      "camp-1",
      new Set(["acc-1"])
    );
    expect(payload.files).toHaveLength(2);
  });

  it("each entry has driveFileId, filename, scheduledAt, campaignId, accountIds", () => {
    const payload = buildBatchPayload(
      files,
      new Set(["f1"]),
      schedules,
      "camp-1",
      new Set(["acc-1", "acc-2"])
    );
    const entry = payload.files[0] as Record<string, unknown>;
    expect(entry.driveFileId).toBe("f1");
    expect(entry.filename).toBe("video1.mp4");
    expect(entry.scheduledAt).toBe("2025-06-15T10:00:00.000Z");
    expect(entry.campaignId).toBe("camp-1");
    expect(entry.accountIds).toEqual(expect.arrayContaining(["acc-1", "acc-2"]));
  });

  it("accountIds is an array (converted from Set)", () => {
    const payload = buildBatchPayload(
      files,
      new Set(["f1"]),
      schedules,
      "camp-1",
      new Set(["acc-1", "acc-2"])
    );
    const entry = payload.files[0] as Record<string, unknown>;
    expect(Array.isArray(entry.accountIds)).toBe(true);
    expect((entry.accountIds as string[]).length).toBe(2);
  });

  it("returns empty files array when no files selected", () => {
    const payload = buildBatchPayload(files, new Set(), schedules, "camp-1", new Set(["acc-1"]));
    expect(payload.files).toHaveLength(0);
  });

  it("campaign id is propagated to every entry", () => {
    const payload = buildBatchPayload(
      files,
      new Set(["f1", "f2"]),
      schedules,
      "my-campaign",
      new Set(["acc-1"])
    );
    for (const entry of payload.files) {
      expect((entry as Record<string, unknown>).campaignId).toBe("my-campaign");
    }
  });
});

// ─── isTikTokSettingsValid (commercial-content disclosure) ───────────────────

describe("isTikTokSettingsValid()", () => {
  function base(overrides: Partial<TikTokSettings> = {}): TikTokSettings {
    return {
      privacyLevel: "PUBLIC_TO_EVERYONE",
      allowComment: true,
      allowDuet: false,
      allowStitch: false,
      disclosureEnabled: false,
      isBrandOrganic: false,
      isBrandedContent: false,
      ...overrides,
    };
  }

  it("requires a privacy level", () => {
    expect(isTikTokSettingsValid(base({ privacyLevel: "" }))).toBe(false);
  });

  it("accepts a plain public post with disclosure off", () => {
    expect(isTikTokSettingsValid(base())).toBe(true);
  });

  it("blocks branded content combined with SELF_ONLY", () => {
    expect(
      isTikTokSettingsValid(
        base({ privacyLevel: "SELF_ONLY", disclosureEnabled: true, isBrandedContent: true }),
      ),
    ).toBe(false);
  });

  it("allows branded content with a public privacy level", () => {
    expect(
      isTikTokSettingsValid(
        base({ privacyLevel: "PUBLIC_TO_EVERYONE", disclosureEnabled: true, isBrandedContent: true }),
      ),
    ).toBe(true);
  });

  it("allows SELF_ONLY when only 'Your brand' (organic) disclosure is set", () => {
    expect(
      isTikTokSettingsValid(
        base({ privacyLevel: "SELF_ONLY", disclosureEnabled: true, isBrandOrganic: true }),
      ),
    ).toBe(true);
  });

  it("requires at least one sub-option when disclosure is enabled", () => {
    expect(isTikTokSettingsValid(base({ disclosureEnabled: true }))).toBe(false);
  });

  it("accepts disclosure on with 'Your brand' selected", () => {
    expect(
      isTikTokSettingsValid(base({ disclosureEnabled: true, isBrandOrganic: true })),
    ).toBe(true);
  });

  it("accepts disclosure on with both sub-options selected", () => {
    expect(
      isTikTokSettingsValid(
        base({ disclosureEnabled: true, isBrandOrganic: true, isBrandedContent: true }),
      ),
    ).toBe(true);
  });
});

// ─── toTikTokWire (payload threading) ────────────────────────────────────────

describe("toTikTokWire()", () => {
  const settings: TikTokSettings = {
    privacyLevel: "PUBLIC_TO_EVERYONE",
    allowComment: true,
    allowDuet: false,
    allowStitch: false,
    disclosureEnabled: true,
    isBrandOrganic: false,
    isBrandedContent: true,
  };

  it("strips the UI-only disclosureEnabled master toggle", () => {
    const wire = toTikTokWire(settings);
    expect("disclosureEnabled" in wire).toBe(false);
  });

  it("threads the two persisted disclosure booleans through to the wire", () => {
    const wire = toTikTokWire(settings);
    expect(wire.isBrandOrganic).toBe(false);
    expect(wire.isBrandedContent).toBe(true);
  });

  it("keeps privacy + interaction flags", () => {
    const wire = toTikTokWire(settings);
    expect(wire.privacyLevel).toBe("PUBLIC_TO_EVERYONE");
    expect(wire.allowComment).toBe(true);
    expect(wire.allowDuet).toBe(false);
    expect(wire.allowStitch).toBe(false);
  });
});
