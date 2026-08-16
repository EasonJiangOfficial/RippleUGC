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

/** Same words the planner shows when a row has no name. Never post blank. */
export const DRIVE_CAPTION_EMPTY_FALLBACK = "New video";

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

function safeFilenameCaption(fileName: string): {
  caption: string;
  usedFallback: boolean;
} {
  const stripped = stripDriveFilenameExtension(fileName);
  if (stripped.trim().length > 0) {
    return { caption: stripped, usedFallback: false };
  }
  return { caption: DRIVE_CAPTION_EMPTY_FALLBACK, usedFallback: true };
}

export function resolveDriveAutoCaption(args: {
  mode?: string | null;
  customCaption?: string | null;
  fileName: string;
}): { caption: string; usedFallback: boolean } {
  const fromFile = safeFilenameCaption(args.fileName);
  if (normalizeDriveCaptionMode(args.mode) === DRIVE_CAPTION_MODE_CUSTOM) {
    const custom = (args.customCaption ?? "").trim();
    if (custom.length > 0) {
      return { caption: custom, usedFallback: false };
    }
    return { caption: fromFile.caption, usedFallback: true };
  }
  return fromFile;
}

/**
 * Caption written on every Drive ingest path (new row, planned-slot fill,
 * Ultra READY attach). Always calls resolveDriveAutoCaption. Custom mode
 * overwrites an existing row caption so the saved folder setting applies.
 * Filename mode keeps a non-blank planned/script caption (prefix-match
 * hashtags and Ultra script text); empty rows get the helper, never "".
 */
export function resolveDriveIngestCaption(args: {
  mode?: string | null;
  customCaption?: string | null;
  fileName: string;
  existingCaption?: string | null;
}): string {
  const resolved = resolveDriveAutoCaption({
    mode: args.mode,
    customCaption: args.customCaption,
    fileName: args.fileName,
  });
  if (normalizeDriveCaptionMode(args.mode) === DRIVE_CAPTION_MODE_CUSTOM) {
    return resolved.caption;
  }
  const existing = args.existingCaption ?? "";
  if (existing.trim().length > 0) {
    return existing;
  }
  return resolved.caption;
}
