/**
 * Fixtures for the planner-row review-link harness.
 *
 * Shaped exactly as `GET /api/campaigns` and `GET /api/posts` return them, so
 * the REAL `PostPlannerTable` can be rendered against a stubbed `fetch` with no
 * database and no auth (fidelity level 3 in `e2e/visual/README.md`).
 *
 * The row set is chosen to make the judgement calls visible side by side:
 *   - an ACTIVE link on a short caption and on a long one (does the affordance
 *     survive a truncating title?),
 *   - EXPIRED and REVOKED (legible, and provably not copyable),
 *   - a row whose video was never attached (must render NOTHING), and
 *   - a row with a video whose token predates the backfill (state NONE — also
 *     renders nothing on a row).
 *
 * `dailyVideos: 0` on every campaign so the table generates no synthetic
 * placeholder slots; the screenshot is only about real rows.
 */
export const PLANNER_CAMPAIGNS = [
  {
    id: "camp-brand",
    name: "Hydrate Daily",
    color: "#3b82f6",
    brandId: "brand-1",
    brand: { id: "brand-1", brandName: "Hydrate" },
    dailyVideos: 0,
    driveWatchFolder: { isActive: true },
  },
  {
    id: "camp-own",
    name: "My own content",
    color: "#a855f7",
    brandId: null,
    brand: null,
    dailyVideos: 0,
    driveWatchFolder: null,
  },
] as const;

const ACTIVE_TOKEN = "9f2c1ad4e7b60358cc41d92fbe7a1064";
const ACTIVE_TOKEN_2 = "41d92fbe7a10649f2c1ad4e7b60358cc";

/** Far future so the affordance always reads ACTIVE, whenever this is run. */
const EXPIRES_AT = "2099-08-02T12:00:00.000Z";

function row(over: Record<string, unknown>) {
  return {
    status: "SCHEDULED",
    creativePhase: "NOT_STARTED",
    editorState: "NOT_STARTED",
    campaignId: "camp-brand",
    video: { id: "vid", filename: "clip.mp4", thumbnailUrl: null },
    targets: [
      { viewCount: null, connectedAccount: { platform: "TIKTOK" } },
      { viewCount: null, connectedAccount: { platform: "INSTAGRAM" } },
    ],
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
    id: "p-active",
    description: "Morning routine, take 3",
    scheduledAt: "2026-07-28T15:00:00.000Z",
    sortOrder: 6000,
    reviewLink: {
      state: "ACTIVE",
      url: `https://app.rippleugc.com/review/${ACTIVE_TOKEN}`,
      expiresAt: EXPIRES_AT,
    },
  }),
  row({
    id: "p-active-long",
    description:
      "Why I stopped drinking coffee before noon and what happened to my skin after four weeks",
    scheduledAt: "2026-07-28T18:00:00.000Z",
    sortOrder: 5000,
    filledFromDriveAt: "2026-07-25T09:00:00.000Z",
    reviewLink: {
      state: "ACTIVE",
      url: `https://app.rippleugc.com/review/${ACTIVE_TOKEN_2}`,
      expiresAt: EXPIRES_AT,
    },
  }),
  row({
    id: "p-expired",
    description: "Gym bag essentials",
    scheduledAt: "2026-07-27T12:00:00.000Z",
    sortOrder: 4000,
    reviewLink: { state: "EXPIRED", url: null, expiresAt: null },
  }),
  row({
    id: "p-revoked",
    description: "Sponsor cut — do not circulate",
    scheduledAt: "2026-07-26T12:00:00.000Z",
    sortOrder: 3000,
    reviewLink: { state: "REVOKED", url: null, expiresAt: null },
  }),
  row({
    id: "p-none",
    description: "Filmed before auto-minting shipped",
    scheduledAt: "2026-07-25T12:00:00.000Z",
    sortOrder: 2000,
    reviewLink: { state: "NONE", url: null, expiresAt: null },
  }),
  row({
    id: "p-no-video",
    campaignId: "camp-own",
    description: "Planned slot, nothing filmed yet",
    scheduledAt: "2026-07-29T12:00:00.000Z",
    sortOrder: 1000,
    video: null,
    targets: [],
    reviewLink: null,
  }),
];
