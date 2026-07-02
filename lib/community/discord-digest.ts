/**
 * Daily per-creator Discord digest — composition core (pure-ish; server-only).
 *
 * `buildCreatorDigest` gathers ONE creator's day-over-day numbers by reusing the
 * exact helpers the dashboards use (so the digest reconciles with what the
 * leader sees):
 *   - views + videos posted → aggregateMemberViewStats (PlatformPost.viewCount)
 *   - to-dos (leader-assigned + self) → getCreatorTodosForLeader + getSelfTodosForCreator
 *   - roadmap steps left → getMemberRoadmapProgressForLeader
 *
 * The "+X since yesterday" view delta is the ONLY thing not derivable from live
 * data: PlatformPost.viewCount is a cumulative counter with no history, so we
 * diff today's total against the most recent CreatorViewSnapshot. The worker
 * advances today's snapshot only on a QUIET day (no gain to lose) or AFTER a
 * delivered digest — never before a send that might fail — so a failed /
 * undeliverable day keeps the same baseline and the next digest reports the full
 * delta. `buildCreatorDigest` only READS the prior snapshot and returns today's
 * total for the worker to persist.
 *
 * `formatDigestEmbed` is pure (no prisma) — it turns the data into a Discord
 * embed, omitting any section with no data so a quiet day stays short.
 */
import { prisma } from "@/lib/prisma";
import { decrypt } from "@/lib/encrypt";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";
import { aggregateMemberViewStats } from "@/lib/brand-view-stats";
import { getCreatorTodosForLeader } from "@/lib/community/creator-todos";
import { getSelfTodosForCreator } from "@/lib/community/self-todos";
import { getMemberRoadmapProgressForLeader } from "@/lib/community/roadmap";
import { sendDigestMessage } from "@/lib/messaging/discord";
import type { DiscordEmbed, DiscordEmbedField } from "@/lib/messaging/discord";

const DAY_MS = 86_400_000;

/** UTC calendar-day index (matches roadmap-dates `stepStatus`). */
export function dayIndex(d: Date): number {
  return Math.floor(d.getTime() / DAY_MS);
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
  /** Videos posted in yesterday's UTC window (cross-platform de-duped). */
  readonly videosYesterday: number;
  /** Titles of open to-dos due today (leader + self), soonest first. */
  readonly dueToday: readonly string[];
  /** Count of overdue open to-dos. */
  readonly overdueTodos: number;
  /** Total open (incomplete) to-dos. */
  readonly openTodos: number;
  /** Roadmap rollup, or null when the org has no published roadmap. */
  readonly roadmap: {
    readonly itemsLeft: number;
    readonly overdue: number;
    readonly nextTitle: string | null;
  } | null;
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

  const [allTime, yesterdayWindow, priorSnapshot, leaderTodos, selfTodos, roadmap] =
    await Promise.all([
      aggregateMemberViewStats([creatorId], undefined, scopeBrandId),
      aggregateMemberViewStats(
        [creatorId],
        yesterdayStart,
        scopeBrandId,
        undefined,
        new Date(todayStart.getTime() - 1),
      ),
      // Delta only for community (unscoped global); a brand-scoped total can't use
      // the global snapshot as its baseline.
      scopeBrandId === undefined
        ? prisma.creatorViewSnapshot.findFirst({
            where: { creatorId, day: { lt: todayDay } },
            orderBy: { day: "desc" },
            select: { totalViews: true },
          })
        : Promise.resolve(null),
      getCreatorTodosForLeader(brandId, creatorId, now),
      getSelfTodosForCreator(creatorId, now),
      getMemberRoadmapProgressForLeader(brandId, creatorId, now),
    ]);

  const totalViews = allTime.byCreator.get(creatorId)?.totalViews ?? 0;
  const videosYesterday = yesterdayWindow.byCreator.get(creatorId)?.videosPosted ?? 0;
  // max(0, …): a deleted video can drop the cumulative total below yesterday's
  // snapshot — never show a negative "gain".
  const viewsDelta = priorSnapshot
    ? Math.max(0, totalViews - priorSnapshot.totalViews)
    : null;

  const openTodos = [...leaderTodos, ...selfTodos].filter((t) => !t.completedAt);
  const dueToday = openTodos.filter((t) => t.status === "due").map((t) => t.title);
  const overdueTodos = openTodos.filter((t) => t.status === "overdue").length;

  const roadmapRollup = roadmap
    ? {
        itemsLeft: roadmap.total - roadmap.done,
        overdue: roadmap.overdue,
        nextTitle:
          roadmap.steps.find(
            (s: { title: string; completedAt: string | null }) => !s.completedAt,
          )?.title ?? null,
      }
    : null;

  const hasContent =
    videosYesterday > 0 ||
    (viewsDelta !== null && viewsDelta > 0) ||
    openTodos.length > 0 ||
    (roadmapRollup !== null && roadmapRollup.itemsLeft > 0);

  return {
    creatorId,
    brandId,
    hasContent,
    totalViews,
    viewsDelta,
    videosYesterday,
    dueToday,
    overdueTodos,
    openTodos: openTodos.length,
    roadmap: roadmapRollup,
  };
}

/**
 * Whether the org has a usable DISCORD connection and whether THIS creator has a
 * deliverable channel (a per-creator mapping, or the org's fallback channel).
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

  let botToken: string;
  try {
    botToken = decrypt(integration.botAccessToken);
  } catch (err) {
    console.error(`[discord-digest] undecryptable bot token for org ${brandId}:`, err);
    return null;
  }

  return {
    messagingId: integration.id,
    botToken,
    orgName: org?.brandName ?? org?.name ?? "Your community",
    isCommunity: org?.orgType === COMMUNITY_ORG_TYPE,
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

  const data = await buildCreatorDigest({
    brandId,
    creatorId,
    now,
    scopeBrandId: conn.isCommunity ? undefined : brandId,
  });
  const embed = formatDigestEmbed(data, conn.orgName, now);
  try {
    await sendDigestMessage({ botAccessToken: conn.botToken, channelId }, embed);
    return { ok: true };
  } catch (err) {
    console.error(
      `[discord-digest] test send failed for ${creatorId}:`,
      err instanceof Error ? err.message : err,
    );
    return { ok: false, reason: "send_failed" };
  }
}

/** Compact number for a chat message: 812 · 3.9K · 10.9M. Server-safe (no
 *  "use client" import — calling a client-module formatter from the worker/route
 *  would throw at runtime). */
export function formatCompact(n: number): string {
  const v = Math.max(0, Math.round(n));
  if (v < 1000) return String(v);
  // Guard at 999_500 (not 1_000_000) so a value that would round to "1000K"
  // (e.g. 999_999) promotes into the M branch → "1M".
  if (v < 999_500) return `${(v / 1000).toFixed(1)}K`.replace(".0K", "K");
  return `${(v / 1_000_000).toFixed(1)}M`.replace(".0M", "M");
}

/** Discord embed-field values cap at 1024 chars. */
function clampField(value: string): string {
  return value.length > 1024 ? `${value.slice(0, 1023)}…` : value;
}

/** Discord blurple — matches the approval embeds. */
const DIGEST_COLOR = 0x5865f2;

/**
 * Turn digest data into a Discord embed. Pure. Sections with no data are
 * omitted (no empty "0 to-dos" clutter); views + posted always render since
 * buildCreatorDigest only returns non-null when there's something to show.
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

  fields.push({
    name: "👀 Views",
    value:
      d.viewsDelta === null
        ? `${formatCompact(d.totalViews)} total`
        : `+${formatCompact(d.viewsDelta)} since yesterday · ${formatCompact(d.totalViews)} total`,
  });

  fields.push({
    name: "🎬 Posted",
    value: d.videosYesterday === 1 ? "1 video yesterday" : `${d.videosYesterday} videos yesterday`,
  });

  if (d.openTodos > 0) {
    const lines: string[] = [];
    if (d.dueToday.length > 0) {
      lines.push(...d.dueToday.slice(0, 5).map((t) => `• ${t}`));
      if (d.dueToday.length > 5) lines.push(`…and ${d.dueToday.length - 5} more due today`);
    } else {
      lines.push("Nothing due today");
    }
    if (d.overdueTodos > 0) lines.push(`⚠️ ${d.overdueTodos} overdue`);
    fields.push({ name: "✅ To-dos", value: clampField(lines.join("\n")) });
  }

  if (d.roadmap && d.roadmap.itemsLeft > 0) {
    const parts = [`${d.roadmap.itemsLeft} step${d.roadmap.itemsLeft === 1 ? "" : "s"} left`];
    if (d.roadmap.nextTitle) parts.push(`Next: ${d.roadmap.nextTitle}`);
    if (d.roadmap.overdue > 0) parts.push(`⚠️ ${d.roadmap.overdue} overdue`);
    fields.push({ name: "🗺️ Roadmap", value: clampField(parts.join("\n")) });
  }

  return {
    title: `Your daily rundown — ${dateLabel}`,
    color: DIGEST_COLOR,
    fields,
    footer: { text: `${orgName} · RippleUGC` },
  };
}
