/**
 * "Drive fills your plan" — planner row-state helpers
 * (lib/planner/drive-fill.ts).
 *
 * These drive the PostPlannerTable UI:
 *   - "Awaiting video" chip (videoless open rows) + its tooltip variant
 *   - "Filled from Drive" marker (provenance from the worker's fill path)
 *   - the active-watch-folder campaign set (chip tooltip selection)
 */
import { describe, it, expect } from "vitest";
import {
  AWAITING_VIDEO_LABEL,
  ATTACH_VIDEO_LABEL,
  FILLED_FROM_DRIVE_LABEL,
  DRIVE_FILL_HINT,
  MANUAL_FILL_HINT,
  awaitingVideoHint,
  campaignIdsWithActiveDriveFolder,
  isAwaitingVideo,
  isFilledFromDrive,
} from "@/lib/planner/drive-fill";

describe("isAwaitingVideo", () => {
  it("true for a videoless SCHEDULED row (open planned slot)", () => {
    expect(isAwaitingVideo({ status: "SCHEDULED", video: null })).toBe(true);
    expect(isAwaitingVideo({ status: "SCHEDULED" })).toBe(true);
  });

  it("false once a video is attached", () => {
    expect(isAwaitingVideo({ status: "SCHEDULED", video: { id: "v1" } })).toBe(
      false,
    );
  });

  it.each([
    "CANCELLED",
    "REJECTED",
    "PUBLISHED",
    "PUBLISHING",
    "PARTIALLY_PUBLISHED",
    "FAILED",
    "PENDING_APPROVAL",
  ])("false for a videoless %s row (decided / held)", (status) => {
    expect(isAwaitingVideo({ status, video: null })).toBe(false);
  });

  it("false for a Drive-filled row (it has a video by definition)", () => {
    expect(
      isAwaitingVideo({
        status: "SCHEDULED",
        video: { id: "v1" },
        filledFromDriveAt: "2026-06-14T12:00:00.000Z",
      }),
    ).toBe(false);
  });
});

describe("awaitingVideoHint", () => {
  it("explains the Drive auto-fill when the campaign has an active folder", () => {
    expect(awaitingVideoHint(true)).toBe(DRIVE_FILL_HINT);
    // TITLE-to-CAPTION matching: the hint tells the creator HOW the slot
    // fills (a Drive file named to match this caption), no em/en dashes.
    expect(awaitingVideoHint(true)).toBe(
      "Fills automatically when a video in your Drive folder matches this caption",
    );
    expect(awaitingVideoHint(true)).not.toMatch(/[–—]/);
  });

  it("falls back to the manual hint without an active folder", () => {
    expect(awaitingVideoHint(false)).toBe(MANUAL_FILL_HINT);
  });
});

describe("isFilledFromDrive", () => {
  it("true when the provenance marker is set", () => {
    expect(
      isFilledFromDrive({
        status: "SCHEDULED",
        video: { id: "v1" },
        filledFromDriveAt: "2026-06-14T12:00:00.000Z",
      }),
    ).toBe(true);
  });

  it("false when the marker is null or absent", () => {
    expect(
      isFilledFromDrive({ status: "SCHEDULED", filledFromDriveAt: null }),
    ).toBe(false);
    expect(isFilledFromDrive({ status: "SCHEDULED" })).toBe(false);
  });
});

describe("campaignIdsWithActiveDriveFolder", () => {
  it("includes only campaigns with an ACTIVE watch folder", () => {
    const ids = campaignIdsWithActiveDriveFolder([
      { id: "c-active", driveWatchFolder: { isActive: true } },
      { id: "c-paused", driveWatchFolder: { isActive: false } },
      { id: "c-none", driveWatchFolder: null },
      { id: "c-missing" },
    ]);
    expect(ids.has("c-active")).toBe(true);
    expect(ids.has("c-paused")).toBe(false);
    expect(ids.has("c-none")).toBe(false);
    expect(ids.has("c-missing")).toBe(false);
    expect(ids.size).toBe(1);
  });

  it("returns an empty set for no campaigns", () => {
    expect(campaignIdsWithActiveDriveFolder([]).size).toBe(0);
  });
});

describe("user-facing copy", () => {
  it("contains no em or en dashes", () => {
    for (const copy of [
      AWAITING_VIDEO_LABEL,
      ATTACH_VIDEO_LABEL,
      FILLED_FROM_DRIVE_LABEL,
      DRIVE_FILL_HINT,
      MANUAL_FILL_HINT,
    ]) {
      expect(copy).not.toMatch(/[–—]/);
    }
  });
});
