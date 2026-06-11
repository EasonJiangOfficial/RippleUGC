/**
 * Pure helpers for the planner's "Drive fills your plan" row states.
 *
 *   - "Awaiting video" chip: a real, videoless, undecided planned row. When
 *     the row's campaign has an ACTIVE Drive watch folder, the chip's tooltip
 *     explains that the slot fills automatically from Drive.
 *   - "Filled from Drive" marker: a row whose video was attached by the Drive
 *     ingest's slot-fill path (ScheduledPost.filledFromDriveAt set).
 *   - "Attach video" action: every awaiting row offers a manual attach,
 *     wired to the existing slideout upload flow (no new uploader).
 *
 * Kept out of PostPlannerTable so production code and tests call the SAME
 * logic — the established lib/planner pattern (grouping.ts, draft-row.ts).
 */

export const AWAITING_VIDEO_LABEL = "Awaiting video";
export const ATTACH_VIDEO_LABEL = "Attach video";
export const FILLED_FROM_DRIVE_LABEL = "Filled from Drive";

/** Tooltip when the campaign has an active Drive watch folder. */
export const DRIVE_FILL_HINT =
  "Fills automatically when a video in your Drive folder matches this caption";
/** Tooltip when there is no active Drive watch folder on the campaign. */
export const MANUAL_FILL_HINT = "Attach a video so this post can publish";

/**
 * Info tooltip on the planner slideout's caption field: tells Drive
 * auto-uploader users how a planned post gets filled (TITLE-to-CAPTION
 * matching in the Drive ingest, lib/drive/slot-fill.ts).
 */
export const CAPTION_DRIVE_MATCH_HINT =
  "Using the Google Drive auto uploader? Name your video file to match this caption so it fills this planned post.";

/** Minimal post shape the helpers need (subset of the planner's ApiPost). */
export interface DriveFillPostLike {
  readonly status: string;
  readonly video?: { readonly id: string } | null;
  readonly filledFromDriveAt?: string | null;
}

/**
 * True for a real, videoless planned row that is still open (undecided).
 * Mirrors the worker's plannable set: videoless rows only ever sit at
 * SCHEDULED (open) or CANCELLED (decided) — see lib/drive/slot-fill.ts.
 * Placeholder/synthetic rows are the caller's concern (they aren't posts).
 */
export function isAwaitingVideo(post: DriveFillPostLike): boolean {
  if (post.video?.id) return false;
  return post.status === "SCHEDULED";
}

/** Tooltip/subtext for the awaiting chip. */
export function awaitingVideoHint(hasActiveDriveFolder: boolean): string {
  return hasActiveDriveFolder ? DRIVE_FILL_HINT : MANUAL_FILL_HINT;
}

/** True when the Drive ingest filled this row (provenance marker present). */
export function isFilledFromDrive(post: DriveFillPostLike): boolean {
  return Boolean(post.filledFromDriveAt);
}

/** Minimal campaign shape: GET /api/campaigns now returns the folder flag. */
export interface DriveFolderCampaignLike {
  readonly id: string;
  readonly driveWatchFolder?: { readonly isActive: boolean } | null;
}

/**
 * The campaign ids that currently have an ACTIVE Drive watch folder — the
 * set the planner consults to pick the awaiting chip's tooltip. A paused
 * (isActive: false) or absent folder does not count.
 */
export function campaignIdsWithActiveDriveFolder(
  campaigns: ReadonlyArray<DriveFolderCampaignLike>,
): ReadonlySet<string> {
  const out = new Set<string>();
  for (const campaign of campaigns) {
    if (campaign.driveWatchFolder?.isActive) out.add(campaign.id);
  }
  return out;
}
