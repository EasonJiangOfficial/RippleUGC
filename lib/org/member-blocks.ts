/**
 * Member-view BLOCKS (owner, 2026-08-08: *"also in the brand and community
 * settings allow managers to turn off or on what blocks students see"*) — the
 * single source of truth for WHICH stable block keys a brand/community org may
 * hide from its members, shared by the settings UI
 * (components/settings/MemberBlocksSettingsCard.tsx) and by every server-side
 * filter that actually withholds a block.
 *
 * Deliberately the SAME shape as lib/org/hideable-nav-items.ts, for the same
 * reason its docblock gives: keeping ONE list that both the settings UI and the
 * filter import means a key can never exist in one place but not the other —
 * the settings UI can only ever offer a key the filter is willing to act on,
 * and the filter can only ever act on a key the settings UI could have
 * produced.
 *
 * ── HOW THIS DIFFERS FROM SIDEBAR HIDING ────────────────────────────────────
 * Sidebar hiding (`hiddenNavItems`) is VISIBILITY-ONLY: the nav entry goes, the
 * URL still works. That is acceptable for a leader hiding their OWN nav. It is
 * NOT acceptable here — these blocks are what a MEMBER may see about a
 * community, and this exact surface already learned the lesson: peer metrics
 * are withheld at the SERVER "so peer metrics never reach the browser at all
 * rather than being hidden with CSS". A `display:none` block is a privacy
 * setting that leaks to anyone who opens devtools.
 *
 * So EVERY key here is enforced server-side, in one of two ways — the {@link
 * MemberBlock.kind} field says which, because a manager must know whether they
 * are hiding a card or disabling a feature:
 *
 *   "payload"  the block's DATA is omitted from the member payload
 *              (app/api/community/[communityId]/members-view). The aggregation
 *              that would have produced it is skipped. Nothing else changes:
 *              leader dashboards, the member's own /dashboard, and every
 *              aggregate elsewhere are untouched. Not CSS — the bytes are gone.
 *
 *   "master"   the whole member-facing feature goes out of effect: the tab is
 *              dropped, a deep-link falls back to Members, AND every
 *              member-facing route for it 404s. The LEADER's authoring side is
 *              untouched (a hidden Course is still editable in
 *              /community/course). This is the same kind of switch as
 *              roadmapEnabled / opportunitiesEnabled on FeaturesSettingsCard,
 *              scoped to the member surface.
 *
 * ── MONEY IS NEVER MEMBER-VISIBLE, TOGGLE OR NO TOGGLE ──────────────────────
 * There is deliberately NO key here whose ON state surfaces money to a member,
 * and there never may be. The member-view shapes carry no earnings field, the
 * aggregation reads no money column, and three independent pins hold that line
 * (a recursive money-shaped-key scan over the whole response, a type-level test
 * on the creator-facing shapes, and a behavioural no-money-term test). A
 * "show earnings" style block would be a way to defeat all three from the
 * settings page, so `__tests__/member-blocks.test.ts` bans money terms from
 * every key/label/description in this file.
 *
 * ── WHAT IS DELIBERATELY *NOT* LISTED, AND WHY ──────────────────────────────
 *   roadmap / opportunities  already have their own dedicated org-level MASTER
 *                            toggle (Settings → Features: `roadmapEnabled`,
 *                            `opportunitiesEnabled`) which ALREADY drops the
 *                            member tab and takes the feature out of effect.
 *                            Double-gating them is exactly what
 *                            hideable-nav-items refused to do for the same
 *                            three keys.
 *   todos / weekly-goals     have their own dedicated org-level MASTER toggle
 *                            (Settings → Features: `todosAndWeeklyGoalsEnabled`,
 *                            lib/org/todos-weekly-goals.ts), for the same reason
 *                            roadmap/opportunities are absent — double-gating is
 *                            the call hideable-nav-items.ts already makes.
 *                            (This entry previously read "a manager toggle for a
 *                            tab nobody can see would be a control that controls
 *                            nothing", because the tabs were hidden outright by
 *                            the temporary 2026-08-08 switch. That switch is
 *                            gone: the owner asked on 2026-08-09 for the tabs
 *                            back ON by default with a setting that turns them
 *                            off "for everyone", and MASTER — not a member block
 *                            — is the shape that reaches the LEADER surfaces he
 *                            named too.)
 *   members tab itself       load-bearing navigation — the member view's only
 *                            always-present tab, the same way
 *                            dashboard/creators/settings are never hideable
 *                            from the sidebar.
 */

/** Stable block keys. Adding one here is the ONLY way to add a block toggle. */
export type MemberBlockKey =
  | "standing"
  | "hero"
  | "heroMembers"
  | "heroVideos"
  | "heroViews"
  | "overviewAudience"
  | "overviewPayouts"
  | "trends"
  | "viewsTrend"
  | "cadence"
  | "moneyTrend"
  | "engagement"
  | "joins"
  | "roster"
  | "rosterActivity"
  | "rosterAvgViews"
  | "rosterEngagement"
  | "rosterMomentum"
  | "content"
  | "viewsByPlatform"
  | "videosByPlatform"
  | "viewDistribution"
  | "creatorShare"
  | "shareVideos"
  | "shareIgViews"
  | "shareTtViews"
  | "shareYtViews"
  | "shareFbViews"
  | "shareTotalViews"
  | "shareEngagement"
  | "leaderboard"
  | "ownStats"
  | "topVideos"
  | "latestPosts"
  | "topCreators"
  | "roadmapOverview"
  | "editorProductivity"
  | "course"
  | "recorded-calls"
  | "dashboard"
  | "resources";

export type MemberBlockParent =
  | "hero"
  | "trends"
  | "roster"
  | "content"
  | "creatorShare";

export interface MemberBlock {
  /** Stable key — persisted in `User.hiddenMemberBlocks`. Never renamed. */
  key: MemberBlockKey;
  /** Label shown next to the toggle in Settings → What people see. */
  label: string;
  /** Sentence-case explanation shown under the toggle. */
  description: string;
  /**
   * "payload" → the block's data is omitted from the member payload.
   * "master"  → the member-facing feature goes out of effect entirely.
   * See the module docblock for the full contract.
   */
  kind: "payload" | "master";
  /**
   * True when the pre-existing coarse toggle `User.showMemberCommunityAnalytics`
   * ALREADY hides this block today. Those keys are what
   * {@link resolveHiddenMemberBlocks} folds the legacy flag into, which is what
   * makes a community that already has the flag set behave EXACTLY as it does
   * now. See that function for the precedence rule.
   */
  coveredByAnalyticsMaster: boolean;
  /** Nest under this parent in Settings. Group-off hides every child. */
  parent?: MemberBlockParent;
  /**
   * Where the card actually renders. Leader-only cards never reach the
   * member payload (money stays off that surface). Missing = member view.
   */
  surfaces?: readonly ("member" | "leader")[];
  /**
   * Settings column. `"navbar"` is a tab, not a dashboard card — Course,
   * Dashboard, and Resources live under Navbar items. Missing = Dashboard.
   */
  placement?: "dashboard" | "navbar";
}

/**
 * Every manager-controllable block on the creator-facing community view,
 * DERIVED FROM THE TREE (app/community-view/[communityId]/), in the top-to-
 * bottom order a member actually sees them. Each defaults to SHOWN, i.e. to
 * today's behaviour — nothing changes for any existing community on deploy.
 */
export const MEMBER_BLOCKS: readonly MemberBlock[] = [
  {
    key: "standing",
    label: "Standing line",
    description:
      "The “You’re #N of M” line at the top of the community page. Off: that line is omitted. Rank is not sent.",
    kind: "payload",
    coveredByAnalyticsMaster: false,
  },
  {
    key: "hero",
    label: "Community totals",
    description:
      "The Members / Videos / Views cards at the top of the community page, with their 30-day change. Off: the whole group and every card under it are hidden.",
    kind: "payload",
    coveredByAnalyticsMaster: true,
  },
  {
    key: "heroMembers",
    label: "Members",
    description:
      "The Members total card. Off: that card is omitted and the number is not sent.",
    kind: "payload",
    coveredByAnalyticsMaster: true,
    parent: "hero",
  },
  {
    key: "heroVideos",
    label: "Videos",
    description:
      "The Videos total card. Off: that card is omitted and the number is not sent.",
    kind: "payload",
    coveredByAnalyticsMaster: true,
    parent: "hero",
  },
  {
    key: "heroViews",
    label: "Views",
    description:
      "The Views total card. Off: that card is omitted and the number is not sent.",
    kind: "payload",
    coveredByAnalyticsMaster: true,
    parent: "hero",
  },
  {
    key: "overviewAudience",
    label: "Audience",
    description:
      "The Audience / followers tile on the org overview. Off: that tile is omitted.",
    kind: "payload",
    coveredByAnalyticsMaster: false,
    surfaces: ["leader"],
  },
  {
    key: "overviewPayouts",
    label: "Payouts tile",
    description:
      "The org-dashboard payouts overview tile. Off: that tile is omitted. Creators never see this tile.",
    kind: "payload",
    coveredByAnalyticsMaster: false,
    surfaces: ["leader"],
  },
  {
    key: "trends",
    label: "Trend charts",
    description:
      "The trend section on the community dashboard. Off: the whole group and every card under it are hidden.",
    kind: "payload",
    coveredByAnalyticsMaster: true,
    surfaces: ["member", "leader"],
  },
  {
    key: "viewsTrend",
    label: "Views over time",
    description:
      "The stacked daily-views chart at the top of Trends. Off: that card is not sent and not rendered.",
    kind: "payload",
    coveredByAnalyticsMaster: true,
    parent: "trends",
    surfaces: ["member", "leader"],
  },
  {
    key: "cadence",
    label: "Posting cadence",
    description:
      "The calendar / bars card of posts per day. Off: that card is not sent and not rendered.",
    kind: "payload",
    coveredByAnalyticsMaster: true,
    parent: "trends",
    surfaces: ["member", "leader"],
  },
  {
    key: "moneyTrend",
    label: "Earnings over time",
    description:
      "The org-dashboard earnings card. Off: that card is withheld on the leader dashboard. Creators never receive this series.",
    kind: "payload",
    coveredByAnalyticsMaster: true,
    parent: "trends",
    surfaces: ["leader"],
  },
  {
    key: "engagement",
    label: "Engagement rate",
    description:
      "The org-dashboard engagement-rate card. Off: that card is withheld on the leader dashboard.",
    kind: "payload",
    coveredByAnalyticsMaster: true,
    parent: "trends",
    surfaces: ["leader"],
  },
  {
    key: "joins",
    label: "New members",
    description:
      "The joins-per-day card. Off: that card is not sent and not rendered.",
    kind: "payload",
    coveredByAnalyticsMaster: true,
    parent: "trends",
    surfaces: ["member", "leader"],
  },
  {
    key: "roster",
    label: "Roster health",
    description:
      "The org-dashboard roster-health group. Off: the whole group and every card under it are hidden.",
    kind: "payload",
    coveredByAnalyticsMaster: false,
    surfaces: ["leader"],
  },
  {
    key: "rosterActivity",
    label: "Active vs. dormant",
    description:
      "The active-vs-dormant donut. Off: that card is omitted.",
    kind: "payload",
    coveredByAnalyticsMaster: false,
    parent: "roster",
    surfaces: ["leader"],
  },
  {
    key: "rosterAvgViews",
    label: "Avg. views per video",
    description:
      "The per-member average-views list. Off: that card is omitted.",
    kind: "payload",
    coveredByAnalyticsMaster: false,
    parent: "roster",
    surfaces: ["leader"],
  },
  {
    key: "rosterEngagement",
    label: "Roster engagement",
    description:
      "The per-member engagement-rate list. Off: that card is omitted.",
    kind: "payload",
    coveredByAnalyticsMaster: false,
    parent: "roster",
    surfaces: ["leader"],
  },
  {
    key: "rosterMomentum",
    label: "Momentum",
    description:
      "The most-improved members list. Off: that card is omitted.",
    kind: "payload",
    coveredByAnalyticsMaster: false,
    parent: "roster",
    surfaces: ["leader"],
  },
  {
    key: "content",
    label: "Platform mix",
    description:
      "The platform donuts and the view-distribution histogram. Off: the whole group and every card under it are hidden.",
    kind: "payload",
    coveredByAnalyticsMaster: true,
    surfaces: ["member", "leader"],
  },
  {
    key: "viewsByPlatform",
    label: "Views by platform",
    description:
      "The views-by-platform donut. Off: that card is omitted and the split is not sent.",
    kind: "payload",
    coveredByAnalyticsMaster: true,
    parent: "content",
    surfaces: ["member", "leader"],
  },
  {
    key: "videosByPlatform",
    label: "Videos by platform",
    description:
      "The videos-by-platform donut. Off: that card is omitted and the split is not sent.",
    kind: "payload",
    coveredByAnalyticsMaster: true,
    parent: "content",
    surfaces: ["member", "leader"],
  },
  {
    key: "viewDistribution",
    label: "View distribution",
    description:
      "The view-distribution histogram. Off: that card is omitted and the buckets are not sent.",
    kind: "payload",
    coveredByAnalyticsMaster: true,
    parent: "content",
    surfaces: ["member", "leader"],
  },
  {
    key: "creatorShare",
    label: "Creator share",
    description:
      "The org-dashboard creator-share donuts. Off: the whole group and every card under it are hidden.",
    kind: "payload",
    coveredByAnalyticsMaster: false,
    surfaces: ["leader"],
  },
  {
    key: "shareVideos",
    label: "Share of videos",
    description:
      "The videos-by-creator donut. Off: that card is omitted.",
    kind: "payload",
    coveredByAnalyticsMaster: false,
    parent: "creatorShare",
    surfaces: ["leader"],
  },
  {
    key: "shareIgViews",
    label: "Share of Instagram views",
    description:
      "The Instagram-views-by-creator donut. Off: that card is omitted.",
    kind: "payload",
    coveredByAnalyticsMaster: false,
    parent: "creatorShare",
    surfaces: ["leader"],
  },
  {
    key: "shareTtViews",
    label: "Share of TikTok views",
    description:
      "The TikTok-views-by-creator donut. Off: that card is omitted.",
    kind: "payload",
    coveredByAnalyticsMaster: false,
    parent: "creatorShare",
    surfaces: ["leader"],
  },
  {
    key: "shareYtViews",
    label: "Share of YouTube views",
    description:
      "The YouTube-views-by-creator donut. Off: that card is omitted.",
    kind: "payload",
    coveredByAnalyticsMaster: false,
    parent: "creatorShare",
    surfaces: ["leader"],
  },
  {
    key: "shareFbViews",
    label: "Share of Facebook views",
    description:
      "The Facebook-views-by-creator donut. Off: that card is omitted.",
    kind: "payload",
    coveredByAnalyticsMaster: false,
    parent: "creatorShare",
    surfaces: ["leader"],
  },
  {
    key: "shareTotalViews",
    label: "Share of total views",
    description:
      "The total-views-by-creator donut. Off: that card is omitted.",
    kind: "payload",
    coveredByAnalyticsMaster: false,
    parent: "creatorShare",
    surfaces: ["leader"],
  },
  {
    key: "shareEngagement",
    label: "Share of engagement",
    description:
      "The engagement-by-creator donut. Off: that card is omitted.",
    kind: "payload",
    coveredByAnalyticsMaster: false,
    parent: "creatorShare",
    surfaces: ["leader"],
  },
  {
    key: "leaderboard",
    label: "Member leaderboard",
    description:
      "The views-ranked board of everyone in the community. Off: no peer name, rank, or view count is sent.",
    kind: "payload",
    coveredByAnalyticsMaster: true,
  },
  {
    key: "ownStats",
    label: "Their own stats card",
    description:
      "The detailed card of a member's own reach, cadence, engagement, followers, and videos. Off: their own metrics are not sent either.",
    kind: "payload",
    coveredByAnalyticsMaster: true,
  },
  {
    key: "topVideos",
    label: "Top videos",
    description:
      "The org-dashboard top-videos card. Off: that card is omitted.",
    kind: "payload",
    coveredByAnalyticsMaster: false,
    surfaces: ["leader"],
  },
  {
    key: "latestPosts",
    label: "Latest posts",
    description:
      "The org-dashboard latest-posts card. Off: that card is omitted.",
    kind: "payload",
    coveredByAnalyticsMaster: false,
    surfaces: ["leader"],
  },
  {
    key: "topCreators",
    label: "Top creators",
    description:
      "The brand-dashboard top-creators card. Off: that card is omitted.",
    kind: "payload",
    coveredByAnalyticsMaster: false,
    surfaces: ["leader"],
  },
  {
    key: "roadmapOverview",
    label: "Roadmap overview",
    description:
      "The org-dashboard roadmap completion card. Off: that card is omitted.",
    kind: "payload",
    coveredByAnalyticsMaster: false,
    surfaces: ["leader"],
  },
  {
    key: "editorProductivity",
    label: "Editor productivity",
    description:
      "The org-dashboard editor-productivity card. Off: that card is omitted.",
    kind: "payload",
    coveredByAnalyticsMaster: false,
    surfaces: ["leader"],
  },
  {
    key: "course",
    label: "Course",
    description:
      "The Course tab and its lessons. Off: the tab is gone and every member course route stops answering; your own course editor is unaffected.",
    kind: "master",
    coveredByAnalyticsMaster: false,
    placement: "navbar",
  },
  {
    key: "recorded-calls",
    label: "Recorded calls",
    description:
      "The Recorded calls tab and its videos. Off: the tab is gone and every member recorded-calls route stops answering; your own editor is unaffected.",
    kind: "master",
    coveredByAnalyticsMaster: false,
    placement: "navbar",
  },
  {
    key: "dashboard",
    label: "Dashboard",
    description:
      "The Dashboard tab on the creator community sidebar. Off: the tab is gone and the page stops answering.",
    kind: "master",
    coveredByAnalyticsMaster: false,
    placement: "navbar",
  },
  {
    key: "resources",
    label: "Resources",
    description:
      "The Resources tab on the creator community sidebar. Off: the tab is gone and the library page stops answering.",
    kind: "master",
    coveredByAnalyticsMaster: false,
    placement: "navbar",
  },
];

/**
 * Allowlist of every block key — the ONLY set any filter will hide a block for.
 * A key outside this set (a typo, or a stale key left over from a shipped-then-
 * retired block) is never acted on, no matter what a stored
 * `hiddenMemberBlocks` array contains. Same discipline as HIDEABLE_NAV_KEYS.
 */
export const MEMBER_BLOCK_KEYS: ReadonlySet<MemberBlockKey> = new Set(
  MEMBER_BLOCKS.map((b) => b.key),
);

/**
 * The blocks the LEGACY coarse toggle `User.showMemberCommunityAnalytics`
 * already hides. DERIVED from the list above, never hand-listed, so a new block
 * cannot silently join or leave the legacy flag's reach.
 */
export const ANALYTICS_MASTER_BLOCK_KEYS: ReadonlySet<MemberBlockKey> = new Set(
  MEMBER_BLOCKS.filter((b) => b.coveredByAnalyticsMaster).map((b) => b.key),
);

/** Blocks a member can actually see. Leader-only cards stay off this list. */
export const MEMBER_SURFACE_BLOCKS: readonly MemberBlock[] = MEMBER_BLOCKS.filter(
  (block) => !block.surfaces || block.surfaces.includes("member"),
);

/** Top-level toggles on the Creators tab (children nest under their parent). */
export const TOP_LEVEL_MEMBER_BLOCKS: readonly MemberBlock[] = MEMBER_BLOCKS.filter(
  (block) => !block.parent && block.placement !== "navbar",
);

/** Dashboard column only — Course is a navbar tab, not a card. */
export const DASHBOARD_TOP_LEVEL_BLOCKS: readonly MemberBlock[] =
  TOP_LEVEL_MEMBER_BLOCKS.filter((block) => block.placement !== "navbar");

/** Course (and any later nav-only member block) under Navbar items. */
export const NAVBAR_MEMBER_BLOCKS: readonly MemberBlock[] = MEMBER_BLOCKS.filter(
  (block) => block.placement === "navbar",
);

export function childrenOf(parent: MemberBlockParent): readonly MemberBlock[] {
  return MEMBER_BLOCKS.filter((block) => block.parent === parent);
}

/** Per-card toggles nested under Trend charts. */
export const TREND_CARD_BLOCKS: readonly MemberBlock[] = childrenOf("trends");

/** Per-card toggles nested under Community totals. */
export const HERO_CARD_BLOCKS: readonly MemberBlock[] = childrenOf("hero");

/** Per-card toggles nested under Platform mix. */
export const CONTENT_CARD_BLOCKS: readonly MemberBlock[] = childrenOf("content");

/** Per-card toggles nested under Roster health. */
export const ROSTER_CARD_BLOCKS: readonly MemberBlock[] = childrenOf("roster");

/** Per-card toggles nested under Creator share. */
export const SHARE_CARD_BLOCKS: readonly MemberBlock[] = childrenOf("creatorShare");

/**
 * Every leaf card on the creator community dashboard. Group masters (hero /
 * trends / content) and the Course tab are not cards. The inventory test
 * fails if a render file mounts a card whose key is missing here, or if a
 * key here has no `data-dashboard-card` marker in a render file.
 */
export const DASHBOARD_CARD_INVENTORY: readonly {
  key: MemberBlockKey;
  title: string;
  files: readonly string[];
}[] = [
  {
    key: "standing",
    title: "Standing line",
    files: ["app/community-view/[communityId]/MemberLeaderboardClient.tsx"],
  },
  {
    key: "heroMembers",
    title: "Members",
    files: [
      "app/community-view/[communityId]/charts/MemberHeroKpiRow.tsx",
      "app/community-view/[communityId]/MemberLeaderboardClient.tsx",
      "app/brand/dashboard/BrandOverviewSection.tsx",
    ],
  },
  {
    key: "heroVideos",
    title: "Videos",
    files: [
      "app/community-view/[communityId]/charts/MemberHeroKpiRow.tsx",
      "app/community-view/[communityId]/MemberLeaderboardClient.tsx",
      "app/brand/dashboard/BrandOverviewSection.tsx",
    ],
  },
  {
    key: "heroViews",
    title: "Views",
    files: [
      "app/community-view/[communityId]/charts/MemberHeroKpiRow.tsx",
      "app/community-view/[communityId]/MemberLeaderboardClient.tsx",
      "app/brand/dashboard/BrandOverviewSection.tsx",
    ],
  },
  {
    key: "overviewAudience",
    title: "Audience",
    files: ["app/brand/dashboard/BrandOverviewSection.tsx"],
  },
  {
    key: "overviewPayouts",
    title: "Payouts tile",
    files: ["app/brand/dashboard/BrandOverviewSection.tsx"],
  },
  {
    key: "viewsTrend",
    title: "Views over time",
    files: [
      "app/community/dashboard/charts/TrendsSection.tsx",
      "app/community-view/[communityId]/charts/MemberTrendsSection.tsx",
    ],
  },
  {
    key: "cadence",
    title: "Posting cadence",
    files: [
      "app/community/dashboard/charts/TrendsSection.tsx",
      "app/community-view/[communityId]/charts/MemberTrendsSection.tsx",
    ],
  },
  {
    key: "moneyTrend",
    title: "Earnings over time",
    files: ["app/community/dashboard/charts/TrendsSection.tsx"],
  },
  {
    key: "engagement",
    title: "Engagement rate",
    files: ["app/community/dashboard/charts/TrendsSection.tsx"],
  },
  {
    key: "joins",
    title: "New members",
    files: [
      "app/community/dashboard/charts/TrendsSection.tsx",
      "app/community-view/[communityId]/charts/MemberTrendsSection.tsx",
    ],
  },
  {
    key: "rosterActivity",
    title: "Active vs. dormant",
    files: ["app/community/dashboard/charts/CreatorsSection.tsx"],
  },
  {
    key: "rosterAvgViews",
    title: "Avg. views per video",
    files: ["app/community/dashboard/charts/CreatorsSection.tsx"],
  },
  {
    key: "rosterEngagement",
    title: "Roster engagement",
    files: ["app/community/dashboard/charts/CreatorsSection.tsx"],
  },
  {
    key: "rosterMomentum",
    title: "Momentum",
    files: ["app/community/dashboard/charts/CreatorsSection.tsx"],
  },
  {
    key: "viewsByPlatform",
    title: "Views by platform",
    files: ["app/community/dashboard/charts/ContentSection.tsx"],
  },
  {
    key: "videosByPlatform",
    title: "Videos by platform",
    files: ["app/community/dashboard/charts/ContentSection.tsx"],
  },
  {
    key: "viewDistribution",
    title: "View distribution",
    files: ["app/community/dashboard/charts/ContentSection.tsx"],
  },
  {
    key: "shareVideos",
    title: "Share of videos",
    files: ["app/brand/dashboard/CreatorShareSection.tsx"],
  },
  {
    key: "shareIgViews",
    title: "Share of Instagram views",
    files: ["app/brand/dashboard/CreatorShareSection.tsx"],
  },
  {
    key: "shareTtViews",
    title: "Share of TikTok views",
    files: ["app/brand/dashboard/CreatorShareSection.tsx"],
  },
  {
    key: "shareYtViews",
    title: "Share of YouTube views",
    files: ["app/brand/dashboard/CreatorShareSection.tsx"],
  },
  {
    key: "shareFbViews",
    title: "Share of Facebook views",
    files: ["app/brand/dashboard/CreatorShareSection.tsx"],
  },
  {
    key: "shareTotalViews",
    title: "Share of total views",
    files: ["app/brand/dashboard/CreatorShareSection.tsx"],
  },
  {
    key: "shareEngagement",
    title: "Share of engagement",
    files: ["app/brand/dashboard/CreatorShareSection.tsx"],
  },
  {
    key: "leaderboard",
    title: "Leaderboard",
    files: [
      "app/community-view/[communityId]/MemberLeaderboardClient.tsx",
      "components/leaderboard/CreatorLeaderboard.tsx",
    ],
  },
  {
    key: "ownStats",
    title: "Your stats",
    files: ["app/community-view/[communityId]/MemberLeaderboardClient.tsx"],
  },
  {
    key: "topVideos",
    title: "Top videos",
    files: ["app/brand/dashboard/BrandTopVideosSection.tsx"],
  },
  {
    key: "latestPosts",
    title: "Latest posts",
    files: ["app/brand/dashboard/LatestPostsSection.tsx"],
  },
  {
    key: "topCreators",
    title: "Top creators",
    files: ["app/brand/dashboard/BrandTopCreatorsSection.tsx"],
  },
  {
    key: "roadmapOverview",
    title: "Roadmap overview",
    files: ["components/community/CommunityRoadmapOverview.tsx"],
  },
  {
    key: "editorProductivity",
    title: "Editor productivity",
    files: ["components/community/EditorProductivitySection.tsx"],
  },
];

function expandHiddenParents(hidden: Set<MemberBlockKey>): void {
  for (const block of MEMBER_BLOCKS) {
    if (block.parent && hidden.has(block.parent)) hidden.add(block.key);
  }
}

/**
 * Leader org dashboard only — stored keys plus parent expansion.
 * Does NOT fold `showMemberCommunityAnalytics` (that master is member-facing).
 */
export function resolveHiddenDashboardCards(
  org: Pick<MemberBlockVisibilitySource, "hiddenMemberBlocks">,
): ReadonlySet<MemberBlockKey> {
  const hidden = new Set<MemberBlockKey>();
  const stored = Array.isArray(org.hiddenMemberBlocks)
    ? org.hiddenMemberBlocks
    : [];
  for (const raw of stored) {
    if (typeof raw !== "string") continue;
    if (MEMBER_BLOCK_KEYS.has(raw as MemberBlockKey)) {
      hidden.add(raw as MemberBlockKey);
    }
  }
  expandHiddenParents(hidden);
  return hidden;
}

/** The org columns this resolver reads. Both are optional/nullable so a cached
 *  or pre-migration row reads as "nothing hidden" (today's behaviour). */
export interface MemberBlockVisibilitySource {
  hiddenMemberBlocks?: readonly string[] | null;
  showMemberCommunityAnalytics?: boolean | null;
}

/**
 * THE ONE PLACE the two mechanisms are reconciled (see the lane report: they
 * CLEANLY COEXIST as a strict hierarchy, they do not overlap).
 *
 *   `showMemberCommunityAnalytics === false`  is the MASTER for the analytics
 *   group. When it is off, every key in {@link ANALYTICS_MASTER_BLOCK_KEYS} is
 *   hidden regardless of `hiddenMemberBlocks` — so a community that already had
 *   the flag set keeps EXACTLY the behaviour it has today (dashboard withheld,
 *   leaderboard empty, own-stats card withheld, community totals zeroed, own
 *   rank kept).
 *
 *   `hiddenMemberBlocks`                       is the per-block REFINEMENT. It
 *   only ever ADDS to the hidden set; it can never bring back a block the
 *   master switched off.
 *
 * That is the same master-then-list shape the repo already ships for the
 * sidebar (FeaturesSettingsCard master toggles + SidebarItemsSettingsCard's
 * per-item list), so there is exactly one precedence rule to remember and it is
 * the one that is already there.
 *
 * Unknown keys are dropped (allowlist), so a stale stored key is inert.
 */
export function resolveHiddenMemberBlocks(
  org: MemberBlockVisibilitySource,
): ReadonlySet<MemberBlockKey> {
  const hidden = new Set<MemberBlockKey>();
  const stored = Array.isArray(org.hiddenMemberBlocks)
    ? org.hiddenMemberBlocks
    : [];
  for (const raw of stored) {
    if (typeof raw !== "string") continue;
    if (MEMBER_BLOCK_KEYS.has(raw as MemberBlockKey)) {
      hidden.add(raw as MemberBlockKey);
    }
  }
  // Legacy coarse master wins in the HIDE direction only, never the show one.
  if (org.showMemberCommunityAnalytics === false) {
    for (const key of ANALYTICS_MASTER_BLOCK_KEYS) hidden.add(key);
  }
  expandHiddenParents(hidden);
  return hidden;
}

/**
 * Normalize a client-supplied hidden-block array before it is PERSISTED:
 * allowlist to {@link MEMBER_BLOCK_KEYS}, de-duplicate, and sort.
 *
 * `hiddenNavItems` deliberately stores whatever the client sent and allowlists
 * at READ time (its guard is client-side). This one is a PRIVACY setting, so it
 * allowlists at WRITE time as well: a key the shared list does not know about
 * never reaches the column, and the stored value is therefore always a value
 * the settings UI could have produced. Sorting keeps a PATCH idempotent — the
 * same set of toggles always writes the same array.
 */
export function normalizeHiddenMemberBlocks(
  raw: readonly string[],
): MemberBlockKey[] {
  const keys = new Set<MemberBlockKey>();
  for (const value of raw) {
    if (MEMBER_BLOCK_KEYS.has(value as MemberBlockKey)) {
      keys.add(value as MemberBlockKey);
    }
  }
  return [...keys].sort();
}

/** True when `key` is withheld from members for this org. */
export function isMemberBlockHidden(
  org: MemberBlockVisibilitySource,
  key: MemberBlockKey,
): boolean {
  return resolveHiddenMemberBlocks(org).has(key);
}
