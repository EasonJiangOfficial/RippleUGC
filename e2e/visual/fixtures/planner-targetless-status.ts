/**
 * Fixtures for the task #129 "targetless row" visual harness.
 *
 * Shaped exactly as `GET /api/campaigns` and `GET /api/posts` return them, so
 * the REAL `PostPlannerTable` can be rendered against a stubbed `fetch` with
 * no database and no auth (fidelity level 3 in `e2e/visual/README.md`).
 *
 * Three rows side by side, chosen to make the judgement call visible:
 *   - a FINISHED video with zero targets (the 2026-07-30 production incident
 *     class — must read "Incomplete", never "SCHEDULED"),
 *   - a genuinely mid-pipeline row: videoless AND targetless, but a live
 *     campaignId — exactly lib/posts/ensure-daily-rows.ts's daily
 *     planner-grid slot shape (must NOT be mislabeled "Incomplete"), and
 *   - a healthy row with a target attached (the baseline "nothing changed"
 *     control).
 */
export const PLANNER_CAMPAIGNS = [
  {
    id: "camp-1",
    name: "Main Program",
    color: "#3b82f6",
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
    campaignId: null,
    video: null,
    targets: [],
    referenceVideoType: null,
    referenceVideoId: null,
    referenceVideoSnapshot: null,
    script: null,
    ultraScriptDroppedAt: null,
    filledFromDriveAt: null,
    reviewLink: null,
    ...over,
  };
}

export const PLANNER_POSTS = [
  row({
    id: "p-incomplete",
    description: "Ready to post, no destination account",
    scheduledAt: "2026-07-28T15:00:00.000Z",
    sortOrder: 3000,
    campaignId: "camp-1",
    video: { id: "vid-incomplete", filename: "clip-final.mp4", thumbnailUrl: null },
    targets: [],
  }),
  row({
    id: "p-midpipeline",
    description: "",
    scheduledAt: "2026-07-29T09:00:00.000Z",
    sortOrder: 2000,
    campaignId: "camp-1",
    video: null,
    targets: [],
  }),
  row({
    id: "p-healthy",
    description: "Morning routine, take 3",
    scheduledAt: "2026-07-28T18:00:00.000Z",
    sortOrder: 1000,
    campaignId: "camp-1",
    video: { id: "vid-healthy", filename: "clip-ready.mp4", thumbnailUrl: null },
    targets: [
      { viewCount: null, connectedAccount: { platform: "TIKTOK" } },
      { viewCount: null, connectedAccount: { platform: "INSTAGRAM" } },
    ],
  }),
];
