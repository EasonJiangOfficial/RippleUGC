/**
 * Caption used when the Google Drive auto-poster creates a new post.
 *
 * Default (and the rule for existing folders that have no stored mode):
 * the file name, without the extension. Custom mode uses one caption for
 * every video from that folder. Empty custom never becomes a blank post:
 * save refuses it, and ingest falls back to the file name.
 */

export const DRIVE_CAPTION_MODE_FILENAME = "filename" as const;
export const DRIVE_CAPTION_MODE_CUSTOM = "custom" as const;

export type DriveCaptionMode =
  | typeof DRIVE_CAPTION_MODE_FILENAME
  | typeof DRIVE_CAPTION_MODE_CUSTOM;

export const DRIVE_CAPTION_MAX_LENGTH = 2200;

export const DRIVE_CAPTION_FILENAME_LABEL = "Use file name as caption";
export const DRIVE_CAPTION_FILENAME_HELP =
  "Name the video file the words you want on the post. Ripple uses the file name, without the extension, as the caption.";
export const DRIVE_CAPTION_FILENAME_EXAMPLE =
  "my new coffee routine.mp4 becomes the caption \"my new coffee routine\".";

export const DRIVE_CAPTION_CUSTOM_LABEL = "Use one caption for every video";
export const DRIVE_CAPTION_CUSTOM_HELP =
  "Every new video from this folder gets this caption. Type something before you save.";

export const DRIVE_CAPTION_CUSTOM_EMPTY_ERROR =
  "Type the caption you want on every video. You cannot save this choice empty.";

export function normalizeDriveCaptionMode(
  mode: string | null | undefined,
): DriveCaptionMode {
  return mode === DRIVE_CAPTION_MODE_CUSTOM
    ? DRIVE_CAPTION_MODE_CUSTOM
    : DRIVE_CAPTION_MODE_FILENAME;
}

/** Same strip the Drive watcher already used: drop the last `.ext`. */
export function stripDriveFilenameExtension(fileName: string): string {
  return fileName.replace(/\.[^/.]+$/, "");
}

export function driveCustomCaptionSaveError(
  mode: string | null | undefined,
  customCaption: string | null | undefined,
): string | null {
  if (normalizeDriveCaptionMode(mode) !== DRIVE_CAPTION_MODE_CUSTOM) {
    return null;
  }
  if ((customCaption ?? "").trim().length === 0) {
    return DRIVE_CAPTION_CUSTOM_EMPTY_ERROR;
  }
  return null;
}

export function resolveDriveAutoCaption(args: {
  mode?: string | null;
  customCaption?: string | null;
  fileName: string;
}): { caption: string; usedFallback: boolean } {
  const filenameCaption = stripDriveFilenameExtension(args.fileName);
  if (normalizeDriveCaptionMode(args.mode) === DRIVE_CAPTION_MODE_CUSTOM) {
    const custom = (args.customCaption ?? "").trim();
    if (custom.length > 0) {
      return { caption: custom, usedFallback: false };
    }
    return { caption: filenameCaption, usedFallback: true };
  }
  return { caption: filenameCaption, usedFallback: false };
}
