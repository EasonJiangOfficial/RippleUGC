import { Info, ShieldAlert } from "lucide-react";

/**
 * Setup copy for the Google Drive auto uploader (watch folder). Rendered in
 * the Drive Auto-Post setup card and the "How it works" modal on
 * app/posts/create. Keep it free of em/en dashes (user-facing copy rule).
 */

/** How a Drive file gets matched to a planned post, and how Drive-first rows get their caption. */
export const DRIVE_MATCH_RULE_COPY =
  "Name your video file to match the caption of the planned post you want it to fill. Files that do not match a planned post are scheduled as new posts, and the filename (without the extension) becomes the caption.";

/** The Google OAuth consent screen warning for unverified apps. */
export const DRIVE_CONSENT_NOTE_COPY =
  "If Google shows a screen saying the app is not verified or approved, click Advanced, then Continue to proceed. This is expected.";

export function DriveUploaderInstructions() {
  return (
    <div className="space-y-2" data-testid="drive-uploader-instructions">
      <div className="flex items-start gap-2 p-3 rounded-xl bg-[color-mix(in_srgb,var(--color-primary)_5%,transparent)] border border-[color-mix(in_srgb,var(--color-primary)_10%,transparent)] text-xs text-themed-dim leading-relaxed">
        <Info className="w-3.5 h-3.5 mt-0.5 flex-shrink-0 text-[var(--color-primary)]" />
        <p>{DRIVE_MATCH_RULE_COPY}</p>
      </div>
      <div className="flex items-start gap-2 p-3 rounded-xl bg-[color-mix(in_srgb,var(--color-warning)_5%,transparent)] border border-[color-mix(in_srgb,var(--color-warning)_10%,transparent)] text-xs text-themed-dim leading-relaxed">
        <ShieldAlert className="w-3.5 h-3.5 mt-0.5 flex-shrink-0 text-[var(--color-warning)]" />
        <p>{DRIVE_CONSENT_NOTE_COPY}</p>
      </div>
    </div>
  );
}
