/**
 * Fixtures for the Auto Poster visual harness.
 *
 * Plain objects shaped like the real API responses — never a live query. Two
 * worlds are modelled, because the redesign's empty states are SITUATIONAL and
 * a screenshot of one proves nothing about the other:
 *
 *   - `POPULATED` — a set-up creator with campaigns, live accounts and a
 *     planner spread across every date section including a big Posted archive.
 *   - `FIRST_RUN` — nothing connected at all.
 *   - `EMPTY_QUEUE` — set up, but zero posts.
 */

export interface HarnessWorld {
  readonly campaigns: unknown[];
  readonly posts: unknown[];
  readonly plan: unknown;
  readonly trending: unknown[];
  /**
   * `/api/accounts` (USER-scoped), when it must differ from the accounts
   * reachable through `campaigns[].connectedAccounts`.
   *
   * Only the no-campaign world needs this, and it needs it structurally: the
   * page's first-run gate reads THIS list, so a creator who connected an
   * account through the accounts modal (which writes no campaignId) has an
   * account and no campaign — the exact situation the composer's campaign
   * step has to survive without becoming a dead end.
   */
  readonly accounts?: unknown[];
  /**
   * `GET /api/finances` for the planner's earnings calendar. Present ⇒ the
   * harness also answers `/api/creator/finances-access` with `{ open: true }`;
   * absent ⇒ the calendar stays unmounted, exactly as for a user the Finances
   * guard refuses, so the other worlds' captures are unchanged.
   */
  readonly finances?: unknown | ((url: string) => unknown);
}

const NOW = Date.now();
const hours = (n: number) => new Date(NOW + n * 3_600_000).toISOString();

const ACCOUNTS = [
  {
    id: "acc-tiktok",
    platform: "TIKTOK",
    username: "sunnyhaul",
    tokenExpiresAt: null,
    provider: "POST_FOR_ME",
  },
  {
    id: "acc-ig",
    platform: "INSTAGRAM",
    username: "sunny.haul",
    tokenExpiresAt: null,
    provider: "POST_FOR_ME",
  },
  {
    id: "acc-yt",
    platform: "YOUTUBE",
    username: "SunnyHaul",
    tokenExpiresAt: null,
    provider: "YOUTUBE_DIRECT",
  },
];

const CAMPAIGNS = [
  {
    id: "camp-glow",
    name: "Glow Skincare",
    color: "#8b5cf6",
    dailyVideos: 2,
    defaultHashtags: "#glowskincare #grwm",
    connectedAccounts: ACCOUNTS,
    requiredPlatforms: ["TIKTOK"],
    brandId: "brand-glow",
    brand: { id: "brand-glow", brandName: "Glow", orgType: "BRAND" },
    // No watch folder anywhere in this world. `driveWatching` below is the
    // other half of the pair — it flips this to an ACTIVE folder so the
    // planner's "Awaiting video" chip has both states covered.
    driveWatchFolder: null,
  },
  {
    id: "camp-north",
    name: "Northbound Coffee",
    color: "#0ea5e9",
    dailyVideos: 1,
    defaultHashtags: "#northbound",
    connectedAccounts: [ACCOUNTS[0]],
    requiredPlatforms: [],
    brandId: "brand-north",
    brand: { id: "brand-north", brandName: "Northbound", orgType: "BRAND" },
    driveWatchFolder: null,
  },
];

/**
 * The same two campaigns, but one is ACTIVELY watching a Drive folder.
 *
 * `folderName` no longer leaves the server on `GET /api/campaigns`
 * (`app/api/campaigns/route.ts` — the field only ever fed the header Drive
 * button's label, which D13 deleted). Only `isActive` is real: it drives the
 * planner's "Awaiting video — fills from Drive" chip, which this world
 * exists to exercise.
 */
const CAMPAIGNS_WITH_DRIVE = [
  {
    ...CAMPAIGNS[0],
    driveWatchFolder: { isActive: true },
  },
  CAMPAIGNS[1],
];

function post(
  id: string,
  over: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id,
    status: "SCHEDULED",
    creativePhase: "NOT_STARTED",
    editorState: "NOT_STARTED",
    description: null,
    scheduledAt: hours(6),
    campaignId: "camp-glow",
    video: null,
    targets: [],
    sortOrder: 1000,
    reviewLink: null,
    ...over,
  };
}

const POSTS = [
  post("p-1", {
    description: "GRWM hook test — the 3-second cut",
    scheduledAt: hours(5),
    creativePhase: "NOT_STARTED",
    sortOrder: 5000,
    targets: [{ viewCount: null, connectedAccount: { platform: "TIKTOK" } }],
  }),
  post("p-2", {
    description: "unboxing v2",
    scheduledAt: hours(26),
    creativePhase: "FILMING",
    sortOrder: 4000,
    video: { id: "v-2", filename: "unboxing-v2.mp4", thumbnailUrl: null },
    targets: [
      { viewCount: null, connectedAccount: { platform: "TIKTOK" } },
      { viewCount: null, connectedAccount: { platform: "INSTAGRAM" } },
    ],
  }),
  // No caption, no reference — this row exists to prove "(untitled)" is gone:
  // it must render its FILENAME.
  post("p-3", {
    description: "",
    scheduledAt: hours(30),
    creativePhase: "EDITING",
    sortOrder: 3000,
    campaignId: "camp-north",
    video: { id: "v-3", filename: "cold-brew_pour-shot.mp4", thumbnailUrl: null },
  }),
  post("p-4", {
    description: "storytime draft",
    scheduledAt: hours(74),
    creativePhase: "NOT_STARTED",
    sortOrder: 2000,
  }),
  post("p-5", {
    description: "second latte pour",
    scheduledAt: hours(120),
    creativePhase: "FEEDBACK",
    campaignId: "camp-north",
    sortOrder: 1500,
  }),
  post("p-6", {
    description: "december planning teaser",
    scheduledAt: hours(24 * 40),
    sortOrder: 1200,
  }),
  ...Array.from({ length: 12 }, (_, i) =>
    post(`p-posted-${i}`, {
      description: `published clip ${i + 1}`,
      status: "PUBLISHED",
      creativePhase: "POSTED",
      scheduledAt: hours(-24 * (i + 1)),
      sortOrder: 900 - i,
      video: { id: `v-posted-${i}`, filename: `clip-${i}.mp4`, thumbnailUrl: null },
      targets: [{ viewCount: 12_400, connectedAccount: { platform: "TIKTOK" } }],
    }),
  ),
];

const PLAN_UNLIMITED = {
  isPro: true,
  trial: { isTrialing: false },
  uploads: { used: 3, limit: null, unlimited: true },
};

const TRENDING = [
  { id: "t-1", caption: "The 3-second hook", creatorHandle: "hooklab", thumbnailUrl: null, source: "TREND" },
  { id: "t-2", caption: "POV skincare", creatorHandle: "skinpov", thumbnailUrl: null, source: "TREND" },
  { id: "t-3", caption: "Coffee ASMR", creatorHandle: "brewasmr", thumbnailUrl: null, source: "PUBLIC_CREATOR" },
  { id: "t-4", caption: "Get ready with me", creatorHandle: "grwmdaily", thumbnailUrl: null, source: "TREND" },
];

export const POPULATED: HarnessWorld = {
  campaigns: CAMPAIGNS,
  posts: POSTS,
  plan: PLAN_UNLIMITED,
  trending: TRENDING,
};

/** No campaigns, therefore no accounts → the first-run checklist. */
export const FIRST_RUN: HarnessWorld = {
  campaigns: [],
  posts: [],
  plan: PLAN_UNLIMITED,
  trending: TRENDING,
};

/** Set up, but nothing planned → the trending-inspiration strip. */
export const EMPTY_QUEUE: HarnessWorld = {
  campaigns: CAMPAIGNS,
  posts: [],
  plan: PLAN_UNLIMITED,
  trending: TRENDING,
};

/**
 * Exactly ONE campaign → the composer must NOT ask which one (owner,
 * 2026-08-02: a mandatory first step offering a single option is friction).
 * The campaign step is dropped and auto-applied instead, so this world is the
 * evidence that the shortened flow still renders correctly — 4 dots, not 5.
 */
export const ONE_CAMPAIGN: HarnessWorld = {
  campaigns: [CAMPAIGNS[0]],
  posts: POSTS,
  plan: PLAN_UNLIMITED,
  trending: TRENDING,
};

/**
 * An account but NO campaign — reachable in production, because connecting
 * through the accounts modal writes no campaignId. A mandatory first step with
 * nothing in it would be a dead end, so the step is dropped here too and the
 * platforms step is what explains the fix.
 */
export const NO_CAMPAIGNS: HarnessWorld = {
  campaigns: [],
  posts: POSTS,
  plan: PLAN_UNLIMITED,
  trending: TRENDING,
  accounts: [ACCOUNTS[0]],
};

/**
 * Set up, planned, AND already watching a Google Drive folder (PRD §4-rev
 * D11; the folder-name-in-a-header-button half of D11 was reversed by D13 —
 * see `CAMPAIGNS_WITH_DRIVE` above). Everything else matches `populated`.
 */
export const DRIVE_WATCHING: HarnessWorld = {
  campaigns: CAMPAIGNS_WITH_DRIVE,
  posts: POSTS,
  plan: PLAN_UNLIMITED,
  trending: TRENDING,
};

/**
 * ⛳ A BOOSTED UGC DEAL, so the composer's PER-POST RAIL TOGGLE renders at all
 * (owner, 2026-08-29: *"have the boosted and normal toggle on the posting and
 * planning flow"*). Every other world here is a NORMAL deal, where the correct
 * render is NO toggle — which is exactly the shot that proves nothing about the
 * control existing. ONE campaign, so the composer skips its campaign step and
 * the rail control is reachable in two clicks.
 */
export const BOOSTED_DEAL: HarnessWorld = {
  campaigns: [
    {
      ...CAMPAIGNS[0],
      fulfilment: "BOOSTED" as const,
      // ONE Instagram account and no required platform: the TikTok/YouTube
      // compliance panels block Continue until they are answered, and this
      // world exists to reach the LAST step, not to re-cover those gates.
      connectedAccounts: ACCOUNTS.filter((a) => a.platform === "INSTAGRAM"),
      requiredPlatforms: [] as string[],
    },
  ],
  posts: POSTS,
  plan: PLAN_UNLIMITED,
  trending: TRENDING,
};

/**
 * The SAME world on a NORMAL deal: no toggle at all, and the warm-up guidance
 * on its own. Paired with `boostedDeal` because "renders nothing" is only
 * evidence next to a capture where the control does render.
 */
export const NORMAL_DEAL: HarnessWorld = {
  ...BOOSTED_DEAL,
  campaigns: BOOSTED_DEAL.campaigns.map((c) => ({
    ...(c as Record<string, unknown>),
    fulfilment: "NORMAL" as const,
  })),
};

// Provider-backed targets exercise actual returned times and derived Facebook
// presentation without fetching or submitting anything to a live provider.
const PROVIDER_ACCOUNTS = ACCOUNTS.map(account => ({
  ...account, id: `boosted-${account.id}`, provider: "PARTNER",
  swelloTikTokDefaultsAvailable: account.platform === "TIKTOK",
  swelloYouTubeDefaultsAvailable: account.platform === "YOUTUBE",
  swelloInstagramAvailable: account.platform === "INSTAGRAM",
  swelloFacebookCrosspostAvailable: account.platform === "INSTAGRAM",
  boostedFacebookCrosspost: account.platform === "INSTAGRAM",
}));
export const BOOSTED_PROVIDER: HarnessWorld = {
  ...BOOSTED_DEAL,
  campaigns: [{ ...CAMPAIGNS[0], fulfilment: "BOOSTED", requiredPlatforms: [], connectedAccounts: [...ACCOUNTS, ...PROVIDER_ACCOUNTS] }],
  posts: [post("provider-scheduled", {
    description: "Boosted platform schedule preview", premiumRail: true,
    publishTransport: "SWELLO", publishHandoff: null,
    video: { id: "provider-video", filename: "preview.mp4", thumbnailUrl: null },
    targets: PROVIDER_ACCOUNTS.map((account, index) => ({
      id: `provider-target-${index}`, connectedAccount: account, status: "SCHEDULED",
      remoteScheduledFor: hours(5 + index / 4), providerStatus: "assigned",
      igFacebookCrosspost: account.platform === "INSTAGRAM", swelloUseAccountDefaults: true,
      youtubeTitle: "Boosted platform schedule preview", viewCount: null,
    })),
  })],
};

/**
 * POPULATED plus a Finances read: two per-video deals with a 1/day target
 * across the current local month (paid days, a $0 day, missed days) and a
 * few days of last month, so the planner's earnings calendar renders every
 * cell kind and its loss lines.
 *
 * MONTH-AWARE (review F10, 2026-10-20): the route answers each read for ITS
 * start/end window, so a capture of last month shows last month's figures,
 * never this month's totals over last month's grid. A read carrying
 * projection params gets 1 post a day per deal at $20 over its window.
 */
function earningsFor(url: string) {
  const today = new Date();
  const y = today.getFullYear();
  const m = today.getMonth();
  const row = (at: Date, campaignId: string, campaignName: string, totalViews: number, totalEarned: number) => ({
    campaignId, campaignName, description: "hook take", postedAt: at.toISOString(),
    totalViews, basePay: 0, cpm: 0, bonus: 0, totalEarned, tier: null, excluded: false,
  });
  const day = (d: number) => new Date(y, m, d, 14);
  const all = [
    // Last month, so early days have a trailing rate to price a miss at.
    row(new Date(y, m - 1, 26, 14), "camp-glow", "Glow Serum", 700, 25),
    row(new Date(y, m - 1, 20, 14), "camp-north", "Northbound", 1500, 60),
    row(new Date(y, m - 1, 12, 14), "camp-glow", "Glow Serum", 920, 35),
    ...[2, 3, 6, 9, 10, 13, 16, 17]
      .filter((d) => d < today.getDate())
      .map((d, i) => row(day(d), "camp-glow", "Glow Serum", 600 + i * 310, 20 + i * 12)),
    ...[4, 11, 15].filter((d) => d < today.getDate()).map((d) => row(day(d), "camp-north", "Northbound", 1800, 90)),
    ...(today.getDate() > 8 ? [row(day(8), "camp-glow", "Glow Serum", 0, 0)] : []),
  ];
  const q = new URL(url, "http://harness.local").searchParams;
  const start = q.get("start");
  const end = q.get("end");
  const earnings =
    start && end
      ? all.filter((r) => {
          const t = Date.parse(r.postedAt);
          return t >= Date.parse(start) && t <= Date.parse(end);
        })
      : all;
  const sum = (rs: typeof earnings) => rs.reduce((s, r) => s + r.totalEarned, 0);
  const glow = earnings.filter((r) => r.campaignId === "camp-glow");
  const north = earnings.filter((r) => r.campaignId === "camp-north");
  const total = sum(earnings);
  const projStart = q.get("projStart");
  const projEnd = q.get("projEnd");
  // A month is a flat 30 days (lib/finances/projection.ts); other windows count days.
  const projDays =
    q.get("projGranularity") === "month"
      ? 30
      : projStart && projEnd
      ? Math.max(1, Math.round((Date.parse(projEnd) - Date.parse(projStart)) / 86_400_000))
      : 0;
  return {
    earnings,
    contentRows: earnings,
    campaignEarnings: [
      { campaignId: "camp-glow", campaignName: "Glow Serum", bonusDelta: 0, totalEarned: sum(glow), videoCount: glow.length },
      { campaignId: "camp-north", campaignName: "Northbound", bonusDelta: 0, totalEarned: sum(north), videoCount: north.length },
    ].filter((c) => c.videoCount > 0),
    summary: { totalEarned: total, avgPerVideo: earnings.length ? Math.round(total / earnings.length) : 0 },
    // Read by the calendar's Projected income card (projGranularity=month).
    ...(q.get("projGranularity")
      ? { projection: { totals: { projected: projDays * 2 * 20, maxPosts: projDays * 2 } } }
      : {}),
    dealTargets: [
      { campaignId: "camp-glow", dailyVideos: 1, createdAt: new Date(y, m - 2, 1).toISOString(), archivedAt: null },
      { campaignId: "camp-north", dailyVideos: 1, createdAt: new Date(y, m - 2, 1).toISOString(), archivedAt: null },
    ],
  };
}

export const HARNESS_WORLDS = {
  populated: POPULATED,
  earnings: { ...POPULATED, finances: earningsFor },
  boostedDeal: BOOSTED_DEAL,
  boostedProvider: BOOSTED_PROVIDER,
  boostedPublished: {
    ...BOOSTED_PROVIDER,
    posts: [post("provider-published", {
      description: "Boosted Facebook analytics preview", premiumRail: true,
      publishTransport: "SWELLO", publishHandoff: null, status: "PUBLISHED",
      // Every publish path moves a published post to Posted (owner, 2026-10-17).
      creativePhase: "POSTED",
      scheduledAt: hours(-2),
      targets: PROVIDER_ACCOUNTS.map((account, index) => ({
        id: `published-target-${index}`, connectedAccount: account, status: "PUBLISHED",
        publishedAt: hours(-1), platformPostId: `published-${index}`,
        remoteScheduledFor: hours(-2 + index / 4), providerStatus: "posted",
        igFacebookCrosspost: account.platform === "INSTAGRAM",
        metrics: { viewCount: 1200, likeCount: 80, commentCount: 5, shareCount: 3, permalinkUrl: null },
        facebookAnalytics: account.platform === "INSTAGRAM"
          ? { viewCount: 3400, likeCount: 210, commentCount: 12, permalinkUrl: "https://www.facebook.com/reel/123456789/" }
          : null,
      })),
    })],
  },
  normalDeal: NORMAL_DEAL,
  firstRun: FIRST_RUN,
  emptyQueue: EMPTY_QUEUE,
  oneCampaign: ONE_CAMPAIGN,
  noCampaigns: NO_CAMPAIGNS,
  driveWatching: DRIVE_WATCHING,
} as const;

export type HarnessWorldName = keyof typeof HARNESS_WORLDS;
