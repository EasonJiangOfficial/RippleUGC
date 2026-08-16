import { FileVideo, ShieldAlert } from "lucide-react";

/**
 * Setup copy for the Google Drive auto uploader (watch folder).
 *
 * THE RULE THIS MUST SAY, PLAINLY: with no planned row, the filename (minus
 * the extension) BECOMES the caption. Drive-first creators usually have no
 * planned posts, so a sentence that only explains "match a planned caption"
 * reads as irrelevant and they drop in IMG_4821.mp4. Both behaviours are
 * real (`resolveFillCaption`, lib/drive/slot-fill.ts); both must be on
 * screen. Owner: name the file the caption.
 *
 * Rendered at the TOP of Drive auto-post settings (not only in the
 * "How it works" popup) and again in that popup. Keep it free of em/en
 * dashes (user-facing copy rule).
 */

export const DRIVE_FILENAME_RULE_HEADING = "The file name is the caption";

export const DRIVE_FILENAME_RULE_LEAD =
  "Name the video file the words you want on the post. Ripple uses the file name, without the extension, as the caption.";

export const DRIVE_FILENAME_RULE_EXAMPLE_FILE = "my new coffee routine.mp4";
export const DRIVE_FILENAME_RULE_EXAMPLE_CAPTION = "my new coffee routine";

export const DRIVE_FILENAME_RULE_BAD_FILE = "IMG_4821.mp4";
export const DRIVE_FILENAME_RULE_BAD_CAPTION = "IMG_4821";

export const DRIVE_FILENAME_RULE_DEFAULT =
  "No planned post? Ripple schedules a new one and the file name becomes the caption.";

export const DRIVE_FILENAME_RULE_MATCH =
  "Already planned a post? Name the file to match that caption and the video fills it.";

/** The Google OAuth consent screen warning for unverified apps. */
export const DRIVE_CONSENT_NOTE_COPY =
  "If Google shows a screen saying the app is not verified or approved, click Advanced, then Continue to proceed. This is expected.";

export function DriveUploaderInstructions({
  showFilenameRule = true,
  showConsent = true,
}: {
  readonly showFilenameRule?: boolean;
  readonly showConsent?: boolean;
} = {}) {
  return (
    <div className="space-y-2" data-testid="drive-uploader-instructions">
      {showFilenameRule && (
        <div
          className="rounded-xl border border-[color-mix(in_srgb,var(--color-primary)_20%,transparent)] bg-[color-mix(in_srgb,var(--color-primary)_6%,transparent)] p-3 space-y-2"
          data-testid="drive-filename-caption-rule"
        >
          <div className="flex items-start gap-2">
            <FileVideo className="w-4 h-4 mt-0.5 flex-shrink-0 text-[var(--color-primary)]" />
            <div className="space-y-1.5 min-w-0">
              <p className="text-sm font-medium text-themed">
                {DRIVE_FILENAME_RULE_HEADING}
              </p>
              <p className="text-sm text-themed-muted leading-relaxed">
                {DRIVE_FILENAME_RULE_LEAD}
              </p>
              <p className="text-sm text-themed leading-relaxed">
                <span className="font-medium">{DRIVE_FILENAME_RULE_EXAMPLE_FILE}</span>
                {" becomes the caption "}
                <span className="font-medium">
                  &quot;{DRIVE_FILENAME_RULE_EXAMPLE_CAPTION}&quot;
                </span>
                .
              </p>
              <p className="text-xs text-themed-dim leading-relaxed">
                <span className="font-medium text-themed-muted">
                  {DRIVE_FILENAME_RULE_BAD_FILE}
                </span>
                {" becomes the caption "}
                <span className="font-medium text-themed-muted">
                  &quot;{DRIVE_FILENAME_RULE_BAD_CAPTION}&quot;
                </span>
                . Rename it before you drop it in.
              </p>
              <ul className="text-xs text-themed-muted leading-relaxed space-y-1 pt-0.5">
                <li>{DRIVE_FILENAME_RULE_DEFAULT}</li>
                <li>{DRIVE_FILENAME_RULE_MATCH}</li>
              </ul>
            </div>
          </div>
        </div>
      )}
      {showConsent && (
        <div className="flex items-start gap-2 p-3 rounded-xl bg-[color-mix(in_srgb,var(--color-warning)_5%,transparent)] border border-[color-mix(in_srgb,var(--color-warning)_10%,transparent)] text-xs text-themed-dim leading-relaxed">
          <ShieldAlert className="w-3.5 h-3.5 mt-0.5 flex-shrink-0 text-[var(--color-warning)]" />
          <p>{DRIVE_CONSENT_NOTE_COPY}</p>
        </div>
      )}
    </div>
  );
}
