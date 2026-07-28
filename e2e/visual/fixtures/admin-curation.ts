/**
 * Fixtures for the admin creator-curation surfaces (owner ruling 2026-07-26:
 * manual approve/reject, promote, demote-vs-remove).
 *
 * Plain objects only — never a query. These mirror the JSON the four admin
 * endpoints return, so the harness can stub `window.fetch` and render the REAL
 * `AdminInspirationTab` (which takes no props and fetches everything itself).
 * That is fidelity level 3 in e2e/visual/README.md — the preferred one,
 * because a real import cannot drift from the component under test.
 *
 * Handles are drawn from the production corpus so the rows read the way the
 * owner actually sees them, including the `ref:` placeholder case that must
 * never render a profile link.
 */

/** GET /api/admin/niches */
export const nichesResponse = {
  niches: [
    { id: "niche-ai", name: "Ai tool", slug: "ai-tool" },
    { id: "niche-study", name: "Study", slug: "study" },
    { id: "niche-fitness", name: "Fitness", slug: "fitness" },
    { id: "niche-finance", name: "Finance", slug: "finance" },
  ],
};

/** GET /api/admin/campaigns — only joinable masters WITH a niche qualify. */
export const campaignsResponse = {
  masters: [
    {
      id: "camp-phrasly",
      name: "Phrasly",
      isJoinable: true,
      niche: { id: "niche-study", name: "Study" },
    },
    {
      id: "camp-composio",
      name: "Composio",
      isJoinable: true,
      niche: { id: "niche-ai", name: "Ai tool" },
    },
    // Non-joinable + niche-less: the two COMMUNITY masters. Present so the
    // filter that hides them is exercised, not just asserted in a unit test.
    {
      id: "camp-catalyst",
      name: "Creator Catalyst UGC Program",
      isJoinable: false,
      niche: null,
    },
  ],
};

/**
 * GET /api/admin/inspiration/popular — the Popular Creators tab.
 *
 * Deliberately mixes the states whose CONTROLS must be visually distinct:
 * a promoted brand-campaign row, a promoted COMMUNITY-tagged row (the tag the
 * owner misread), a promoted row whose PLATFORM account disconnected, and a
 * removed row. Also covers the campaign-<select> bug this PR fixes: a row
 * whose campaign is only DERIVED (not yet persisted — pc-derived-unassigned)
 * next to one whose campaign IS persisted (pc-krish), so the two states are
 * visually comparable in the same screenshot.
 */
export const popularCreatorsResponse = {
  creators: [
    {
      id: "pc-krish",
      platform: "INSTAGRAM",
      username: "_krishdoesstuff_",
      displayName: "Krish",
      followerCount: 48200,
      isPopular: true,
      popularNicheId: "niche-ai",
      popularCampaignId: "camp-composio",
      derivedNicheId: null,
      derivedCampaignId: "camp-composio",
      derivedCampaignName: "Composio",
      derivedCampaignKind: "CAMPAIGN" as const,
      popularRank: 0,
      videoCount: 22,
      lastScrapedAt: "2026-07-26T02:10:00.000Z",
      scrapeError: null,
      source: "ADMIN" as const,
      autoActive: true,
      excludedByAdmin: false,
      promotedByAdmin: true,
      maxVideoViews: 73068,
    },
    {
      id: "pc-derived-unassigned",
      platform: "TIKTOK",
      username: "studytipsdaily",
      displayName: "Study Tips Daily",
      followerCount: 31500,
      isPopular: true,
      // No manual niche and no persisted campaign — both the niche AND
      // campaign selects fall back to their server-derived value here, so
      // this row shows the "auto, not yet persisted" styling on both
      // controls at once (the exact bug: this used to render the blue
      // `Campaign: Phrasly` chip while the select still read "Assign to
      // campaign…").
      popularNicheId: null,
      popularCampaignId: null,
      derivedNicheId: "niche-study",
      derivedCampaignId: "camp-phrasly",
      derivedCampaignName: "Phrasly",
      derivedCampaignKind: "CAMPAIGN" as const,
      popularRank: 0,
      videoCount: 17,
      lastScrapedAt: "2026-07-26T18:40:00.000Z",
      scrapeError: null,
      source: "ADMIN" as const,
      autoActive: true,
      excludedByAdmin: false,
      promotedByAdmin: true,
      maxVideoViews: 52300,
    },
    {
      id: "pc-beschy",
      platform: "TIKTOK",
      username: "aitoolswthbeschy",
      displayName: "Beschy",
      followerCount: 12400,
      isPopular: true,
      popularNicheId: null,
      popularCampaignId: null,
      derivedNicheId: null,
      derivedCampaignId: "camp-catalyst",
      // The COMMUNITY tag. Same blue name as a campaign until 2026-07-26 —
      // this is the row that made the owner say "communities arent the same
      // thing as campaigns".
      derivedCampaignName: "Creator Catalyst UGC Program",
      derivedCampaignKind: "COMMUNITY" as const,
      popularRank: 0,
      videoCount: 14,
      lastScrapedAt: "2026-07-26T02:12:00.000Z",
      scrapeError: null,
      source: "ADMIN" as const,
      autoActive: true,
      excludedByAdmin: false,
      promotedByAdmin: true,
      maxVideoViews: 41902,
    },
    {
      id: "pc-churned",
      platform: "INSTAGRAM",
      username: "dawnscontent",
      displayName: "Dawn",
      followerCount: 8300,
      isPopular: false,
      popularNicheId: null,
      popularCampaignId: null,
      derivedNicheId: null,
      derivedCampaignId: null,
      derivedCampaignName: null,
      derivedCampaignKind: null,
      popularRank: 0,
      videoCount: 9,
      lastScrapedAt: "2026-07-25T23:41:00.000Z",
      scrapeError: null,
      // Promoted, but the backing connected account is gone — so it is off
      // the page while KEEPING the stamp, and resumes on reconnect.
      source: "PLATFORM" as const,
      autoActive: false,
      excludedByAdmin: false,
      promotedByAdmin: true,
      maxVideoViews: 15400,
    },
    {
      id: "pc-removed",
      platform: "INSTAGRAM",
      username: "skynews",
      displayName: "Sky News",
      followerCount: 5100000,
      isPopular: false,
      popularNicheId: null,
      popularCampaignId: null,
      derivedNicheId: null,
      derivedCampaignId: null,
      derivedCampaignName: null,
      derivedCampaignKind: null,
      popularRank: 0,
      videoCount: 31,
      lastScrapedAt: "2026-07-24T11:02:00.000Z",
      scrapeError: null,
      source: "ADMIN" as const,
      autoActive: true,
      excludedByAdmin: true,
      promotedByAdmin: false,
      maxVideoViews: 2200000,
    },
  ],
};

/**
 * GET /api/admin/inspiration/popular-review — POPULATED.
 *
 * The owner rejects on recognition ("Sky News", "F1"), so every row has to be
 * identifiable by sight: avatar, handle, display name, followers, the view
 * count that triggered the review, and a working profile link. The `ref:` row
 * is last and carries NO link, because one built from a placeholder 404s.
 */
export const reviewQueuePopulated = {
  count: 4,
  truncated: false,
  candidates: [
    {
      id: "rc-f1",
      platform: "INSTAGRAM" as const,
      username: "f1",
      displayName: "Formula 1",
      profilePicUrl: null,
      followerCount: 31200000,
      maxVideoViews: 1840000,
      videoCount: 12,
      lastScrapedAt: "2026-07-27T00:14:00.000Z",
      profileUrl: "https://www.instagram.com/f1/",
      placeholderHandle: false,
      source: "ADMIN" as const,
    },
    {
      id: "rc-jordy",
      platform: "TIKTOK" as const,
      username: "jordycreation",
      displayName: "Jordy",
      profilePicUrl: null,
      followerCount: 24100,
      maxVideoViews: 88400,
      videoCount: 18,
      lastScrapedAt: "2026-07-27T00:15:00.000Z",
      profileUrl: "https://www.tiktok.com/@jordycreation",
      placeholderHandle: false,
      source: "PLATFORM" as const,
    },
    {
      id: "rc-nik",
      platform: "INSTAGRAM" as const,
      username: "nik1creates",
      displayName: null,
      profilePicUrl: null,
      followerCount: 9600,
      maxVideoViews: 12300,
      videoCount: 5,
      lastScrapedAt: "2026-07-27T00:15:00.000Z",
      profileUrl: "https://www.instagram.com/nik1creates/",
      placeholderHandle: false,
      source: "ADMIN" as const,
    },
    {
      // Placeholder handle: sorts LAST and must render no link at all.
      id: "rc-ref",
      platform: "INSTAGRAM" as const,
      username: "ref:instagram:17841400000000000",
      displayName: null,
      profilePicUrl: null,
      followerCount: null,
      maxVideoViews: 26700,
      videoCount: 3,
      lastScrapedAt: null,
      profileUrl: null,
      placeholderHandle: true,
      source: "ADMIN" as const,
    },
  ],
};

/**
 * GET /api/admin/inspiration/popular-review — EMPTY.
 *
 * This is the REAL production state on the day this shipped (measured: 0 rows
 * over the bar and not already popular), because everything over the bar was
 * grandfathered. The empty state has to read as deliberate, not broken.
 */
export const reviewQueueEmpty = {
  count: 0,
  truncated: false,
  candidates: [],
};

/**
 * GET /api/admin/creators — the All Creators hub.
 *
 * Includes the two rows the per-row Promote control must GUARD: a YouTube row
 * (NO SCRAPER — permanently 0 videos, so promoting it yields a card that can
 * never fill) and an already-promoted row.
 */
export const allCreatorsResponse = {
  total: 570,
  truncated: false,
  creators: [
    {
      id: "hub-yt",
      platform: "YOUTUBE",
      username: "alex",
      displayName: null,
      source: "ADMIN",
      sourcedFromConnectedAccountId: null,
      autoActive: true,
      isPopular: false,
      excludedByAdmin: false,
      promotedByAdmin: false,
      maxVideoViews: 0,
      videoCount: 0,
      usedByCampaigns: 0,
      lastScrapedAt: null,
      scrapeError: null,
      nicheName: "Ai tool",
    },
    {
      id: "hub-tiktok",
      platform: "TIKTOK",
      username: "phrasly_yaz",
      displayName: "Yaz",
      source: "PLATFORM",
      sourcedFromConnectedAccountId: "ca-1",
      autoActive: true,
      isPopular: false,
      excludedByAdmin: false,
      promotedByAdmin: false,
      maxVideoViews: 34200,
      videoCount: 27,
      usedByCampaigns: 2,
      lastScrapedAt: "2026-07-26T22:04:00.000Z",
      scrapeError: null,
      nicheName: "Study",
    },
    {
      id: "hub-promoted",
      platform: "INSTAGRAM",
      username: "_krishdoesstuff_",
      displayName: "Krish",
      source: "ADMIN",
      sourcedFromConnectedAccountId: null,
      autoActive: true,
      isPopular: true,
      excludedByAdmin: false,
      promotedByAdmin: true,
      maxVideoViews: 73068,
      videoCount: 22,
      usedByCampaigns: 1,
      lastScrapedAt: "2026-07-26T02:10:00.000Z",
      scrapeError: null,
      nicheName: "Ai tool",
    },
  ],
};

/** GET /api/admin/trending-formats — unused by these surfaces; keep it quiet. */
export const trendingFormatsResponse = { formats: [] };
