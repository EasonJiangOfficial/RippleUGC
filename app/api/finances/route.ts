/**
 * GET /api/finances — earnings data for the authenticated user
 *
 * Calculates earnings from ALL synced PlatformPosts on connected accounts
 * linked to campaigns with payment settings. Videos matched across platforms
 * (via UnifiedVideo) are grouped and paid ONCE on the best (most-viewed)
 * platform.
 *
 * Pay rates are read from the per-PlatformPost SNAPSHOT fields (locked in at
 * sync time) so changes to a campaign's payment settings only affect newly-
 * synced posts. Manual overrides on any post short-circuit the calculation.
 *
 * Totals use the CANONICAL aggregate pay model (lib/pay-aggregate.ts) — the
 * same math the pay cycle pays out: per-video gated base pay + per-video CPM,
 * plus ONE aggregate view bonus per campaign matched on the summed
 * non-excluded best-platform views. The bonus is NEVER applied per video
 * (Codex MEDIUM, PR #280); it is exposed as its own per-campaign line in
 * `campaignEarnings`.
 *
 * Dates: a cross-platform group has ONE canonical date — `best.postedAt`,
 * the posting time of its best (most-viewed) platform row. That row already
 * drives the rate snapshot, the campaign attribution and the bonus tier-table
 * choice (and is exactly what lib/pay-cycle-service.ts feeds
 * computeAggregatePay), so month membership and the row's reported `postedAt`
 * use the SAME field. Keying membership off a different row's date could
 * aggregate a month-straddling group under one date but bucket it under
 * another (Bugbot MEDIUM, PR #280).
 *
 * summary.thisMonth anchors to the EFFECTIVE END of the requested window:
 * with no `end` bound (All Time / rolling windows) it is the current calendar
 * month, as before; with a historical `end` it is the most recent calendar
 * month OF THE WINDOW — otherwise a historical range always reads "$0 This
 * Month" beside a non-zero Total Earned (Bugbot LOW, PR #280). /finances no
 * longer shows it (2026-10-20, one home per figure: the earnings calendar owns
 * per-month earnings); it stays in the payload for other readers.
 *
 * Returns:
 *   - summary: totalEarned, thisMonth, avgPerVideo, totalVideos
 *   - earnings: per-video breakdown with campaign, views, base pay, CPM,
 *               isManualOverride (per-row `bonus` is always 0 — aggregate)
 *   - campaignEarnings: per-campaign aggregate lines (base, CPM, the ONE
 *               aggregate bonus + mode + reconciling bonusDelta, total) for
 *               the requested window
 *   - campaigns: list of campaigns with payment info (for filters)
 *   - contentRows: every synced group in scope (paid or not) for content metrics
 */
import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { resolveActingUserId } from "@/lib/community";
import { filterSessionControlledCampaigns } from "@/lib/community/session-scope";
import { prisma } from "@/lib/prisma";
import { isOrgRootBrandCampaign } from "@/lib/campaigns/creator-scope";
import { toNum, toNumOrNull, roundCents } from "@/lib/money";
import { hasCpmComponent, sanitizeCpmTiers, type CpmTier } from "@/lib/pay-cpm";
import {
  resolveRowRate,
  computeAggregatePay,
  cpmPayForRate,
  resolveViewAggregationMode,
  groupPayViews,
  type AggregateVideoInput,
  type FallbackRate,
  type ViewBonus,
} from "@/lib/pay-aggregate";
import { pickPreferredOverrideRow } from "@/lib/override-source";
import {
  buildProjection,
  PROJ_GRANULARITIES,
  type ProjGranularity,
} from "@/lib/finances/creator-projection";
import { dropCrossRailCopies } from "@/lib/finances/cross-rail-dedupe";
import {
  getPlatformAvgPerVideo,
  priorPayByDeal,
} from "@/lib/finances/platform-rate";
import { startOfMonth } from "date-fns";

interface ContentRow {
  postedAt: string;
  totalViews: number;
  /** The deal the post counts toward (the calendar's missed-target math). */
  campaignId: string;
  campaignName: string;
  description: string;
  excluded: boolean;
}

interface EarningRow {
  id: string;
  description: string;
  postedAt: string;
  campaignId: string | null;
  campaignName: string;
  videoFilename: string;
  totalViews: number;
  basePay: number;
  /**
   * Always 0 — the view bonus is a per-campaign AGGREGATE line (see
   * `campaignEarnings`), never per-video. Kept for response-shape back-compat.
   */
  bonus: number;
  /** Per-video CPM earnings (lib/pay-cpm.ts) — 0 when no CPM component. */
  cpm: number;
  totalEarned: number;
  /** Campaign-computed pay, ignoring any override or ignore flag. */
  computedAmount: number;
  excluded: boolean;
  tier: string | null;
  isManualOverride: boolean;
  /**
   * Who set the current override — "BRAND" locks the row against creator edits
   * (the post-payment route 403s any override change OR exclude on it); "SELF"
   * / null stay creator-editable. Drives the finances modal's read-only state.
   */
  overrideSource: string | null;
  /** Raw override dollar amount, or null when none is set. */
  paymentOverride: number | null;
  scheduledPostId: string | null;
  targets: {
    platform: string;
    username: string;
    viewCount: number | null;
    platformPostId: string | null;
  }[];
}

/** One per-campaign aggregate line — mirrors lib/pay-aggregate semantics. */
interface CampaignEarningsLine {
  campaignId: string;
  campaignName: string;
  /** Count of non-excluded videos feeding this campaign's aggregate. */
  videoCount: number;
  /** Summed non-excluded best-platform views (what the bonus matched on). */
  totalViews: number;
  /** Per-video base pay sum + manual overrides. */
  basePay: number;
  /** Sum of per-video CPM earnings. */
  cpm: number;
  /** The ONE aggregate view bonus matched on totalViews. */
  bonus: number;
  bonusMode: string;
  /**
   * The amount the aggregate bonus adds ON TOP of this campaign's per-video
   * rows (sum of row `totalEarned`): STACK → the full bonus; REPLACE →
   * max(0, bonus − base-pay sum), since REPLACE only pays the bonus where it
   * exceeds the base sum. The client's trend chart and CSV export add this
   * per-campaign delta to the per-row sums so their totals reconcile exactly
   * with summary.totalEarned for any window (Bugbot MEDIUM, PR #280).
   */
  bonusDelta: number;
  /** The canonical campaign total — the same number a pay cycle would pay. */
  totalEarned: number;
}

// ─── Projected income (DISPLAY ONLY — never feeds payouts) ───────────────────
//
// Additive payload computed only when the client sends `projGranularity`
// (+ `projStart`/`projEnd` for bounded granularities). `buildProjection` and
// its payload types now live in lib/finances/creator-projection.ts so the
// daily Discord rundown runs the SAME function over the SAME inputs and can
// never drift from the number a creator reads on their finances page.

export async function GET(req: NextRequest) {
  const {
    actingUserId: userId,
    scopeOrgId,
    impersonating,
    error,
  } = await resolveActingUserId();
  if (error) return error;

  const { searchParams } = new URL(req.url);
  const campaignFilter = searchParams.get("campaignId");
  const startDate = searchParams.get("start");
  const endDate = searchParams.get("end");

  if (startDate && isNaN(new Date(startDate).getTime())) {
    return NextResponse.json({ error: "Invalid start date" }, { status: 400 });
  }
  if (endDate && isNaN(new Date(endDate).getTime())) {
    return NextResponse.json({ error: "Invalid end date" }, { status: 400 });
  }

  // ── Projection params (additive — absent = byte-identical behavior) ──────
  const projGranularityRaw = searchParams.get("projGranularity");
  let projGranularity: ProjGranularity | null = null;
  let projStart: Date | null = null;
  let projEnd: Date | null = null;
  if (projGranularityRaw !== null) {
    if (!(PROJ_GRANULARITIES as readonly string[]).includes(projGranularityRaw)) {
      return NextResponse.json(
        { error: "Invalid projGranularity" },
        { status: 400 },
      );
    }
    projGranularity = projGranularityRaw as ProjGranularity;
    if (projGranularity !== "all") {
      const rawStart = searchParams.get("projStart");
      const rawEnd = searchParams.get("projEnd");
      projStart = rawStart ? new Date(rawStart) : null;
      projEnd = rawEnd ? new Date(rawEnd) : null;
      if (
        !projStart ||
        !projEnd ||
        isNaN(projStart.getTime()) ||
        isNaN(projEnd.getTime()) ||
        projEnd.getTime() <= projStart.getTime()
      ) {
        return NextResponse.json(
          { error: "Invalid projection period" },
          { status: 400 },
        );
      }
    }
  }

  // Get all campaigns with payment settings for this user. The campaign data
  // is now used ONLY for the campaigns list (filter dropdown) and as a
  // fallback for legacy posts that have no snapshot recorded — earnings calc
  // pulls rates from the PlatformPost snapshot fields.
  const allUserCampaigns = await prisma.campaign.findMany({
    where: {
      userId: userId!,
      ...(campaignFilter ? { id: campaignFilter } : {}),
    },
    select: {
      id: true,
      name: true,
      masterCampaignId: true,
      paymentPerVideo: true,
      basePayMinViews: true,
      viewBonuses: true,
      viewBonusMode: true,
      cpmRate: true,
      cpmViewUnit: true,
      cpmCapViews: true,
      cpmTiers: true,
      cpmMode: true,
      cpmMinViews: true,
      tierEvaluationMode: true,
      // Stack 2: HIGHEST|COMBINED cross-platform view aggregation.
      viewAggregationMode: true,
      // Projection-only fields (additive — unused by the earnings calc).
      brandId: true,
      createdAt: true,
      dailyVideos: true,
      archivedAt: true,
      isMaster: true,
      // Money Lost estimate: the deal's own pay terms (rate level 3).
      retainerEnabled: true,
      retainerAmount: true,
      // Exclude soft-disconnected accounts (disconnectedAt set): a reconnect
      // mints a NEW ConnectedAccount, and the OLD account can still hold a
      // duplicate PlatformPost for the same platformPostId (per-account unique).
      // Summing both double-counts that video's earnings (display-only bug: the
      // pay cycle already filters disconnectedAt:null, so the surfaces diverge).
      // This drives accountIds → both the PlatformPost and PostTarget reads.
      connectedAccounts: {
        where: { disconnectedAt: null },
        select: { id: true },
      },
    },
    orderBy: { name: "asc" },
  });

  // Dual-account F1 (task #75 D3): exclude the org's ROOT program campaign
  // (userId === brandId) from the entire creator finances surface — it must not
  // appear in the campaigns filter dropdown, seed the connectedAccount→campaign
  // fallback-rate map, or be projected. Every `userId: userId!` row shares the
  // acting user's id, so for an isCreatorEnabled brand owner the org-root row is
  // the only one this predicate removes; a no-op for pure creators.
  const ownCampaigns = allUserCampaigns.filter(
    (c) => !isOrgRootBrandCampaign({ userId: userId!, brandId: c.brandId }),
  );

  // Impersonation scope (TENANT-BOUND): when a leader "views as" a member M who
  // also belongs to another brand B, none of M's OTHER-brand pay configs,
  // overrides, per-video earnings, aggregates or totals may leak to the leader.
  // Scope the campaign set to those OWNED by the org the "View as" session is
  // bound to (`scopeOrgId`): brand-linked rows whose brandId matches, plus
  // standalone-master replicas (brandId null) whose master belongs to that org.
  // EVERYTHING below derives from `campaigns` (accountIds → posts → aggregates →
  // totals → projection), so this one filter scopes the whole payload. `userId`
  // is synthesized as the acting user's id (every row here shares it, per the
  // `where: { userId }` query). No-op when not impersonating → a normal
  // creator's finances are byte-identical.
  const allowedIds = impersonating
    ? new Set(
        (
          await filterSessionControlledCampaigns(
            scopeOrgId!,
            ownCampaigns.map((c) => ({
              id: c.id,
              userId: userId!,
              brandId: c.brandId,
              masterCampaignId: c.masterCampaignId,
            })),
          )
        ).map((a) => a.id),
      )
    : null;
  const scopedCampaigns = allowedIds
    ? ownCampaigns.filter((c) => allowedIds.has(c.id))
    : ownCampaigns;
  // The calendar is a current-deal lens, including when viewing a past month.
  // Other finance callers retain historical earnings and the existing bounded
  // projection policy. Filter before account, post, bonus and loss reads so
  // every figure in the calendar derives from the same eligible deal set.
  const campaigns = searchParams.get("activeDeals") === "1"
    ? scopedCampaigns.filter((c) => !c.isMaster && c.archivedAt === null)
    : scopedCampaigns;

  // Per-deal daily targets + pay terms for the calendar's "Money Lost"
  // ESTIMATE (lib/finances/earnings-calendar.ts computeMissedEarnings).
  // Display only: nothing here feeds a total or a payout.
  // Master campaigns are administrative templates, never a creator's daily
  // posting obligation. Keep them in `campaigns` for historical money rows.
  const dealTargets = campaigns.filter((c) => !c.isMaster).map((c) => ({
    campaignId: c.id,
    dailyVideos: c.dailyVideos,
    createdAt: c.createdAt.toISOString(),
    archivedAt: c.archivedAt ? c.archivedAt.toISOString() : null,
    paymentPerVideo: toNum(c.paymentPerVideo),
    retainerEnabled: c.retainerEnabled,
    retainerAmount: toNumOrNull(c.retainerAmount),
  }));

  // Build a map of connectedAccountId → campaign identity + fallback rate.
  // The fallback is used ONLY when a PlatformPost has no snapshot (legacy
  // data) — primary source is the snapshot on each post (resolveRowRate).
  const accountToCampaign = new Map<
    string,
    {
      id: string;
      name: string;
      fallback: FallbackRate;
      /** Stack 2: HIGHEST (default) | COMBINED cross-platform view aggregation. */
      viewAggregationMode: string | null;
    }
  >();
  for (const c of campaigns) {
    const fallback: FallbackRate = {
      // paymentPerVideo / cpmRate are Decimal money columns — collapse at
      // the boundary.
      paymentPerVideo: toNum(c.paymentPerVideo),
      basePayMinViews: c.basePayMinViews,
      viewBonuses: (c.viewBonuses as ViewBonus[] | null) ?? [],
      viewBonusMode: c.viewBonusMode,
      cpmRatePerUnit: toNumOrNull(c.cpmRate),
      cpmViewUnit: c.cpmViewUnit ?? 1000,
      cpmCapViews: c.cpmCapViews ?? null,
      cpmTiers: sanitizeCpmTiers((c.cpmTiers as CpmTier[] | null) ?? null),
      cpmMode: c.cpmMode ?? "ADD",
      cpmMinViews: c.cpmMinViews ?? null,
      tierEvaluationMode: c.tierEvaluationMode ?? "PER_VIDEO",
    };
    for (const acc of c.connectedAccounts) {
      accountToCampaign.set(acc.id, {
        id: c.id,
        name: c.name,
        fallback,
        viewAggregationMode: c.viewAggregationMode ?? null,
      });
    }
  }

  const accountIds = [...accountToCampaign.keys()];

  // The calendar's loss read only (lossRates=1): Ripple's average (rate
  // level 5) and this creator's per-deal pay sums from BEFORE the read's
  // start (the all-time part of levels 2 and 4). Narrow reads, display only;
  // each degrades to null on failure instead of failing the response.
  const lossExtras =
    searchParams.get("lossRates") === "1"
      ? await Promise.all([
          getPlatformAvgPerVideo(),
          startDate
            ? priorPayByDeal({
                accountToDeal: accountToCampaign,
                before: new Date(startDate),
              })
            : Promise.resolve({}),
        ]).then(([platformAvgPerVideo, priorRates]) => ({
          platformAvgPerVideo,
          priorRates,
        }))
      : {};
  if (accountIds.length === 0) {
    // A campaign with no connected accounts still has a meaningful PROJECTED
    // number (max posts × base pay) — include the projection when requested.
    const projection = projGranularity
      ? await buildProjection({
          userId: userId!,
          campaigns,
          granularity: projGranularity,
          projStart,
          projEnd,
          currentByCampaign: new Map(),
          now: new Date(),
        })
      : null;
    return NextResponse.json({
      summary: { totalEarned: 0, thisMonth: 0, avgPerVideo: 0, totalVideos: 0 },
      earnings: [],
      contentRows: [],
      campaignEarnings: [],
      campaigns: campaigns.map((c) => ({ id: c.id, name: c.name })),
      dealTargets,
      ...lossExtras,
      ...(projection ? { projection } : {}),
    });
  }

  // Get ALL synced PlatformPosts for those accounts (these are the real posted videos)
  const syncedPosts = await prisma.platformPost.findMany({
    where: {
      connectedAccountId: { in: accountIds },
      // Defense in depth: never sum a soft-disconnected account's posts, even if
      // one leaked into accountIds. accountIds is already filtered to live
      // accounts above, but the pay cycle (pay-cycle-service.ts) also filters
      // connectedAccount.disconnectedAt:null on its post read, so mirror it here
      // to keep the display and payout surfaces provably in agreement.
      connectedAccount: { disconnectedAt: null },
      // Only count video types (not images/carousels)
      mediaType: { in: ["VIDEO", "REELS", "REEL"] },
      ...(startDate || endDate
        ? {
            postedAt: {
              ...(startDate ? { gte: new Date(startDate) } : {}),
              ...(endDate ? { lte: new Date(endDate) } : {}),
            },
          }
        : {}),
    },
    orderBy: { postedAt: "desc" },
    select: {
      id: true,
      platform: true,
      platformPostId: true,
      // Clip identity across rails (lib/finances/cross-rail-dedupe.ts).
      permalinkUrl: true,
      caption: true,
      mediaUrl: true,
      viewCount: true,
      likeCount: true,
      commentCount: true,
      postedAt: true,
      excludeFromEarnings: true,
      // CREATOR-SIDE SPLIT for "Mark Irrelevant" (brand-side lens): the row
      // STAYS in the creator's earnings list (their video lists keep the
      // post), but it pays $0 — creator earnings derive from the same posts
      // the brand pays for, and the brand will never pay an irrelevant one.
      // Composed into `excluded` below, exactly like excludeFromEarnings.
      markedIrrelevantAt: true,
      connectedAccountId: true,
      paymentPerVideoSnapshot: true,
      basePayMinViewsSnapshot: true,
      viewBonusesSnapshot: true,
      viewBonusModeSnapshot: true,
      cpmRateSnapshot: true,
      cpmViewUnitSnapshot: true,
      cpmCapViewsSnapshot: true,
      cpmTiersSnapshot: true,
      cpmModeSnapshot: true,
      cpmMinViewsSnapshot: true,
      tierEvaluationModeSnapshot: true,
      manualEarningsOverride: true,
      overrideSource: true,
      connectedAccount: {
        select: { platform: true, username: true },
      },
      unifiedVideoLink: {
        select: { unifiedVideoId: true },
      },
    },
  });

  // A boosted deal's PARTNER account and the creator's Post-for-Me account
  // share a handle, so both rails import the same clip. Count it once.
  const allPosts = dropCrossRailCopies(syncedPosts);

  // Group posts by UnifiedVideo (matched cross-platform) or standalone
  const groupedByUnified = new Map<string, typeof allPosts>();
  const standalonePosts: typeof allPosts = [];

  for (const post of allPosts) {
    const uvId = post.unifiedVideoLink?.unifiedVideoId;
    if (uvId) {
      const group = groupedByUnified.get(uvId) ?? [];
      group.push(post);
      groupedByUnified.set(uvId, group);
    } else {
      standalonePosts.push(post);
    }
  }

  type Post = (typeof allPosts)[number];

  /**
   * The single override-carrying post whose amount + source represent the whole
   * group. MONEY-SAFETY (override attribution round 4): a BRAND-set override
   * ALWAYS wins over a SELF/legacy-null one, so a creator can never shadow the
   * brand's amount by self-overriding another platform of the same video. Only
   * when no member carries a BRAND override do we fall back to the FIRST non-null
   * override in stable order — writers propagate one value+source to every
   * linked post, so within a single source this is deterministic and matches how
   * the override API writes the same value to every linked post anyway.
   */
  function pickGroupOverridePost(posts: Post[]): Post | null {
    // Deterministic + BRAND-preferred (shared with buildVideoEarningsBreakdown
    // and the pay cycle so every engine resolves the SAME group decision even
    // for a legacy group carrying divergent overrides): among the members that
    // carry an override, prefer BRAND, then later postedAt, then smaller id.
    const withOverride = posts.filter(
      (p) =>
        p.manualEarningsOverride !== null &&
        p.manualEarningsOverride !== undefined,
    );
    return pickPreferredOverrideRow(withOverride);
  }

  /** The override amount for a group of posts — brand-preferred (see
   *  pickGroupOverridePost). manualEarningsOverride is a Decimal money column
   *  (audit P1-8). null when no member carries an override. */
  function pickGroupOverride(posts: Post[]): number | null {
    const p = pickGroupOverridePost(posts);
    return p ? toNumOrNull(p.manualEarningsOverride) : null;
  }

  /** The attribution of the group's override — the source of the SAME
   *  override-carrying post pickGroupOverride returns (brand-preferred). null
   *  when no override is set. */
  function pickGroupOverrideSource(posts: Post[]): string | null {
    const p = pickGroupOverridePost(posts);
    return p ? p.overrideSource ?? null : null;
  }

  // Build earnings rows — one per video (or unified group) — and, in
  // parallel, the per-campaign AggregateVideoInput lists that feed the
  // canonical pay helper. EVERY group feeds its campaign's aggregate (its
  // views count toward the bonus aggregate, exactly like the pay cycle) even
  // when the group has no payable component and is hidden from the rows.
  const earnings: EarningRow[] = [];
  const contentRows: ContentRow[] = [];
  const aggregateInputs = new Map<string, AggregateVideoInput[]>();
  const monthInputs = new Map<string, AggregateVideoInput[]>();
  // summary.thisMonth anchors to the EFFECTIVE END of the requested window
  // (Bugbot LOW, PR #280): no `end` bound or an end in the future → the
  // current calendar month, exactly as before; a HISTORICAL `end` → the most
  // recent calendar month OF THE WINDOW, so a custom past range never shows
  // "$0 This Month" beside a non-zero Total Earned. The upper bound needs no
  // re-check here — the DB query already filtered rows past `end`.
  const now = new Date();
  const windowEnd = endDate ? new Date(endDate) : null;
  const monthStart = startOfMonth(
    windowEnd && windowEnd < now ? windowEnd : now,
  );

  /** Process one video group (cross-platform or standalone) into a row + aggregate input. */
  function processGroup(posts: Post[], earningId: string): void {
    if (posts.length === 0) return; // empty group safety
    // Best (most-viewed) platform row drives the pay structure AND the
    // campaign attribution — a video is paid ONCE, on its best platform.
    // Equal-view ties break on the stable post id so `best` (and the dealKey
    // sourced from it) is deterministic across surfaces (F3).
    const best = posts.reduce((a, b) =>
      b.viewCount > a.viewCount ||
      (b.viewCount === a.viewCount && b.id > a.id)
        ? b
        : a,
    );
    const campaign = accountToCampaign.get(best.connectedAccountId);
    if (!campaign) return;

    const rate = resolveRowRate(best, campaign.fallback);
    // Stack 2: the group's PAYABLE views — best-platform max under HIGHEST
    // (byte-identical to the historical rule), the platform SUM under
    // COMBINED. The best row still supplies rate/override/dealKey/postedAt.
    const payViews = groupPayViews(
      posts.map((p) => p.viewCount),
      resolveViewAggregationMode(campaign),
    );
    const override = pickGroupOverride(posts);
    const overrideSource = pickGroupOverrideSource(posts);
    // A brand-side "Mark Irrelevant" flag composes with excludeFromEarnings:
    // either one zeroes the group's pay AND drops its views from the bonus
    // aggregate (the row stays listed so the creator sees the $0/excluded
    // state mirroring the brand lens).
    const excluded = posts.some(
      (p) => p.excludeFromEarnings || p.markedIrrelevantAt != null,
    );
    const firstPost = posts[0];

    const input: AggregateVideoInput = {
      bestViews: payViews,
      rate,
      override: override === null ? null : new Prisma.Decimal(override),
      excluded,
      postedAt: best.postedAt,
      dealKey: best.id,
    };
    const inputs = aggregateInputs.get(campaign.id) ?? [];
    inputs.push(input);
    aggregateInputs.set(campaign.id, inputs);
    // CANONICAL group date = best.postedAt — the same field the aggregate
    // input above (and lib/pay-cycle-service.ts) uses, and the date the row
    // reports below. Month membership MUST key off the same date or a
    // cross-platform group straddling a month boundary gets aggregated under
    // one date but counted under another (Bugbot MEDIUM, PR #280).
    if (best.postedAt >= monthStart) {
      const month = monthInputs.get(campaign.id) ?? [];
      month.push(input);
      monthInputs.set(campaign.id, month);
    }

    contentRows.push({
      postedAt: best.postedAt.toISOString(),
      totalViews: payViews,
      campaignId: campaign.id,
      campaignName: campaign.name,
      description: firstPost.caption ?? "Untitled video",
      excluded,
    });

    // Hide rows that have no payment AND no override AND no bonuses AND no
    // CPM component configured (their views still fed the aggregate above).
    if (
      override === null &&
      rate.paymentPerVideo === 0 &&
      rate.viewBonuses.length === 0 &&
      !hasCpmComponent({ ratePerUnit: rate.cpmRatePerUnit, tiers: rate.cpmTiers })
    ) {
      return;
    }

    // This video's OWN contribution (no aggregate bonus): gated base pay +
    // per-video CPM. Matches computeAggregatePay exactly (override wins →
    // no base/CPM; CPM is not gated by min-views). Decimal money math.
    const base =
      payViews >= rate.basePayMinViews
        ? new Prisma.Decimal(rate.paymentPerVideo)
        : new Prisma.Decimal(0);
    const cpmDec = cpmPayForRate(payViews, rate);
    // Campaign-default earning, regardless of override / ignore flag — the
    // UI shows what the post would pay if the override were cleared.
    const computedAmount = roundCents(toNum(base.plus(cpmDec)));

    const isManualOverride = override !== null;
    const basePay = isManualOverride ? override! : roundCents(toNum(base));
    const cpm = isManualOverride ? 0 : roundCents(toNum(cpmDec));
    const totalEarned = excluded
      ? 0
      : isManualOverride
        ? override!
        : computedAmount;

    earnings.push({
      id: earningId,
      description: firstPost.caption ?? "Untitled video",
      // Canonical group date (see month-membership comment above): the best
      // row's postedAt, NOT the first row's — keeps the date the client
      // charts/exports consistent with the date the aggregates used.
      postedAt: best.postedAt.toISOString(),
      campaignId: campaign.id,
      campaignName: campaign.name,
      videoFilename: "",
      // The PAYABLE views (combined sum under COMBINED) — what the base gate
      // and CPM priced above, so the row reconciles with its dollars.
      totalViews: payViews,
      basePay,
      bonus: 0,
      cpm,
      totalEarned,
      computedAmount,
      excluded,
      tier: isManualOverride ? "Manual" : null,
      isManualOverride,
      overrideSource,
      paymentOverride: override,
      scheduledPostId: null,
      targets: posts.map((p) => ({
        platform: p.platform,
        username: p.connectedAccount.username,
        viewCount: p.viewCount,
        platformPostId: p.platformPostId,
      })),
    });
  }

  for (const [uvId, posts] of groupedByUnified) processGroup(posts, uvId);
  for (const post of standalonePosts) processGroup([post], post.id);

  // Look up scheduledPostId for each earning via PostTarget
  const postTargets = await prisma.postTarget.findMany({
    where: {
      connectedAccountId: { in: accountIds },
      platformPostId: { not: null },
    },
    select: {
      connectedAccountId: true,
      platformPostId: true,
      scheduledPostId: true,
    },
  });

  // Build lookup: "connectedAccountId:platformPostId" → scheduledPostId
  const targetToScheduledPost = new Map<string, string>();
  for (const t of postTargets) {
    if (t.platformPostId) {
      targetToScheduledPost.set(`${t.connectedAccountId}:${t.platformPostId}`, t.scheduledPostId);
    }
  }

  // Attach scheduledPostId to each earning row
  for (const earning of earnings) {
    for (const target of earning.targets) {
      const matchingPost = allPosts.find(
        (p) => p.platformPostId === target.platformPostId && p.platform === target.platform
      );
      if (matchingPost) {
        const key = `${matchingPost.connectedAccountId}:${matchingPost.platformPostId}`;
        const spId = targetToScheduledPost.get(key);
        if (spId) {
          earning.scheduledPostId = spId;
          break;
        }
      }
    }
  }

  // Sort by postedAt desc
  earnings.sort(
    (a, b) => new Date(b.postedAt).getTime() - new Date(a.postedAt).getTime()
  );

  // Per-campaign aggregates — the canonical creator totals. Money stays in
  // Decimal until the final per-line roundCents at this API boundary.
  const campaignNameById = new Map(campaigns.map((c) => [c.id, c.name]));
  const campaignEarnings: CampaignEarningsLine[] = [];
  let totalEarnedDec = new Prisma.Decimal(0);
  for (const [campaignId, inputs] of aggregateInputs) {
    const agg = computeAggregatePay(inputs);
    totalEarnedDec = totalEarnedDec.plus(agg.totalPay);
    // What the per-video rows for this campaign sum to (gated base + CPM +
    // overrides, all Decimal) — the bonusDelta is whatever the canonical
    // aggregate total pays ABOVE that, i.e. the bonus component the rows
    // cannot carry (STACK: the full bonus; REPLACE: max(0, bonus − baseSum)).
    const rowSum = agg.basePaySum.plus(agg.overrideSum).plus(agg.cpmPay);
    campaignEarnings.push({
      campaignId,
      campaignName: campaignNameById.get(campaignId) ?? "",
      videoCount: agg.videoCount,
      totalViews: agg.totalViews,
      basePay: roundCents(toNum(agg.basePay)),
      cpm: roundCents(toNum(agg.cpmPay)),
      bonus: roundCents(toNum(agg.bonusPay)),
      bonusMode: agg.bonusMode,
      bonusDelta: roundCents(toNum(agg.totalPay.minus(rowSum))),
      totalEarned: roundCents(toNum(agg.totalPay)),
    });
  }
  campaignEarnings.sort((a, b) => b.totalEarned - a.totalEarned);

  // This-month total: the same aggregate formula over this month's groups
  // only (the bonus re-matches on the month's summed views).
  let thisMonthDec = new Prisma.Decimal(0);
  for (const [, inputs] of monthInputs) {
    thisMonthDec = thisMonthDec.plus(computeAggregatePay(inputs).totalPay);
  }

  const totalEarned = roundCents(toNum(totalEarnedDec));
  const thisMonth = roundCents(toNum(thisMonthDec));
  // Video tally / average count VISIBLE, non-excluded rows (matches the UI).
  const totalVideos = earnings.filter((e) => !e.excluded).length;
  const avgPerVideo = totalVideos > 0 ? roundCents(totalEarned / totalVideos) : 0;

  // Display-only projection block — computed only when the client sends
  // projection params (requests without them keep the original payload).
  const projection = projGranularity
    ? await buildProjection({
        userId: userId!,
        campaigns,
        granularity: projGranularity,
        projStart,
        projEnd,
        currentByCampaign: new Map(
          campaignEarnings.map((l) => [l.campaignId, l.totalEarned]),
        ),
        now,
      })
    : null;

  return NextResponse.json({
    summary: { totalEarned, thisMonth, avgPerVideo, totalVideos },
    earnings,
    contentRows,
    campaignEarnings,
    campaigns: campaigns.map((c) => ({ id: c.id, name: c.name })),
    dealTargets,
    ...lossExtras,
    ...(projection ? { projection } : {}),
  });
}
