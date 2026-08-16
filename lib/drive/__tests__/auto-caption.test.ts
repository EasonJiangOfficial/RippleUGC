/**
 * Drive auto-poster caption setting.
 *
 * Default is filename-as-caption (the product rule that already shipped).
 * Custom mode uses one caption for every video from that folder.
 * Empty custom must never become a blank post.
 */
import { describe, it, expect } from "vitest";
import {
  DRIVE_CAPTION_MODE_CUSTOM,
  DRIVE_CAPTION_MODE_FILENAME,
  driveCustomCaptionSaveError,
  normalizeDriveCaptionMode,
  DRIVE_CAPTION_EMPTY_FALLBACK,
  resolveDriveAutoCaption,
  resolveDriveIngestCaption,
  stripDriveFilenameExtension,
} from "@/lib/drive/auto-caption";
import { UNNAMED_POST_TITLE } from "@/lib/planner/post-title";

describe("normalizeDriveCaptionMode", () => {
  it("defaults missing or unknown values to filename (existing folders)", () => {
    expect(normalizeDriveCaptionMode(undefined)).toBe(DRIVE_CAPTION_MODE_FILENAME);
    expect(normalizeDriveCaptionMode(null)).toBe(DRIVE_CAPTION_MODE_FILENAME);
    expect(normalizeDriveCaptionMode("")).toBe(DRIVE_CAPTION_MODE_FILENAME);
    expect(normalizeDriveCaptionMode("FILENAME")).toBe(DRIVE_CAPTION_MODE_FILENAME);
    expect(normalizeDriveCaptionMode("something-else")).toBe(
      DRIVE_CAPTION_MODE_FILENAME,
    );
  });

  it("keeps custom when that is the stored mode", () => {
    expect(normalizeDriveCaptionMode(DRIVE_CAPTION_MODE_CUSTOM)).toBe(
      DRIVE_CAPTION_MODE_CUSTOM,
    );
  });
});

describe("stripDriveFilenameExtension", () => {
  it("strips the extension the same way the worker already does", () => {
    expect(stripDriveFilenameExtension("my new coffee routine.mp4")).toBe(
      "my new coffee routine",
    );
    expect(stripDriveFilenameExtension("clip.MOV")).toBe("clip");
    expect(stripDriveFilenameExtension("no-ext")).toBe("no-ext");
  });
});

describe("resolveDriveAutoCaption", () => {
  it("uses the file name (no extension) when mode is filename", () => {
    expect(
      resolveDriveAutoCaption({
        mode: DRIVE_CAPTION_MODE_FILENAME,
        customCaption: "ignored",
        fileName: "summer haul.mp4",
      }),
    ).toEqual({ caption: "summer haul", usedFallback: false });
  });

  it("uses the file name when the new field is missing (existing rows)", () => {
    expect(
      resolveDriveAutoCaption({
        fileName: "IMG_4821.mp4",
      }),
    ).toEqual({ caption: "IMG_4821", usedFallback: false });
  });

  it("uses the custom caption for every file when mode is custom", () => {
    const first = resolveDriveAutoCaption({
      mode: DRIVE_CAPTION_MODE_CUSTOM,
      customCaption: "Link in bio",
      fileName: "take-1.mp4",
    });
    const second = resolveDriveAutoCaption({
      mode: DRIVE_CAPTION_MODE_CUSTOM,
      customCaption: "Link in bio",
      fileName: "take-2.mov",
    });
    expect(first).toEqual({ caption: "Link in bio", usedFallback: false });
    expect(second).toEqual({ caption: "Link in bio", usedFallback: false });
  });

  it("does not silently post a blank caption when custom is empty", () => {
    expect(
      resolveDriveAutoCaption({
        mode: DRIVE_CAPTION_MODE_CUSTOM,
        customCaption: "",
        fileName: "keep-the-name.mp4",
      }),
    ).toEqual({ caption: "keep-the-name", usedFallback: true });
    expect(
      resolveDriveAutoCaption({
        mode: DRIVE_CAPTION_MODE_CUSTOM,
        customCaption: "   \n  ",
        fileName: "keep-the-name.mp4",
      }),
    ).toEqual({ caption: "keep-the-name", usedFallback: true });
    expect(
      resolveDriveAutoCaption({
        mode: DRIVE_CAPTION_MODE_CUSTOM,
        customCaption: null,
        fileName: "keep-the-name.mp4",
      }).caption,
    ).not.toBe("");
  });

  it("never posts a blank caption for an extension-only or whitespace name", () => {
    expect(DRIVE_CAPTION_EMPTY_FALLBACK).toBe(UNNAMED_POST_TITLE);
    expect(DRIVE_CAPTION_EMPTY_FALLBACK.trim().length).toBeGreaterThan(0);
    for (const fileName of [".mp4", "   .mp4", "   ", "\t.MOV"]) {
      const filenameMode = resolveDriveAutoCaption({ fileName });
      expect(filenameMode.caption, fileName).toBe(DRIVE_CAPTION_EMPTY_FALLBACK);
      expect(filenameMode.usedFallback).toBe(true);
      const customEmpty = resolveDriveAutoCaption({
        mode: DRIVE_CAPTION_MODE_CUSTOM,
        customCaption: "  ",
        fileName,
      });
      expect(customEmpty.caption, fileName).toBe(DRIVE_CAPTION_EMPTY_FALLBACK);
      expect(customEmpty.caption).not.toBe("");
    }
  });
});

describe("resolveDriveIngestCaption", () => {
  it("custom mode overwrites a planned or script caption", () => {
    expect(
      resolveDriveIngestCaption({
        mode: DRIVE_CAPTION_MODE_CUSTOM,
        customCaption: "Same caption for all",
        fileName: "Video A.mp4",
        existingCaption: "Video A",
      }),
    ).toBe("Same caption for all");
  });

  it("filename mode keeps a non-blank planned caption", () => {
    expect(
      resolveDriveIngestCaption({
        mode: DRIVE_CAPTION_MODE_FILENAME,
        fileName: "planned hook line.mp4",
        existingCaption: "Planned hook line #fyp #ugc",
      }),
    ).toBe("Planned hook line #fyp #ugc");
  });

  it("filename mode uses the helper when the existing caption is blank", () => {
    expect(
      resolveDriveIngestCaption({
        fileName: ".mp4",
        existingCaption: "   ",
      }),
    ).toBe(DRIVE_CAPTION_EMPTY_FALLBACK);
  });
});

describe("driveCustomCaptionSaveError", () => {
  it("allows filename mode with no custom text", () => {
    expect(driveCustomCaptionSaveError(DRIVE_CAPTION_MODE_FILENAME, "")).toBeNull();
    expect(driveCustomCaptionSaveError(undefined, null)).toBeNull();
  });

  it("refuses custom mode with an empty caption", () => {
    expect(driveCustomCaptionSaveError(DRIVE_CAPTION_MODE_CUSTOM, "")).toMatch(
      /type the caption/i,
    );
    expect(driveCustomCaptionSaveError(DRIVE_CAPTION_MODE_CUSTOM, "   ")).toMatch(
      /type the caption/i,
    );
  });

  it("allows custom mode once a caption is typed", () => {
    expect(
      driveCustomCaptionSaveError(DRIVE_CAPTION_MODE_CUSTOM, "Same caption"),
    ).toBeNull();
  });
});
