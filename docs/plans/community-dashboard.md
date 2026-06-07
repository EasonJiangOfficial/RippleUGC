# Community Leader Dashboard — Redesign + 16 Visuals

Polished, design-forward dashboard for a community leader running a UGC creator
program. Replaces the bland flat-grid dashboard
(`app/community/dashboard/page.tsx` + `CommunityCharts.tsx`) with a hierarchical
hero → Trends → Creators → Campaigns → Content layout and 16 visuals.

All aggregations group by member `userId` across ALL their campaigns/brands
(community is a layer above brands — never a single `campaignId`), coalesce
null views/earnings/engagement to 0, and (where applicable) accept a window.
Leader-only — guarded by `requireCommunityLeader`. Money is read-only METRICS;
it must NEVER reach the member-facing path.

---

## Data correctness fixes (FOUNDATION, must land first)

### FIX 1 — all-posts metrics from PlatformPost (not ScheduledPost)

Today community video/view counts come from `ScheduledPost` (Ripple-posted
only) via `aggregate.ts::aggregateMembers`. They must count ALL of each
member's content across their CONNECTED ACCOUNTS, sourced from `PlatformPost`.

- Reuse `lib/brand-view-stats.ts::aggregateMemberViewStats(creatorIds)` →
  `{ byCreator: Map<creatorId, {videosPosted, totalViews}>, totalViews, totalVideos }`.
  It sums `PlatformPost.viewCount` and counts de-duped videos (one
  `UnifiedVideo` = 1 video; standalone posts = 1 each) over
  `connectedAccount.userId`, `disconnectedAt: null`.
- In `aggregate.ts::aggregateMembers`, replace the ScheduledPost/PostTarget view
  + video rollup with `aggregateMemberViewStats`. Keep the brands rollup and the
  per-member identity/image resolution as-is. `CommunityMemberRow.totalViews` /
  `.videoCount` now come from `byCreator`.
- Earnings stay as-is (`aggregateMemberEarnings` already reads `PlatformPost`
  pay snapshots).
- WINDOWING: `aggregateMemberViewStats` is all-time. For the windowed
  leaderboard, add a windowed PlatformPost view-sum helper (see trends module —
  `memberViewsByDay` already exists in `lib/brand-view-stats.ts` and can be
  summed per member over the window) or extend `aggregateMemberViewStats` to
  accept an optional `sinceInclusive`. Windowed `videoCount` may be approximated
  by windowed post count.
- TEST IMPACT: `app/api/community/dashboard/__tests__/route.test.ts` and
  `app/api/community/creators/__tests__/route.test.ts` currently encode the OLD
  ScheduledPost-based totals (they stub `scheduledPost.findMany` targets and
  assert `totalVideos`/`totalViews` from them). After the fix, views/videos come
  from `platformPost.findMany` keyed on `connectedAccount.userId`. These tests
  MUST be updated: stub `platformPost.findMany` rows
  (`{ viewCount, connectedAccount: { userId }, unifiedVideoLink }`) and assert
  totals from there. The BUG-A grouping assertion (no `campaignId` filter,
  grouped by `userId`) and the earnings/brands assertions stay valid.

### FIX 2 — campaigns-per-member

Each member's DISTINCT campaign names (from their own `Campaign` rows) on the
creators page + available to the dashboard.

- `aggregate.ts::aggregateMembers` already queries `prisma.campaign.findMany`
  for brands; extend the select to include `name` and build a per-member
  distinct campaign-name set (sorted) alongside the brand set.
- Populate the new `CommunityMemberRow.campaigns` / `.campaignCount` fields
  (added to `lib/community/types.ts`).
- Surface `campaigns` on `app/community/creators/page.tsx` (e.g. a "Campaigns"
  column / chips) and pass through `app/api/community/creators/route.ts`
  (it spreads the row, so it flows automatically once `aggregateMembers` sets it).

---

## Type contracts (already defined)

- `lib/community/types.ts` — `CommunityMemberRow` extended with
  `campaigns: string[]` + `campaignCount: number` (FIX 2). Existing
  `CommunityMemberRowWithEarnings`, `CommunityLeaderboardEntry`,
  `LeaderboardWindow` unchanged.
- `lib/community/dashboard-types.ts` — ALL 16 visuals' serialized shapes +
  bundles + the full `CommunityDashboardData` API response. Client charts import
  from here, NOT the `@/lib/community` barrel.

Type names (in `lib/community/dashboard-types.ts`):

| Group | Types |
|-------|-------|
| shared | `DashboardPlatform`, `DashboardWindow` |
| hero (16) | `KpiDelta`, `HeroKpis` |
| trends (1–4) | `ViewsByPlatformPoint`, `CadencePoint`, `EarningsPoint`, `NewMembersPoint`, `TrendsData` |
| creators (5–8) | `ActivitySplit`, `EngagementRow`, `MomentumRow`, `AvgViewsRow`, `CreatorsHealthData` |
| campaigns (9–12) | `CampaignPerformanceRow`, `CreatorsPerCampaignRow`, `BrandBreakdownRow`, `CampaignLeaderboardEntry`, `CampaignsData` |
| content (13–15) | `TopVideo`, `PlatformViewsSlice`, `ViewDistributionBucket`, `ContentData` |
| response | `CommunityDashboardData` |

---

## Data modules (parallel lanes — separate files, no collisions)

All under `lib/community/dashboard/`. Each is server-only (imports `prisma`),
reuses `toNum` from `@/lib/money` for any Decimal, and accepts `memberIds`
(resolved once via `getCommunityMemberIds`) so lanes never re-query memberships.

### `lib/community/dashboard/trends.ts` (visuals 1–4)

```ts
export async function aggregateTrends(
  memberIds: readonly string[],
  window: DashboardWindow,        // "30d" | "90d"
): Promise<TrendsData>;
```

- viewsByPlatform: `platformPost.findMany({ connectedAccount.userId in, postedAt >= start })`
  selecting `{ viewCount, platform, postedAt }`; bucket by UTC day + platform;
  zero-seed every day in the window; compute `total` per row.
- cadence: same PlatformPost rows, count per UTC day.
- earnings: PlatformPost pay-snapshot rows (mirror `aggregateMemberEarnings`'s
  per-video pay calc, de-duped by UnifiedVideo, attributed to the post's
  `postedAt` day) summed per UTC day. Leader-only.
- newMembers: `brandMembership.findMany({ brandId: communityId, joinedAt >= start })`
  → joined-per-day + running `cumulative` (seed cumulative with the count of
  members who joined BEFORE the window so the line starts at the right level).
  NOTE: needs `communityId` — pass it in OR fetch the joinedAt set in the route
  and hand the module the joinedAt list. Recommended signature variant:
  `aggregateTrends(memberIds, window, communityId)`.

### `lib/community/dashboard/creators-health.ts` (visuals 5–8)

```ts
export async function aggregateCreatorsHealth(
  memberIds: readonly string[],
  members: ReadonlyArray<{ creatorId: string; name: string | null; image: string | null }>,
  activeWindowDays?: number,      // default 30
): Promise<CreatorsHealthData>;
```

- One `platformPost.findMany` over members' connected accounts selecting
  `{ viewCount, likeCount, commentCount, postedAt, connectedAccount.userId, unifiedVideoLink }`.
- activity: per-member max `postedAt`; active when within `activeWindowDays`.
- engagement: per-member `(likes+comments)/views`, 0 when no views; sort desc.
- momentum: per-member last-7d vs prior-7d view sums by `postedAt`; sort by
  `|delta|` desc.
- avgViews: reuse `aggregateMemberViewStats` (de-duped video count) →
  `totalViews / videoCount`, 0 when no videos; sort desc.
- The `members` identity list (name/image) is passed in so rows render labels
  without re-querying `User`.

### `lib/community/dashboard/campaigns.ts` (visuals 9–12)

```ts
export async function aggregateCampaigns(
  memberIds: readonly string[],
): Promise<CampaignsData>;
```

- Attribution: `scheduledPost.findMany({ userId in, status: PUBLISHED, campaignId not null })`
  selecting `{ userId, campaign: { name }, targets: { platformPost: { viewCount, + pay snapshot } } }`.
  Group by `campaign.name` across members → views (sum linked
  `PlatformPost.viewCount`), videos (count attributed posts), earnings (pay
  snapshot per video, de-duped), `creatorCount` (distinct `userId`).
- performance: the grouped rows (sort desc by views).
- creatorsPerCampaign: project `{ campaign, creatorCount }`.
- brands: from `campaign.findMany({ userId in, brandId not null })` join the
  attributed views/earnings up to `brand.brandName`; `creatorCount` distinct.
- leaderboard: rank performance rows by views (1-based), expose earnings for
  client-side re-sort.
- toNum for all pay-snapshot Decimals.

### `lib/community/dashboard/content.ts` (visuals 13–15)

```ts
export async function aggregateContent(
  memberIds: readonly string[],
  members: ReadonlyArray<{ creatorId: string; name: string | null }>,
  topN?: number,                  // default 12
): Promise<ContentData>;
```

- One `platformPost.findMany` over members' connected accounts selecting
  `{ platformPostId, platform, mediaUrl, caption, viewCount, likeCount, commentCount, postedAt, connectedAccount.userId }`.
- topVideos: order by viewCount desc, take `topN`; map `mediaUrl` through
  `proxiedThumbUrl` (`lib/inspiration/thumbnail-proxy.ts`) → `thumbnailUrl`;
  attach `creatorName` from the `members` list.
- platformViews: sum viewCount + count videos by platform; compute `pct` of
  total (0 when total 0).
- viewDistribution: fixed buckets [0, 1–100, 100–1K, 1K–10K, 10K–100K, 100K–1M,
  1M+]; count posts per bucket.

### Module reuse / no-collision notes

- `getCommunityMemberIds` + `aggregateMembers` + `aggregateMemberEarnings` stay
  in `app/api/community/dashboard/aggregate.ts` (shared by creators route).
- New trend/health/campaign/content logic lives ONLY in the four new files so
  the four parallel lanes never edit the same file.
- Each module owns its own `platformPost.findMany`; the route runs them in
  `Promise.all` (acceptable duplication for lane independence; can be unified
  later if profiling demands it).

---

## API response shape

`GET /api/community/dashboard?window=30d|90d` (guarded by
`requireCommunityLeader`, zod-parse `window`, default `30d`) returns
`CommunityDashboardData`:

```ts
{
  communityName: string;
  window: "30d" | "90d";
  hero: HeroKpis;                 // visual 16 (deltas) + totals
  trends: TrendsData;             // visuals 1–4
  creators: CreatorsHealthData;   // visuals 5–8
  campaigns: CampaignsData;       // visuals 9–12
  content: ContentData;           // visuals 13–15
  members: CommunityMemberRowWithEarnings[]; // table
  leaderboard: CommunityLeaderboardEntry[];  // existing leaderboard comp
}
```

Empty community → 200 with a fully zeroed shape (mirror the current early
return; every bundle returns empty arrays / zeroed donut + zero-seeded series).

Route orchestration:

```ts
const leader = await requireCommunityLeader();           // 403 guard
const window = windowSchema.parse(...);                  // "30d" | "90d"
const memberIds = await getCommunityMemberIds(leader.communityId);
if (memberIds.length === 0) return zeroed;
const members = /* identities for content/health label maps */;
const [rows, earnings, trends, health, campaigns, content, hero] =
  await Promise.all([
    aggregateMembers(memberIds, "all"),
    aggregateMemberEarnings(memberIds),
    aggregateTrends(memberIds, window, leader.communityId),
    aggregateCreatorsHealth(memberIds, members),
    aggregateCampaigns(memberIds),
    aggregateContent(memberIds, members),
    aggregateHeroKpis(memberIds, leader.communityId), // 30d vs prior 30d
  ]);
```

`aggregateHeroKpis` (visual 16) lives in `trends.ts` (it's period-over-period
on the same series sources) and returns `HeroKpis`.

---

## Components (client, recharts wrappers)

Under `app/community/dashboard/`. Charts import types from
`@/lib/community/dashboard-types` and constants from `@/lib/community/constants`
(NEVER the barrel). All use `ResponsiveContainer`, themed colors (CSS vars +
small `PLATFORM_COLORS` palette), axis labels, tooltips, empty states. Mirror
the existing `CommunityCharts.tsx` `ChartCard`/`GlassCard` style.

- `DashboardCharts.tsx` — lazy-loaded (`dynamic({ ssr: false })`) barrel that
  renders the chart sections; or split per section:
  - `TrendsSection.tsx` — visuals 1–4 (stacked area, bar cadence, earnings area,
    new-members area). Needs a stacked `AreaChart` with three platform series.
  - `CreatorsSection.tsx` — visuals 5–8 (activity donut, engagement bar list,
    momentum ▲/▼ list, avg-views bar).
  - `CampaignsSection.tsx` — visuals 9–12 (perf table/bar, creators-per-campaign
    bar, brand breakdown, campaign leaderboard).
  - `ContentSection.tsx` — visuals 13–15 (top-videos thumbnail grid, platform
    donut, view-distribution histogram).
- `HeroKpiRow.tsx` — 4 KPI cards with ▲/▼ delta pills (visual 16).
- New shared chart primitives if needed: `palette.ts` (PLATFORM_COLORS:
  IG #E1306C / TikTok #00F2EA / YouTube #FF0000, plus a sequential palette),
  `Donut.tsx`, `DeltaPill.tsx`, `MiniStat.tsx`.
- `page.tsx` — orchestrates: fetch `?window=`, window toggle (30d/90d), render
  `HeroKpiRow` → Trends → Creators → Campaigns → Content → existing
  `CommunityLeaderboard` → members table (now with a Campaigns column).

---

## Layout / Information Architecture

Top-to-bottom, strong hierarchy (not a flat grid of identical cards):

1. **Header** — community name + member count + window toggle (30d / 90d) +
   refresh.
2. **Hero KPI row** (visual 16) — 4 large cards: Members · Videos · Views ·
   Earnings, each with the 30d-vs-prior-30d ▲/▼ delta pill. Visually dominant.
3. **Trends** (1–4) — full-width stacked views-by-platform area as the lead
   chart, then a 3-up row: posting cadence, earnings over time, new members.
4. **Creators** (5–8) — activity donut + avg-views bar in a 2-up; engagement +
   momentum as ranked lists beside them.
5. **Campaigns** (9–12) — per-campaign performance (the leader's core lens) as
   the lead, with creators-per-campaign, brand breakdown, and campaign
   leaderboard around it.
6. **Content / Platform** (13–15) — top-videos thumbnail grid (hero visual of
   this section), platform donut + view-distribution histogram beside it.
7. **Leaderboard** (existing `CommunityLeaderboard`, kept) + **Members table**
   (now with Campaigns column from FIX 2).

A `/bolder` → `/overdrive` → `/critique` pass runs AFTER this. Build clean,
confident, readable UI with real visual hierarchy; leave room for the polish
pass to amplify.
