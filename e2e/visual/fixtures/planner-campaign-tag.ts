/**
 * Fixtures for the planner-row campaign-tag harness.
 *
 * Shaped exactly as `GET /api/campaigns` and `GET /api/posts` return them, so
 * the REAL `PostPlannerTable` can be rendered against a stubbed `fetch` with
 * no database and no auth (fidelity level 3 in `e2e/visual/README.md`).
 *
 * Owner, 2026-08-12: "put back the tag of what campaign the vid belongs to".
 * Three campaigns with distinct colours + one long name (truncation check at
 * 390px), plus one row with NO campaign (must render nothing, never
 * "undefined"). `dailyVideos: 0` on every campaign so the table generates no
 * synthetic placeholder slots — the screenshot is only about real rows.
 */
export const PLANNER_CAMPAIGNS = [
  {
    id: "camp-alpha",
    name: "Summer Launch",
    color: "#3b82f6",
    brandId: null,
    brand: null,
    dailyVideos: 0,
    driveWatchFolder: null,
  },
  {
    id: "camp-beta",
    name: "Back to School Push",
    color: "#22c55e",
    brandId: null,
    brand: null,
    dailyVideos: 0,
    driveWatchFolder: null,
  },
  {
    id: "camp-gamma",
    name: "Q4 Holiday Gift Guide — Extended Cut Collaboration",
    color: "#a855f7",
    brandId: null,
    brand: null,
    dailyVideos: 0,
    driveWatchFolder: null,
  },
] as const;

function row(over: Record<string, unknown>) {
  return {
    status: "SCHEDULED",
    creativePhase: "NOT_STARTED",
    editorState: "NOT_STARTED",
    video: { id: "vid", filename: "clip.mp4", thumbnailUrl: null },
    targets: [{ viewCount: null, connectedAccount: { platform: "TIKTOK" } }],
    referenceVideoType: null,
    referenceVideoId: null,
    referenceVideoSnapshot: null,
    filledFromDriveAt: null,
    reviewLink: null,
    ...over,
  };
}

export const PLANNER_POSTS = [
  row({
    id: "p-alpha",
    campaignId: "camp-alpha",
    description: "Morning routine, take 3",
    scheduledAt: "2026-07-28T15:00:00.000Z",
    sortOrder: 4000,
  }),
  row({
    id: "p-beta",
    campaignId: "camp-beta",
    description: "Locker haul reveal",
    scheduledAt: "2026-07-28T17:00:00.000Z",
    sortOrder: 3000,
  }),
  row({
    id: "p-gamma-long-name",
    campaignId: "camp-gamma",
    description: "Unboxing the gift set — full reaction",
    scheduledAt: "2026-07-27T12:00:00.000Z",
    sortOrder: 2000,
  }),
  row({
    id: "p-no-campaign",
    campaignId: null,
    description: "Personal post, not attached to any campaign",
    scheduledAt: "2026-07-26T12:00:00.000Z",
    sortOrder: 1000,
  }),
];
