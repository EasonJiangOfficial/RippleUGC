/**
 * Fixtures for the planner deal-groups harness (reorder + collapse).
 *
 * Owner, 2026-10-17: "I need to be able to move around the different ugc deals
 * and reorder them and collapse and extend it". Six deals, as on the owner's
 * screenshot, spread over two phases so the order shows up under both
 * headings. Shaped as GET /api/campaigns and GET /api/posts return them.
 */
const deal = (id: string, name: string, color: string) => ({
  id,
  name,
  color,
  brandId: null,
  brand: null,
  dailyVideos: 0,
  driveWatchFolder: null,
});

export const DEAL_GROUP_CAMPAIGNS = [
  deal("c-higgsfield", "Higgsfield", "#3b82f6"),
  deal("c-invo", "Invo", "#22c55e"),
  deal("c-orthagonal", "Orthagonal", "#a855f7"),
  deal("c-personal", "Personal Brand", "#f59e0b"),
  deal("c-ripple", "Ripple", "#06b6d4"),
  deal("c-tab", "Tab", "#ef4444"),
];

let n = 0;
function row(campaignId: string, creativePhase: string, description: string) {
  n += 1;
  return {
    id: `dg-${n}`,
    status: "SCHEDULED",
    creativePhase,
    editorState: "NOT_STARTED",
    description,
    scheduledAt: `2026-11-${String(10 + (n % 15)).padStart(2, "0")}T15:00:00.000Z`,
    campaignId,
    sortOrder: 10_000 - n * 10,
    video: { id: `v-${n}`, filename: "clip.mp4", thumbnailUrl: null },
    targets: [{ viewCount: null, connectedAccount: { platform: "TIKTOK" } }],
    referenceVideoType: null,
    referenceVideoId: null,
    referenceVideoSnapshot: null,
    filledFromDriveAt: null,
    reviewLink: null,
  };
}

export const DEAL_GROUP_POSTS = [
  row("c-higgsfield", "NOT_STARTED", "Higgsfield motion test — product reveal"),
  row("c-higgsfield", "NOT_STARTED", "Higgsfield: day-in-the-life edit"),
  row("c-invo", "NOT_STARTED", "Invo invoice in 30 seconds"),
  row("c-orthagonal", "NOT_STARTED", "Orthagonal desk setup tour"),
  row("c-personal", "NOT_STARTED", "Why I quit my 9-5 (part 2)"),
  row("c-personal", "NOT_STARTED", "Morning routine, honest version"),
  row("c-ripple", "NOT_STARTED", "Ripple: how I plan a week of posts"),
  row("c-tab", "NOT_STARTED", "Tab — split the bill trick"),
  row("c-higgsfield", "FILMING", "Higgsfield green-screen take"),
  row("c-ripple", "FILMING", "Ripple batch filming day"),
  row("c-tab", "FILMING", "Tab street interview"),
];

/** Personal Brand starts collapsed under Not started, as on the screenshot. */
export const DEAL_GROUP_COLLAPSED = ["brand:NOT_STARTED:c-personal"];

/**
 * `?state=add-per-deal` — the owner's 2026-10-23 board: Teamily over
 * ROW_LIMIT_PER_BRAND rows in Not started with another deal below it (each
 * group ends with its own add bar), plus a collapsed third deal.
 */
export const ADD_PER_DEAL_CAMPAIGNS = [
  deal("c-teamily", "Teamily", "#ec4899"),
  deal("c-invo", "Invo", "#22c55e"),
  deal("c-zeta", "Zeta", "#a855f7"),
];

export const ADD_PER_DEAL_POSTS = [
  ...Array.from({ length: 12 }, (_, i) =>
    row("c-teamily", "NOT_STARTED", `Teamily family vlog idea ${i + 1}`),
  ),
  row("c-zeta", "NOT_STARTED", "Zeta app walkthrough"),
  row("c-zeta", "NOT_STARTED", "Zeta: three tips in 30 seconds"),
  row("c-invo", "NOT_STARTED", "Invo invoice in 30 seconds"),
  row("c-teamily", "FILMING", "Teamily kitchen take"),
];

export const ADD_PER_DEAL_COLLAPSED = ["brand:NOT_STARTED:c-invo"];

/**
 * `?state=reorder` — the owner's 2026-10-23 screenshot: one Teamily group in
 * Not started, more rows than ROW_LIMIT_PER_BRAND, dates not chronological
 * (custom order). The harness keeps a session-storage "server" so a drop,
 * a reload and an "Add video" behave as they do against the API.
 */
export const REORDER_CAMPAIGNS = [deal("c-teamily", "Teamily", "#ec4899")];

export const REORDER_POSTS = Array.from({ length: 12 }, (_, i) => ({
  ...row("c-teamily", "NOT_STARTED", `Teamily video ${i + 1}`),
  scheduledAt: `2026-11-${String(10 + ((i * 5) % 9)).padStart(2, "0")}T${String(14 + (i % 7)).padStart(2, "0")}:00:00.000Z`,
  sortOrder: (12 - i) * 10_000,
}));
