/**
 * Fixtures for the boosted-vs-normal differentiation harness.
 *
 * Owner, 2026-08-14: *"with boosted posts and campaigns make sure that the
 * planner slideout and other surfaces that share the normal post thing are
 * differentiated"* — so every fixture below comes in a BOOSTED and a NORMAL
 * flavour, and the harness renders them SIDE BY SIDE. A mark that only looks
 * obvious in isolation is exactly the failure mode being checked for.
 *
 * Shaped exactly as the real endpoints return them (`GET /api/campaigns`,
 * `GET /api/posts`, `GET /api/campaigns/:id/boost`), so the REAL components
 * are rendered against a stubbed `fetch` — no database, no auth.
 */

export const BOOSTED_CAMPAIGN_ID = "camp-boosted";
export const NORMAL_CAMPAIGN_ID = "camp-normal";

/** `GET /api/campaigns` — the planner/composer payload. */
export const HARNESS_CAMPAIGNS = [
  {
    id: BOOSTED_CAMPAIGN_ID,
    name: "Sleep Gummies",
    color: "#3b82f6",
    brandId: null,
    brand: null,
    dailyVideos: 0,
    driveWatchFolder: null,
    fulfilment: "BOOSTED" as const,
    defaultHashtags: null,
    connectedAccounts: [
      {
        id: "acc-boosted",
        platform: "INSTAGRAM",
        username: "sleepgummies",
        tokenExpiresAt: null,
        provider: "POST_FOR_ME",
      },
    ],
    requiredPlatforms: [],
    _count: { scheduledPosts: 12 },
    createdAt: "2026-06-01T00:00:00.000Z",
    description: "Nightly routine clips for the gummies launch.",
    logoUrl: null,
  },
  {
    id: NORMAL_CAMPAIGN_ID,
    name: "Desk Setup Tips",
    color: "#a855f7",
    brandId: null,
    brand: null,
    dailyVideos: 0,
    driveWatchFolder: null,
    fulfilment: "NORMAL" as const,
    defaultHashtags: null,
    connectedAccounts: [
      {
        id: "acc-normal",
        platform: "TIKTOK",
        username: "deskdaily",
        tokenExpiresAt: null,
        provider: "POST_FOR_ME",
      },
    ],
    requiredPlatforms: [],
    _count: { scheduledPosts: 8 },
    createdAt: "2026-06-04T00:00:00.000Z",
    description: "Weekly desk tours and cable-management clips.",
    logoUrl: null,
  },
  {
    /** Long name + boosted: the 390px truncation check. A badge that wraps or
     *  gets clipped away at mobile width has stopped differentiating anything. */
    id: "camp-boosted-long",
    name: "Q4 Holiday Gift Guide — Extended Cut Collaboration",
    color: "#22c55e",
    brandId: null,
    brand: null,
    dailyVideos: 0,
    driveWatchFolder: null,
    fulfilment: "BOOSTED" as const,
    defaultHashtags: null,
    connectedAccounts: [
      {
        id: "acc-long",
        platform: "TIKTOK",
        username: "giftguide",
        tokenExpiresAt: null,
        provider: "POST_FOR_ME",
      },
    ],
    requiredPlatforms: [],
    _count: { scheduledPosts: 3 },
    createdAt: "2026-06-08T00:00:00.000Z",
    description: null,
    logoUrl: null,
  },
];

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

/** `GET /api/posts` — three rows, alternating rails so the pair is adjacent. */
export const HARNESS_POSTS = [
  row({
    id: "post-boosted",
    description: "Night routine, take 3",
    scheduledAt: "2026-08-20T15:00:00.000Z",
    campaignId: BOOSTED_CAMPAIGN_ID,
  }),
  row({
    id: "post-normal",
    description: "Cable management in 30 seconds",
    scheduledAt: "2026-08-20T17:00:00.000Z",
    campaignId: NORMAL_CAMPAIGN_ID,
  }),
  row({
    id: "post-boosted-long",
    description: "Gift guide part one",
    scheduledAt: "2026-08-20T19:00:00.000Z",
    campaignId: "camp-boosted-long",
  }),
];

/** `GET /api/campaigns/:id/boost` — the BoostCampaignPanel preview wire. */
export function boostPreview(over: Record<string, unknown> = {}) {
  return {
    available: true,
    eligible: true,
    campaignId: BOOSTED_CAMPAIGN_ID,
    boosted: false,
    boostedAt: null,
    activeCount: 0,
    entitledCount: 1,
    remainingIncluded: 1,
    chargeCredits: 0,
    recurringCredits: 50,
    cycleKey: "2026-08",
    nextChargeAt: "2026-09-14T00:00:00.000Z",
    balanceCredits: 120,
    shortfallCredits: 0,
    blockedReason: null,
    ...over,
  };
}
