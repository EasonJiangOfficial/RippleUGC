/**
 * Daily per-creator Discord digest — composition core (pure-ish; server-only).
 *
 * ── WHAT THE RUNDOWN SHOWS (owner, 2026-08-18) ──────────────────────────────
 * Five sections, in this order, and nothing else: roadmap items (only when the
 * creator has some), projected income this month, projected income today, the
 * videos to film today per deal, and weekly goals. Views, "posted yesterday",
 * the Wins / breakout-post section, the to-do list and the attached summary
 * card were all cut deliberately — do not re-add one because it "looks empty".
 * `totalViews` is still GATHERED (the worker snapshots it for continuity) but
 * is never rendered.
 *
 * `buildCreatorDigest` gathers ONE creator's day-over-day numbers by reusing the
 * exact helpers the dashboards use (so the digest reconciles with what the
 * leader sees):
 *   - views + videos posted → aggregateMemberViewStats (PlatformPost.viewCount)
 *   - to-dos (leader-assigned + self) → getCreatorTodosForLeader + getSelfTodosForCreator
 *   - roadmap steps left + POSITION → getMemberRoadmapProgressForLeader
 *
 * The "+X since yesterday" view delta is the ONLY thing not derivable from live
 * data: PlatformPost.viewCount is a cumulative counter with no history, so we
 * diff today's total against the most recent CreatorViewSnapshot. We also pull a
 * short WINDOW of recent snapshots to derive the creator's typical daily view
 * gain, so the digest can add a qualitative read ("doing well / about the same /
 * down") — see `classifyViewPerformance`. The worker advances today's snapshot
 * only on a QUIET day (no gain to lose) or AFTER a delivered digest — never
 * before a send that might fail — so a failed / undeliverable day keeps the same
 * baseline and the next digest reports the full delta. `buildCreatorDigest` only
 * READS prior snapshots and returns today's total for the worker to persist.
 *
 * `formatDigestEmbed` is pure (no prisma) — it turns the data into a Discord
 * embed, omitting any section with no data so a quiet day stays short.
 */
import { prisma } from "@/lib/prisma";
import { resolveDiscordBotToken } from "@/lib/messaging/discord-bot-token";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";
import { countDoneByDeal } from "@/lib/targets/daily-target";
import { aggregateMemberViewStats } from "@/lib/brand-view-stats";
import { getCreatorTodosForLeader } from "@/lib/community/creator-todos";
import { isTodosAndWeeklyGoalsEnabledForOrg } from "@/lib/org/todos-weekly-goals-guard";
import { getSelfTodosForCreator } from "@/lib/community/self-todos";
import { getWeeklyGoalsForCreator } from "@/lib/community/weekly-goals";
import { getMemberRoadmapProgressForLeader } from "@/lib/community/roadmap";
import {
  projectCreatorIncome,
  type CreatorIncomeProjection,
} from "@/lib/finances/creator-projection";
import {
  ensureDailyRows,
  localDayWindowUtc,
} from "@/lib/posts/ensure-daily-rows";
import { TREND_ALERT_GROUP } from "@/lib/alerts/creator-trends/catalog";
import { sendDigestMessage } from "@/lib/messaging/discord";
import { formatCompact } from "@/lib/community/digest-compact";
import type { DiscordEmbed, DiscordEmbedField } from "@/lib/messaging/discord";

const DAY_MS = 86_400_000;

/** UTC calendar-day index (matches roadmap-dates `stepStatus`). */
export function dayIndex(d: Date): number {
  return Math.floor(d.getTime() / DAY_MS);
}

// ─── View-trend classification (qualitative "how am I doing" read) ───────────

/** How today's view gain compares to the creator's recent daily baseline. */
export type ViewPerformance = "up" | "flat" | "down";

/** Prior snapshots to pull for the recent-baseline comparison (the delta itself
 *  uses only the newest of them). */
const PERF_BASELINE_WINDOW = 15;
/** Need at least this many prior snapshots before calling a trend at all. */
const PERF_MIN_SAMPLES = 3;
/** Below this recent avg (views/day) the baseline is too small to divide against;
 *  we then only ever surface a clear pickup, never a "down". */
const PERF_MIN_BASELINE_RATE = 1;
/** ≥ this multiple of the baseline daily rate → "doing well". */
const PERF_UP_RATIO = 1.25;
/** ≤ this multiple of the baseline daily rate → "down". */
const PERF_DOWN_RATIO = 0.7;

/**
 * Classify today's view gain against the creator's recent daily average. Pure +
 * exported so it's unit-testable in isolation. Returns null (no qualitative
 * label) whenever there isn't enough history to make an HONEST call:
 *   - no delta at all (brand-scoped digest, or the creator's very first day),
 *   - fewer than PERF_MIN_SAMPLES prior snapshots,
 *   - a degenerate baseline span (all prior snapshots on the same day).
 * A near-zero recent baseline never yields "down" (you can't be down on nothing)
 * — only a clear pickup promotes to "up".
 */
export function classifyViewPerformance(input: {
  /** Views gained since the most recent prior snapshot (null → no baseline). */
  viewsDelta: number | null;
  /** Calendar days between today and that most-recent prior snapshot (≥ 1). */
  daysSincePrior: number;
  /** Total views gained across the recent window (newest prior − oldest prior). */
  baselineGain: number;
  /** Calendar-day span of that window (newest prior day − oldest prior day). */
  baselineDays: number;
  /** How many prior snapshots the window covers. */
  sampleCount: number;
}): ViewPerformance | null {
  const { viewsDelta, daysSincePrior, baselineGain, baselineDays, sampleCount } = input;
  if (viewsDelta === null) return null;
  if (sampleCount < PERF_MIN_SAMPLES) return null;
  if (baselineDays <= 0) return null;

  const todayRate = viewsDelta / Math.max(1, daysSincePrior);
  const baselineRate = baselineGain / baselineDays;

  if (baselineRate < PERF_MIN_BASELINE_RATE) {
    // Recent history is essentially flat (or shrank via deleted posts) — only
    // celebrate a clear pickup today; never label a still-quiet creator "down"
    // against a ~zero baseline (division would be meaningless / infinite).
    return todayRate >= PERF_MIN_BASELINE_RATE ? "up" : null;
  }

  const ratio = todayRate / baselineRate;
  if (ratio >= PERF_UP_RATIO) return "up";
  if (ratio <= PERF_DOWN_RATIO) return "down";
  return "flat";
}

export interface DigestWin {
  readonly title: string;
  readonly message: string;
}

export interface DigestCampaignDue {
  readonly name: string;
  readonly color: string;
  readonly dueToday: number;
  readonly dailyTarget: number;
}

export interface DigestBrandVideoGroup {
  readonly brandLabel: string;
  readonly accentColor: string;
  readonly campaigns: readonly DigestCampaignDue[];
  readonly totalDue: number;
}

export interface CreatorDigestData {
  readonly creatorId: string;
  readonly brandId: string;
  /**
   * Whether there's anything worth sending (new views, a video yesterday, an
   * open to-do, or a roadmap item left). The worker ALWAYS snapshots
   * `totalViews` for delta continuity but only SENDS when this is true, so a
   * fully-caught-up creator with no new activity gets no message that day.
   */
  readonly hasContent: boolean;
  /** Today's cumulative lifetime views — the value the worker snapshots. */
  readonly totalViews: number;
  /** Views gained since the last snapshot, or null when there's no prior one. */
  readonly viewsDelta: number | null;
  /**
   * Qualitative read on `viewsDelta` vs the creator's recent daily baseline, or
   * null when there isn't enough snapshot history to judge (also always null for
   * a brand-scoped digest, which carries no delta). Rendered as a one-liner.
   */
  readonly viewPerformance: ViewPerformance | null;
  /** Videos posted in yesterday's UTC window (cross-platform de-duped). */
  readonly videosYesterday: number;
  /** Titles of open to-dos due today (leader + self), soonest first. */
  readonly dueToday: readonly string[];
  /** Count of overdue open to-dos. */
  readonly overdueTodos: number;
  /** Total open (incomplete) to-dos. */
  readonly openTodos: number;
  readonly weeklyGoalsDueToday: readonly string[];
  readonly weeklyGoalsOverdue: number;
  readonly openWeeklyGoals: number;
  readonly roadmapDueToday: readonly string[];
  readonly roadmapOverdue: readonly string[];
  readonly wins: readonly DigestWin[];
  readonly videosTodayByBrand: readonly DigestBrandVideoGroup[];
  /**
   * Projected income (month + today) from `projectCreatorIncome` — the SAME
   * `buildProjection` the creator's finances page runs. It reads LIVE deals
   * only, so in a month where a deal was archived the finances page's figure
   * (which counts that deal's pre-archive days) is higher; otherwise the two
   * agree. null when it is UNDERIVABLE (no creator campaigns, or no
   * base pay rate on any of them); the embed then omits both lines rather than
   * printing $0, which would read as "you will earn nothing".
   */
  readonly income: CreatorIncomeProjection | null;
  /** Roadmap rollup, or null when the org has no published roadmap. */
  readonly roadmap: {
    readonly itemsLeft: number;
    readonly overdue: number;
    readonly nextTitle: string | null;
    /** 1-based position of the step the creator is currently on (done + 1,
     *  capped at totalSteps). */
    readonly currentStep: number;
    /** Total steps in the creator's roadmap. */
    readonly totalSteps: number;
  } | null;
}


/** UTC calendar date YYYY-MM-DD for server-side daily row generation. */
export function utcTodayString(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/** Ensure today's planner draft rows exist before composing a digest. */
export async function prepareCreatorForDigest(
  creatorId: string,
  now: Date = new Date(),
): Promise<void> {
  await ensureDailyRows({
    userId: creatorId,
    today: utcTodayString(now),
    tzOffsetMinutes: 0,
  });
}

async function getVideosDueTodayByBrand(
  creatorId: string,
  now: Date,
  scopeBrandId?: string,
): Promise<DigestBrandVideoGroup[]> {
  const window = localDayWindowUtc(utcTodayString(now), 0);
  if (!window) return [];

  const campaigns = await prisma.campaign.findMany({
    where: {
      userId: creatorId,
      archivedAt: null,
      dailyVideos: { gt: 0 },
      ...(scopeBrandId ? { brandId: scopeBrandId } : {}),
      OR: [
        { brandId: null },
        { brand: { orgType: { not: COMMUNITY_ORG_TYPE } } },
      ],
    },
    select: {
      id: true,
      name: true,
      color: true,
      dailyVideos: true,
      brandId: true,
      brand: { select: { brandName: true, name: true } },
    },
  });

  const groups = new Map<string, {
    brandLabel: string;
    accentColor: string;
    campaigns: DigestCampaignDue[];
    totalDue: number;
  }>();

  // Done = the daily target's ONE definition (lib/targets/daily-target.ts):
  // live videos plus Ripple posts WITH a video landing today. It used to count
  // every ScheduledPost in the window, and prepareCreatorForDigest had just
  // filled that window with empty planner rows, so it read "0 left" for every
  // deal with a linked account however little had been filmed.
  const done = await countDoneByDeal(
    campaigns.map((c) => ({ id: c.id, start: window.startUtc, end: window.endUtc })),
    now,
  );
  for (const c of campaigns) {
    const dueToday = Math.max(0, c.dailyVideos - (done.get(c.id) ?? 0));
    const brandKey = c.brandId ?? "personal";
    const brandLabel = c.brand
      ? c.brand.brandName || c.brand.name || "Brand"
      : "Personal";
    const existing = groups.get(brandKey) ?? {
      brandLabel,
      accentColor: c.color,
      campaigns: [],
      totalDue: 0,
    };
    existing.campaigns.push({
      name: c.name,
      color: c.color,
      dueToday,
      dailyTarget: c.dailyVideos,
    });
    existing.totalDue += dueToday;
    groups.set(brandKey, existing);
  }

  return [...groups.values()].sort((a, b) => b.totalDue - a.totalDue);
}

async function getCreatorWins(
  brandId: string,
  creatorId: string,
): Promise<DigestWin[]> {
  const rows = await prisma.creatorTrendAlert.findMany({
    where: {
      brandId,
      creatorId,
      dismissedAt: null,
      severity: "WIN",
    },
    orderBy: { lastTriggeredAt: "desc" },
    take: 5,
    select: { title: true, message: true, alertType: true },
  });
  return rows
    .filter(
      (r) =>
        TREND_ALERT_GROUP[r.alertType as keyof typeof TREND_ALERT_GROUP] ===
        "WINS",
    )
    .map((r) => ({ title: r.title, message: r.message }));
}

/**
 * Gather one creator's digest for `now`, scoped to a community/brand (`brandId`).
 * Always returns data (with `totalViews` for the caller to snapshot); the
 * `hasContent` flag says whether it's worth sending. The CALLER must have
 * already confirmed the creator is a member of `brandId`.
 */
export async function buildCreatorDigest({
  brandId,
  creatorId,
  now = new Date(),
  scopeBrandId,
}: {
  brandId: string;
  creatorId: string;
  now?: Date;
  /**
   * Set for a BRAND org → scope views/videos to THIS brand's campaigns (so the
   * digest never discloses the creator's reach on OTHER brands, and drops
   * marked-irrelevant posts, matching the brand dashboard) AND disables the
   * day-over-day delta: the shared per-(creator, day) snapshot holds the
   * community-GLOBAL total, so a brand-scoped total must not read or write it.
   * Omit for a COMMUNITY org (global total + delta).
   */
  scopeBrandId?: string;
}): Promise<CreatorDigestData> {
  const todayDay = dayIndex(now);
  const todayStart = new Date(todayDay * DAY_MS);
  const yesterdayStart = new Date((todayDay - 1) * DAY_MS);

  // ORG-WIDE To-Dos + Weekly Goals MASTER toggle (owner, 2026-08-09). When the
  // org switched the feature off, its ASSIGNED to-dos must not keep appearing in
  // the manager digest — "out of effect" includes what gets sent, the same way
  // alertsEnabled stops the digest emails wholesale. The creator's OWN self-
  // to-dos still count (they are not the org's), and `getWeeklyGoalsForCreator`
  // already filters assigned goals by the same flag at the query.
  const todosAndWeeklyGoalsEnabled =
    await isTodosAndWeeklyGoalsEnabledForOrg(brandId);

  const [allTime, yesterdayWindow, snapshots, leaderTodos, selfTodos, weeklyGoals, roadmap, wins, videosTodayByBrand, income] =
    await Promise.all([
      aggregateMemberViewStats([creatorId], undefined, scopeBrandId),
      aggregateMemberViewStats(
        [creatorId],
        yesterdayStart,
        scopeBrandId,
        undefined,
        new Date(todayStart.getTime() - 1),
      ),
      // Delta + trend only for community (unscoped global); a brand-scoped total
      // can't use the global snapshot as its baseline. Newest-first: [0] is the
      // delta baseline, the last element anchors the recent-average window.
      scopeBrandId === undefined
        ? prisma.creatorViewSnapshot.findMany({
            where: { creatorId, day: { lt: todayDay } },
            orderBy: { day: "desc" },
            take: PERF_BASELINE_WINDOW,
            select: { day: true, totalViews: true },
          })
        : Promise.resolve([] as { day: number; totalViews: number }[]),
      todosAndWeeklyGoalsEnabled
        ? getCreatorTodosForLeader(brandId, creatorId, now)
        : Promise.resolve([]),
      getSelfTodosForCreator(creatorId, now),
      getWeeklyGoalsForCreator(creatorId, now),
      getMemberRoadmapProgressForLeader(brandId, creatorId, now),
      getCreatorWins(brandId, creatorId),
      getVideosDueTodayByBrand(creatorId, now, scopeBrandId),
      projectCreatorIncome(creatorId, now, scopeBrandId),
    ]);

  const totalViews = allTime.byCreator.get(creatorId)?.totalViews ?? 0;
  const videosYesterday = yesterdayWindow.byCreator.get(creatorId)?.videosPosted ?? 0;

  const priorSnapshot = snapshots[0] ?? null;
  // max(0, …): a deleted video can drop the cumulative total below yesterday's
  // snapshot — never show a negative "gain".
  const viewsDelta = priorSnapshot
    ? Math.max(0, totalViews - priorSnapshot.totalViews)
    : null;

  // Recent-average baseline = growth across the pulled window (newest prior →
  // oldest prior), which deliberately EXCLUDES today so we compare today to the
  // creator's own history rather than to itself.
  const oldest = snapshots.length > 0 ? snapshots[snapshots.length - 1] : null;
  const viewPerformance =
    priorSnapshot && oldest
      ? classifyViewPerformance({
          viewsDelta,
          daysSincePrior: todayDay - priorSnapshot.day,
          baselineGain: priorSnapshot.totalViews - oldest.totalViews,
          baselineDays: priorSnapshot.day - oldest.day,
          sampleCount: snapshots.length,
        })
      : null;

  const openTodos = [...leaderTodos, ...selfTodos].filter((t) => !t.completedAt);
  const dueToday = openTodos.filter((t) => t.status === "due").map((t) => t.title);
  const overdueTodos = openTodos.filter((t) => t.status === "overdue").length;

  const openWeeklyGoals = weeklyGoals.filter((g) => !g.completedAt);
  const weeklyGoalsDueToday = openWeeklyGoals.filter((g) => g.status === "due").map((g) => g.title);
  const weeklyGoalsOverdue = openWeeklyGoals.filter((g) => g.status === "overdue").length;

  const roadmapDueToday = roadmap
    ? roadmap.steps
        .filter((s) => s.status === "due" && !s.completedAt)
        .map((s) => s.title)
    : [];
  const roadmapOverdue = roadmap
    ? roadmap.steps
        .filter((s) => s.status === "overdue" && !s.completedAt)
        .map((s) => s.title)
    : [];

  const roadmapRollup = roadmap
    ? {
        itemsLeft: roadmap.total - roadmap.done,
        overdue: roadmap.overdue,
        nextTitle:
          roadmap.steps.find(
            (s: { title: string; completedAt: string | null }) => !s.completedAt,
          )?.title ?? null,
        currentStep: Math.min(roadmap.done + 1, roadmap.total),
        totalSteps: roadmap.total,
      }
    : null;

  // Only the five sections the rundown actually RENDERS may justify a send.
  // Views, videos posted, wins and to-dos no longer appear in the message, so
  // they must not trigger one either — that would deliver an income-only embed
  // repeating the same two numbers every day. Projected income alone is
  // likewise not news: it is the same ceiling daily. Nothing to show → the
  // worker skips the send entirely (no empty message ever goes out).
  const hasContent =
    openWeeklyGoals.length > 0 ||
    videosTodayByBrand.some((g) => g.totalDue > 0) ||
    roadmapDueToday.length > 0 ||
    roadmapOverdue.length > 0 ||
    (roadmapRollup !== null && roadmapRollup.itemsLeft > 0);

  return {
    creatorId,
    brandId,
    hasContent,
    totalViews,
    viewsDelta,
    viewPerformance,
    videosYesterday,
    dueToday,
    overdueTodos,
    openTodos: openTodos.length,
    weeklyGoalsDueToday,
    weeklyGoalsOverdue,
    openWeeklyGoals: openWeeklyGoals.length,
    roadmapDueToday,
    roadmapOverdue,
    wins,
    videosTodayByBrand,
    income,
    roadmap: roadmapRollup,
  };
}

/**
 * Whether the org has a usable DISCORD connection and whether THIS creator has a
 * deliverable channel — a per-creator `CreatorApprovalChannel` mapping, and
 * nothing else. There is no shared/org fallback (`resolveDigestChannelId`
 * removed it deliberately: a personal digest must never land in a channel other
 * members can read), so do not describe one here again.
 * Lightweight (booleans only — never decrypts the token); the leader UI uses it
 * to warn "connect Discord" / "map a channel" instead of silently no-op'ing.
 */
export async function resolveDigestDiscordStatus(
  brandId: string,
  creatorId: string,
): Promise<{ connected: boolean; channelMapped: boolean }> {
  // Multiplicity-safe join form (matches every other messaging surface, e.g.
  // app/api/brand/messaging/[platform]/channels): a brand can own SEVERAL
  // campaigns with userId==brandId, and the DISCORD row hangs off whichever
  // one saveDiscordConnection picked (the oldest). The previous
  // campaign.findFirst (no orderBy) + findUnique pair only found the row when
  // Postgres happened to return that exact campaign first — silently
  // reporting "not connected" otherwise.
  const integration = await prisma.campaignMessaging.findFirst({
    where: {
      platform: "DISCORD",
      campaign: { brandId, userId: brandId, archivedAt: null },
    },
    // Deterministic + mirrors the WRITE path's pick (saveDiscordConnection ->
    // getOrCreateBrandCampaign = oldest live master), so the row we read is
    // the row the connect flow writes to (verification-sweep finding).
    orderBy: { campaign: { createdAt: "asc" } },
    select: { id: true, botAccessToken: true, guildId: true },
  });
  const connected = !!(integration?.botAccessToken && integration.guildId);
  if (!connected || !integration) return { connected, channelMapped: false };

  const mapping = await prisma.creatorApprovalChannel.findUnique({
    where: {
      campaignMessagingId_creatorUserId: {
        campaignMessagingId: integration.id,
        creatorUserId: creatorId,
      },
    },
    select: { channelId: true },
  });
  // Per-creator mapping ONLY — a personal digest must never fall back to a shared
  // channel (channelId / feedbackChannelId) that other members can see.
  const channelMapped = !!mapping?.channelId;
  return { connected, channelMapped };
}

/**
 * Batched sibling of {@link resolveDigestDiscordStatus} for a per-creator LIST
 * surface (the Alerts page's "Manage per creator" digest list) — resolves the
 * org's Discord integration ONCE, then a single `findMany` for every
 * creator's channel mapping, instead of the two round trips per creator the
 * single-creator helper does. Same semantics: `channelMapped` is a
 * per-creator mapping ONLY, never the org's shared fallback channel.
 */
export async function resolveDigestDiscordStatusForCreators(
  brandId: string,
  creatorIds: string[],
): Promise<Map<string, { connected: boolean; channelMapped: boolean }>> {
  const result = new Map<string, { connected: boolean; channelMapped: boolean }>();
  if (creatorIds.length === 0) return result;

  const integration = await prisma.campaignMessaging.findFirst({
    where: {
      platform: "DISCORD",
      campaign: { brandId, userId: brandId, archivedAt: null },
    },
    orderBy: { campaign: { createdAt: "asc" } },
    select: { id: true, botAccessToken: true, guildId: true },
  });
  const connected = !!(integration?.botAccessToken && integration.guildId);

  if (!connected || !integration) {
    for (const id of creatorIds) result.set(id, { connected, channelMapped: false });
    return result;
  }

  const mappings = await prisma.creatorApprovalChannel.findMany({
    where: {
      campaignMessagingId: integration.id,
      creatorUserId: { in: creatorIds },
    },
    select: { creatorUserId: true, channelId: true },
  });
  const mappedIds = new Set(
    mappings.filter((m) => !!m.channelId).map((m) => m.creatorUserId),
  );

  for (const id of creatorIds) {
    result.set(id, { connected, channelMapped: mappedIds.has(id) });
  }
  return result;
}

// ─── Delivery: resolve the org's Discord connection + channel, and send ──────

/** The org's resolved + decrypted Discord connection, or null when unusable.
 *  Shared by the daily worker and the on-demand "send test digest" route. */
export interface OrgDiscordConn {
  messagingId: string;
  botToken: string;
  orgName: string;
  /** True for a COMMUNITY org → unscoped global views + day-over-day delta.
   *  False for a BRAND org → brand-scoped views, no delta. */
  isCommunity: boolean;
  /** The Discord guild (server) this connection is for. Added for the
   *  Discord trending-drops feature (tmp/PLAN-discord-trending-drops.md §9.1,
   *  §9.3): channel validation needs the guild to scope `fetchChannels` and
   *  to defend against cross-guild IDOR. Strictly additive — was already
   *  selected below and simply discarded before this change; every existing
   *  caller ignores an unused object field. */
  guildId: string;
}

/** Resolve + decrypt an org's DISCORD connection (its master campaign's
 *  CampaignMessaging row). Returns null when not connected / undecryptable. */
export async function resolveOrgDiscordConnection(
  brandId: string,
): Promise<OrgDiscordConn | null> {
  // Multiplicity-safe join form — see resolveDigestDiscordStatus: the DISCORD
  // row can hang off ANY of the brand's userId==brandId campaigns, so query
  // the messaging table directly instead of picking an arbitrary campaign
  // first and requiring the row to live on exactly that one.
  const [integration, org] = await Promise.all([
    prisma.campaignMessaging.findFirst({
      where: {
        platform: "DISCORD",
        campaign: { brandId, userId: brandId, archivedAt: null },
      },
      // Same deterministic oldest-live-master pick as resolveDigestDiscordStatus.
      orderBy: { campaign: { createdAt: "asc" } },
      select: { id: true, botAccessToken: true, guildId: true },
    }),
    prisma.user.findUnique({
      where: { id: brandId },
      select: { brandName: true, name: true, orgType: true },
    }),
  ]);
  if (!integration?.botAccessToken || !integration.guildId) return null;

  const botToken = resolveDiscordBotToken(integration.botAccessToken);
  if (!botToken) {
    // Null here means env DISCORD_BOT_TOKEN is unset AND the stored copy failed to decrypt.
    console.error(`[discord-digest] DISCORD_BOT_TOKEN unset and stored bot token undecryptable for org ${brandId}`);
    return null;
  }

  return {
    messagingId: integration.id,
    botToken,
    orgName: org?.brandName ?? org?.name ?? "Your community",
    isCommunity: org?.orgType === COMMUNITY_ORG_TYPE,
    guildId: integration.guildId,
  };
}

/**
 * The creator's OWN mapped digest channel (CreatorApprovalChannel), or null.
 * Deliberately does NOT fall back to the org's shared channelId/feedbackChannelId
 * — a personal digest must never land in a channel other members can read
 * (Codex HIGH: shared-fallback IDOR/privacy). No mapping → the worker skips and
 * the leader UI prompts them to map a channel.
 */
export async function resolveDigestChannelId(
  conn: OrgDiscordConn,
  creatorId: string,
): Promise<string | null> {
  const mapping = await prisma.creatorApprovalChannel.findUnique({
    where: {
      campaignMessagingId_creatorUserId: {
        campaignMessagingId: conn.messagingId,
        creatorUserId: creatorId,
      },
    },
    select: { channelId: true },
  });
  return mapping?.channelId ?? null;
}

export type SendNowReason = "not_connected" | "no_channel" | "send_failed";
export interface SendNowResult {
  ok: boolean;
  reason?: SendNowReason;
}

/**
 * Build + send ONE creator's digest right now (the leader's "send test digest"
 * action). Sends regardless of `hasContent` (a test should always show
 * something) and NEVER stamps the idempotency marker or snapshot — it's out of
 * band from the daily sweep. The CALLER must have confirmed membership.
 */
export async function deliverCreatorDigest(
  conn: OrgDiscordConn,
  channelId: string,
  data: CreatorDigestData,
  now: Date = new Date(),
): Promise<void> {
  // TEXT ONLY. The summary-card attachment was removed on the owner's
  // instruction ("remove the graphic thing attached"), so no file and no
  // embed.image ever ride along.
  await sendDigestMessage(
    { botAccessToken: conn.botToken, channelId },
    formatDigestEmbed(data, conn.orgName, now),
  );
}

export async function sendCreatorDigestNow({
  brandId,
  creatorId,
  now = new Date(),
}: {
  brandId: string;
  creatorId: string;
  now?: Date;
}): Promise<SendNowResult> {
  const conn = await resolveOrgDiscordConnection(brandId);
  if (!conn) return { ok: false, reason: "not_connected" };
  const channelId = await resolveDigestChannelId(conn, creatorId);
  if (!channelId) return { ok: false, reason: "no_channel" };

  await prepareCreatorForDigest(creatorId, now);
  const data = await buildCreatorDigest({
    brandId,
    creatorId,
    now,
    scopeBrandId: conn.isCommunity ? undefined : brandId,
  });
  try {
    await deliverCreatorDigest(conn, channelId, data, now);
    return { ok: true };
  } catch (err) {
    console.error(
      `[discord-digest] test send failed for ${creatorId}:`,
      err instanceof Error ? err.message : err,
    );
    return { ok: false, reason: "send_failed" };
  }
}


/** Discord embed-field values cap at 1024 chars. */
function clampField(value: string): string {
  return value.length > 1024 ? `${value.slice(0, 1023)}…` : value;
}

/** Discord blurple — matches the approval embeds. */
const DIGEST_COLOR = 0x5865f2;

/** Whole dollars when the amount is whole, cents otherwise. */
function money(n: number): string {
  return n.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: Number.isInteger(n) ? 0 : 2,
    maximumFractionDigits: 2,
  });
}

/**
 * Turn digest data into a Discord embed. Pure.
 *
 * FIVE sections, in this fixed order (owner, 2026-08-18), each omitted when it
 * has no data: roadmap, projected income this month, projected income today,
 * videos to film today per deal, weekly goals. Nothing else belongs here — see
 * the module docstring for what was cut and why.
 *
 * Every section can be absent at once (the worker will not send in that case;
 * only the leader's manual "send test digest" reaches here empty), so a single
 * neutral line stands in rather than an embed with no fields.
 */
export function formatDigestEmbed(
  d: CreatorDigestData,
  orgName: string,
  now: Date = new Date(),
): DiscordEmbed {
  const dateLabel = now.toLocaleDateString("en-US", {
    weekday: "long",
    month: "short",
    day: "numeric",
  });
  const fields: DiscordEmbedField[] = [];

  // 1. Roadmap — ONLY when the creator actually has items. No roadmap, or a
  //    finished one, renders NO section at all (not an empty heading).
  if (d.roadmapDueToday.length > 0 || d.roadmapOverdue.length > 0) {
    const lines: string[] = [];
    if (d.roadmapDueToday.length > 0) {
      lines.push("**Due today**");
      lines.push(...d.roadmapDueToday.slice(0, 5).map((t) => `• ${t}`));
    }
    if (d.roadmapOverdue.length > 0) {
      lines.push("**Overdue**");
      lines.push(...d.roadmapOverdue.slice(0, 5).map((t) => `• ${t}`));
    }
    fields.push({ name: "🗺️ Roadmap", value: clampField(lines.join("\n")) });
  } else if (d.roadmap && d.roadmap.itemsLeft > 0) {
    const parts: string[] = [];
    if (d.roadmap.totalSteps > 0) {
      const position = `Step ${d.roadmap.currentStep} of ${d.roadmap.totalSteps}`;
      parts.push(d.roadmap.nextTitle ? `${position}: ${d.roadmap.nextTitle}` : position);
    }
    parts.push(`${d.roadmap.itemsLeft} step${d.roadmap.itemsLeft === 1 ? "" : "s"} left`);
    fields.push({ name: "🗺️ Roadmap", value: clampField(parts.join("\n")) });
  }

  // 2 + 3. Projected income. Both lines appear together or not at all: a null
  //    income means the number is UNDERIVABLE (no deals, or no rate set), and a
  //    made-up or $0 figure here is worse than no figure. The copy states what
  //    the number is — a ceiling from the rate on the deal, not a forecast.
  if (d.income) {
    fields.push({
      name: "💰 Projected income this month",
      value: `${money(d.income.monthly)}\nBase pay × daily target × 30 days, on every deal. Bonuses and CPM are not counted.`,
    });
    fields.push({ name: "💵 Projected income today", value: money(d.income.daily) });
  }

  // 4. Videos to film today, per deal.
  if (d.videosTodayByBrand.length > 0) {
    const lines: string[] = [];
    for (const g of d.videosTodayByBrand) {
      const campLines = g.campaigns.map(
        (c) => `  • ${c.name}: ${c.dueToday} of ${c.dailyTarget} left today`,
      );
      lines.push(`**${g.brandLabel}** (${g.totalDue} total)`, ...campLines);
    }
    fields.push({ name: "📹 Videos to film today", value: clampField(lines.join("\n")) });
  }

  // 5. Weekly goals.
  if (d.openWeeklyGoals > 0) {
    const wgLines: string[] = [];
    if (d.weeklyGoalsDueToday.length > 0) {
      wgLines.push(...d.weeklyGoalsDueToday.slice(0, 5).map((t) => `• ${t}`));
      if (d.weeklyGoalsDueToday.length > 5) wgLines.push(`…and ${d.weeklyGoalsDueToday.length - 5} more due today`);
    }
    if (d.weeklyGoalsOverdue > 0) wgLines.push(`⚠️ ${d.weeklyGoalsOverdue} weekly goal overdue`);
    if (wgLines.length === 0) wgLines.push(`${d.openWeeklyGoals} open this week`);
    fields.push({ name: "🎯 Weekly goals", value: clampField(wgLines.join("\n")) });
  }

  if (fields.length === 0) {
    fields.push({ name: "📋 Today", value: "Nothing due today. Enjoy it." });
  }

  return {
    title: `Your daily rundown · ${dateLabel}`,
    description: "Here's your plan for today across every brand you're working with.",
    color: DIGEST_COLOR,
    fields,
    footer: { text: `${orgName} · RippleUGC` },
  };
}

/** Re-exported for existing callers; the ladder lives in digest-compact.ts. */
export { formatCompact };
