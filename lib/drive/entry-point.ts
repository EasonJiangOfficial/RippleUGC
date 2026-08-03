/**
 * The Auto Poster's Google-Drive entry point — what the header button SAYS.
 *
 * Owner 2026-08-02: *"add an option to edit or setup google drive autoposting"*.
 * The Drive watch-folder configuration moved into
 * `components/posts/DriveAutoPostSettings.tsx`, inside the accounts modal,
 * behind a collapsed "Posting source" row (auto-poster redesign §8.2/§8.4).
 * That was the right home for an ops feature, but it left NO signpost on the
 * page itself, so a creator who had already set a folder up could not find it
 * again and one who had not did not know it existed.
 *
 * The one thing this must not do is lie. A single fixed label is wrong in one
 * of its two states: "Set up" on an account that is already watching a folder
 * reads as "you have nothing", and "Edit" on an account with no folder promises
 * a configuration that isn't there. So the label is DERIVED, and the derivation
 * lives here — pure, so the four states are testable without a browser.
 *
 * Four states, not two:
 *   - `unknown`  — campaigns haven't loaded, or the fetch FAILED. Neither
 *                  "Set up" nor "Edit" is knowable, so the button says neither.
 *                  (`/api/campaigns` failing already has a visible retry banner
 *                  on the page; this must not contradict it by asserting the
 *                  creator has no folder.)
 *   - `none`     — loaded, and no campaign has a watch folder → "Set up".
 *   - `watching` — at least one folder is ACTIVE → "Edit", naming the folder.
 *   - `paused`   — folders exist but every one is inactive → "Edit", and it
 *                  says "paused", because a folder that exists but is not
 *                  importing is exactly the state a creator would otherwise
 *                  misread as working.
 */

export type DriveEntryState = "unknown" | "none" | "watching" | "paused";

/** The slice of `GET /api/campaigns` this reads. Nothing else is needed. */
export interface DriveEntryCampaign {
  readonly driveWatchFolder?: {
    readonly isActive: boolean;
    /** Present since the route began selecting it; older payloads may omit it. */
    readonly folderName?: string | null;
  } | null;
}

export interface DriveEntryPointView {
  readonly state: DriveEntryState;
  /** Primary label on the button. */
  readonly label: string;
  /** Muted secondary text — which folder, or how many. Null when there is none. */
  readonly detail: string | null;
  /** Full accessible name. Never says "Edit" for a folder that doesn't exist. */
  readonly ariaLabel: string;
  /** How many campaigns carry a watch folder at all (active or not). */
  readonly folderCount: number;
}

/** A folder with no usable name still has to be countable, never blank. */
function nameOrFallback(name: string | null | undefined): string {
  const trimmed = typeof name === "string" ? name.trim() : "";
  return trimmed.length > 0 ? trimmed : "1 folder";
}

export function deriveDriveEntryPoint(
  campaigns: readonly DriveEntryCampaign[],
  opts: { readonly loaded: boolean; readonly failed: boolean },
): DriveEntryPointView {
  if (!opts.loaded || opts.failed) {
    return {
      state: "unknown",
      label: "Drive posting",
      detail: null,
      ariaLabel: "Google Drive auto-posting settings",
      folderCount: 0,
    };
  }

  const folders = campaigns
    .map((c) => c.driveWatchFolder)
    .filter((f): f is NonNullable<DriveEntryCampaign["driveWatchFolder"]> =>
      Boolean(f),
    );

  if (folders.length === 0) {
    return {
      state: "none",
      label: "Set up Drive",
      detail: null,
      ariaLabel: "Set up Google Drive auto-posting",
      folderCount: 0,
    };
  }

  const active = folders.filter((f) => f.isActive);

  if (active.length === 0) {
    const detail =
      folders.length === 1
        ? `${nameOrFallback(folders[0].folderName)} · paused`
        : `${folders.length} folders · paused`;
    const which =
      folders.length === 1
        ? nameOrFallback(folders[0].folderName)
        : `${folders.length} folders`;
    return {
      state: "paused",
      label: "Edit Drive",
      detail,
      ariaLabel: `Edit Google Drive auto-posting — ${which}, paused`,
      folderCount: folders.length,
    };
  }

  const detail =
    active.length === 1
      ? nameOrFallback(active[0].folderName)
      : `${active.length} folders`;
  return {
    state: "watching",
    label: "Edit Drive",
    detail,
    ariaLabel: `Edit Google Drive auto-posting — watching ${detail}`,
    folderCount: folders.length,
  };
}
