import { createHash } from "node:crypto";
import { z } from "zod";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { prisma } from "@/lib/prisma";
import { GET as postsGet } from "@/app/api/posts/route";
import { GET as postGet } from "@/app/api/posts/[id]/route";
import { GET as historyGet } from "@/app/api/posts/[id]/view-history/route";
import { GET as accountsGet } from "@/app/api/accounts/route";
import { GET as dealsGet } from "@/app/api/campaigns/route";
import { GET as dealGet } from "@/app/api/campaigns/[id]/route";
import { GET as dealStatsGet } from "@/app/api/campaigns/[id]/stats/route";
import { GET as dashboardGet } from "@/app/api/dashboard/route";
import { GET as publishedGet } from "@/app/api/dashboard/latest-posts/route";
import { GET as bandsGet } from "@/app/api/dashboard/analytics-bands/route";
import { GET as topGet } from "@/app/api/dashboard/top-videos/route";
import { GET as financesGet } from "@/app/api/finances/route";
import { GET as importGet } from "@/app/api/videos/import/[id]/route";
import { GET as creatorInfoGet } from "@/app/api/accounts/[id]/tiktok-creator-info/route";
import { postingBlock } from "@/lib/connected-account/deal-posting";
import type { McpActor } from "../actor";
import { callRoute, type RouteResult } from "../call-route";
import { defineTool, type RouteToolResult, type ToolDef } from "../define-tool";
import { appUrl, clip, fail, localTime, NOT_FOUND, ok, pageOf, resolveTimezone } from "../result";
import { redactMcpSecrets } from "../redact";

type Row = Record<string, unknown>;
const object = (value: unknown): Row => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Row : {};
const rows = (value: unknown): Row[] => Array.isArray(value) ? value.map(object) : [];
const text = (value: unknown): string | null => typeof value === "string" ? value : null;
const number = (value: unknown): number | null => {
  if (typeof value !== "number" && typeof value !== "string") return null;
  if (value === "") return null;
  const result = Number(value);
  return Number.isFinite(result) ? result : null;
};
const strings = (value: unknown): string[] => Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
const iso = (value: unknown): string | null => {
  if (!(value instanceof Date) && typeof value !== "string") return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
};
// The actor session intentionally omits timezone; use the same selected read as get_me.
async function timezone(actor: McpActor): Promise<string> {
  const user = await prisma.user.findUnique({ where: { id: actor.userId }, select: { timezone: true } });
  return resolveTimezone(user?.timezone ?? null).timezone;
}
const local = (value: unknown, tz: string) => {
  const date = iso(value);
  return date ? localTime(new Date(date), tz).local : null;
};
const id = z.string().cuid().max(40);
const time = z.string().datetime({ offset: true });
const platform = z.enum(["INSTAGRAM", "TIKTOK", "YOUTUBE", "FACEBOOK"]);
const limit = z.number().int().min(1).max(50).default(20);
const cursor = z.string().max(1000).optional();
const pagination = { limit, cursor };
const period = { from: time.optional(), to: time.optional() };
const queryTime = (value: unknown) => typeof value === "string" ? new Date(value).toISOString() : undefined;
const queryText = (value: unknown) => typeof value === "string" ? value : undefined;

/** Leave all handler failures to the framework's single error map. */
function routeError(route: RouteResult): RouteToolResult | undefined {
  return route.status < 200 || route.status >= 300 ? { ...route, project: () => ({}) } : undefined;
}
function readTool(def: Omit<ToolDef, "scope">): ToolDef {
  return defineTool({ ...def, scope: "ripple:read", async handler(raw, actor) {
    const parsed = z.object(def.inputSchema).strict().safeParse(raw);
    if (!parsed.success) {
      const invalidTime = parsed.error.issues.some(issue => issue.code === "invalid_string" && issue.validation === "datetime");
      if (invalidTime) {
        const tz = await timezone(actor);
        const now = localTime(new Date(), tz);
        return fail(`Send an ISO-8601 time with an offset. Your zone is ${tz} (UTC${now.offset}) and it is now ${now.local}.`);
      }
      return fail(parsed.error.issues.map(issue => `${issue.path.join(".")}: ${issue.message}`).join("; "));
    }
    const args = parsed.data;
    for (const [start, end] of [["from", "to"], ["start", "end"]]) {
      if (typeof args[start] === "string" && typeof args[end] === "string" && Date.parse(args[start]) > Date.parse(args[end])) {
        return fail(`${start} must be on or before ${end}.`);
      }
    }
    return def.handler(args, actor);
  } });
}

/** pageOf owns row dropping. Reserve room for small, explicitly projected metadata. */
function page(items: Row[], args: Row, actor: McpActor, tool: string, rowKey: string, extra: Row = {}): CallToolResult {
  const filters = { tool, userId: actor.userId, ...args, cursor: undefined, limit: undefined };
  let requested = args.limit as number;
  for (;;) {
    const result = pageOf(items, requested, queryText(args.cursor), filters, rowKey);
    if (result.isError) return result;
    const body = object(result.structuredContent);
    const final = ok({ [rowKey]: body[rowKey], nextCursor: body.nextCursor, total: body.total, ...extra });
    if (!final.isError) return final;
    const count = rows(body[rowKey]).length;
    if (count <= 1) return final;
    requested = count - 1;
  }
}

function cursorHash(filters: Row) {
  return createHash("sha256").update(JSON.stringify(filters)).digest("hex");
}
function remoteFilters(args: Row, actor: McpActor, tool: string) {
  return { tool, userId: actor.userId, ...args, cursor: undefined, limit: undefined };
}
function offsetOf(args: Row, actor: McpActor, tool: string): number | CallToolResult {
  if (!args.cursor) return 0;
  try {
    if (!/^[A-Za-z0-9_-]+$/.test(args.cursor as string)) throw new Error();
    const parsed = JSON.parse(Buffer.from(args.cursor as string, "base64url").toString());
    if (!Number.isSafeInteger(parsed.o) || parsed.o < 0 || parsed.h !== cursorHash(remoteFilters(args, actor, tool))) throw new Error();
    return parsed.o;
  } catch { return fail("Invalid cursor; call again without cursor"); }
}
function remotePage(items: Row[], total: number, offset: number, args: Row, actor: McpActor, tool: string, key: string): CallToolResult {
  if (offset > total) return fail("Invalid cursor; call again without cursor");
  const initial = pageOf(items, args.limit as number, undefined, {}, key);
  if (initial.isError) return initial;
  const kept = rows(object(initial.structuredContent)[key]);
  for (;;) {
    const next = offset + kept.length;
    const nextCursor = kept.length && next < total
      ? Buffer.from(JSON.stringify({ o: next, h: cursorHash(remoteFilters(args, actor, tool)) })).toString("base64url") : null;
    const result = ok({ [key]: kept, nextCursor, total });
    if (!result.isError || kept.length <= 1) return result;
    kept.pop();
  }
}

const dealRef = (value: unknown) => {
  const d = object(value);
  return text(d.id) ? { id: text(d.id), name: text(d.name) } : null;
};
function dealRow(d: Row): Row {
  const brand = object(d.brand);
  const kind = d.brandId ? brand.orgType === "COMMUNITY" ? "community" : "brand" : "personal";
  return {
    id: text(d.id), name: text(d.name), kind,
    brandName: text(brand.brandName) ?? text(brand.name), archived: !!d.archivedAt,
    requiredPlatforms: strings(d.requiredPlatforms), dailyVideoTarget: number(d.dailyVideos),
    approval: { required: d.requireApproval === true, mode: text(d.approvalMode) },
    accountCount: rows(d.connectedAccounts).length,
    // From the same payload the composer reads; no extra query.
    postableAccounts: Object.fromEntries(["INSTAGRAM", "TIKTOK", "YOUTUBE", "FACEBOOK"].map(p => [p, rows(d.connectedAccounts).filter(a => a.platform === p && !postingBlock(a)).length])),
    appUrl: appUrl(`/campaigns/${encodeURIComponent(text(d.id) ?? "")}`),
  };
}
function approval(p: Row) {
  const held = p.status === "PENDING_APPROVAL";
  const campaign = object(p.campaign);
  const branded = typeof p.isBrandSponsored === "boolean" ? p.isBrandSponsored
    : !!campaign.brandId && object(campaign.brand).orgType !== "COMMUNITY";
  return { held, by: held ? branded ? "brand" : "you" : null };
}
function target(t: Row, detailed = false): Row {
  const account = object(t.connectedAccount);
  const metrics = object(t.metrics);
  const p = text(account.platform) ?? text(t.platform);
  const views = p === "SNAPCHAT" ? "not imported" : number(metrics.viewCount) ?? number(t.viewCount);
  if (!detailed) return {
    id: text(t.id), accountId: text(account.id) ?? text(t.connectedAccountId), platform: p,
    username: text(account.username) ?? text(t.username), status: text(t.status), views,
  };
  return {
    id: text(t.id), platform: p, username: text(account.username) ?? text(t.username),
    status: text(t.status), error: text(t.error), permalink: text(metrics.permalinkUrl) ?? text(t.permalinkUrl),
    views, likes: number(metrics.likeCount) ?? number(t.likeCount), comments: number(metrics.commentCount) ?? number(t.commentCount),
    publishedAt: iso(t.publishedAt), settings: {
      youtubeTitle: text(t.youtubeTitle), youtubePrivacy: text(t.youtubePrivacy),
      igTrialReel: t.igTrialReelType === "manual" || t.igTrialReelType === "performance"
        ? true : typeof t.swelloTrialReel === "boolean" ? t.swelloTrialReel : null,
      tiktokPrivacy: text(t.tiktokPrivacyLevel),
    },
  };
}
async function checkDeal(dealId: unknown): Promise<RouteToolResult | undefined> {
  if (!dealId) return;
  return routeError(await callRoute(dealGet, { method: "GET", path: `/api/campaigns/${dealId}`, params: { id: dealId as string } }));
}

const listPosts = readTool({
  name: "list_posts", title: "Your planned posts", description: "List and filter your planner posts. Use list_published_posts for older publishing history.",
  inputSchema: {
    status: z.array(z.enum(["PENDING_APPROVAL", "SCHEDULED", "PUBLISHING", "PUBLISHED", "PARTIALLY_PUBLISHED", "FAILED", "CANCELLED", "REJECTED"])).optional(),
    phase: z.array(z.enum(["NOT_STARTED", "FILMING", "EDITING", "FEEDBACK", "ERROR", "POSTED"])).optional(),
    dealId: id.optional(), accountId: id.optional(), platform: platform.optional(), ...period,
    query: z.string().max(280).optional(), order: z.enum(["asc", "desc"]).default("asc"), ...pagination,
  },
  async handler(args, actor) {
    const missing = await checkDeal(args.dealId);
    if (missing) return missing;
    if (args.accountId) {
      const accounts = await callRoute(accountsGet, { method: "GET", path: "/api/accounts" });
      const error = routeError(accounts);
      if (error) return error;
      if (!rows(accounts.json).some(a => a.id === args.accountId)) return fail(NOT_FOUND);
    }
    const response = await callRoute(postsGet, { method: "GET", path: "/api/posts" });
    const error = routeError(response);
    if (error) return error;
    const posts = rows(response.json);
    const campaigns = new Map<string, Row>();
    if (posts.some(p => p.campaignId)) {
      for (const archived of ["0", "1"]) {
        const deals = await callRoute(dealsGet, { method: "GET", path: "/api/campaigns", query: { archived } });
        const error = routeError(deals);
        if (error) return error;
        for (const d of rows(deals.json)) if (typeof d.id === "string") campaigns.set(d.id, d);
      }
    }
    const tz = await timezone(actor);
    const filtered = posts.filter(p => {
      if (args.status && !strings(args.status).includes(p.status as string)) return false;
      if (args.phase && !strings(args.phase).includes(p.creativePhase as string)) return false;
      if (args.dealId && p.campaignId !== args.dealId) return false;
      const targets = rows(p.targets);
      if (args.accountId || args.platform) {
        if (!targets.some(t => (!args.accountId || (object(t.connectedAccount).id ?? t.connectedAccountId) === args.accountId)
          && (!args.platform || (object(t.connectedAccount).platform ?? t.platform) === args.platform))) return false;
      }
      const scheduled = iso(p.scheduledAt);
      if (args.from && (!scheduled || scheduled < queryTime(args.from)!)) return false;
      if (args.to && (!scheduled || scheduled > queryTime(args.to)!)) return false;
      const haystack = [p.description, p.script, object(p.video).filename, campaigns.get(p.campaignId as string)?.name].map(v => text(v) ?? "").join(" ");
      return !args.query || haystack.toLowerCase().includes((args.query as string).toLowerCase());
    }).sort((a, b) => {
      const cmp = (iso(a.scheduledAt) ?? "").localeCompare(iso(b.scheduledAt) ?? "") || (text(a.id) ?? "").localeCompare(text(b.id) ?? "");
      return args.order === "desc" ? -cmp : cmp;
    });
    return page(filtered.map(p => {
      const campaign = object(p.campaignId ? campaigns.get(p.campaignId as string) : p.campaign);
      const video = object(p.video);
      const hasFootage = !!text(video.id);
      return {
        id: text(p.id), status: text(p.status), phase: text(p.creativePhase),
        kind: p.premiumRail || p.publishHandoff || p.publishTransport ? "legacy_boosted" : !hasFootage && !rows(p.targets).length ? "planner_slot" : "post",
        scheduledAt: iso(p.scheduledAt), scheduledAtLocal: local(p.scheduledAt, tz), deal: dealRef(campaign),
        caption: clip(text(p.description)), hasFootage, video: hasFootage ? { id: text(video.id), filename: clip(text(video.filename)) } : null,
        approval: approval({ status: p.status, campaign }), targets: rows(p.targets).map(t => target(t)),
        appUrl: appUrl(`/posts/${encodeURIComponent(text(p.id) ?? "")}`),
      };
    }), args, actor, "list_posts", "posts", { capped: posts.length >= 500 });
  },
});

const getPost = readTool({
  name: "get_post", title: "Post details", description: "Read one of your posts, including target status, earnings and optional view history.",
  inputSchema: { postId: id, includeViewHistory: z.boolean().optional() },
  async handler(args, actor) {
    const response = await callRoute(postGet, { method: "GET", path: `/api/posts/${args.postId}`, params: { id: args.postId as string } });
    const error = routeError(response);
    if (error) return error;
    const p = object(response.json);
    const tz = await timezone(actor);
    const v = object(p.video);
    const revenue = object(p.revenue);
    const result: Row = {
      id: text(p.id), caption: text(p.description), hashtags: text(p.hashtags), script: text(p.script), firstComment: text(p.firstComment),
      status: text(p.status), phase: text(p.creativePhase), scheduledAt: iso(p.scheduledAt), scheduledAtLocal: local(p.scheduledAt, tz),
      deal: dealRef(p.campaign), video: text(v.id) ? { id: text(v.id), filename: text(v.filename), durationSec: number(v.durationSec) } : null,
      approval: { ...approval(p), rejectionReason: text(p.rejectionReason) }, targets: rows(p.targets).map(t => target(t, true)),
      earnings: p.revenue ? { base: number(revenue.base), bonus: number(revenue.bonus), cpm: number(revenue.cpm), total: number(revenue.total) } : null,
      appUrl: appUrl(`/posts/${encodeURIComponent(text(p.id) ?? "")}`),
    };
    if (args.includeViewHistory) {
      const history = await callRoute(historyGet, { method: "GET", path: `/api/posts/${args.postId}/view-history`, params: { id: args.postId as string } });
      const error = routeError(history);
      if (error) return error;
      result.viewHistory = rows(object(history.json).series).map(s => {
        const points = rows(s.points).map(p => ({ capturedAt: iso(p.capturedAt), views: number(p.views), likes: number(p.likes), comments: number(p.comments) }))
          .sort((a, b) => (a.capturedAt ?? "").localeCompare(b.capturedAt ?? ""));
        const daily = new Map(points.map(p => [p.capturedAt?.slice(0, 10), p]));
        const kept = [...daily.values()].slice(-60);
        if (kept.length < points.length) result.viewHistoryTrimmed = true;
        return { id: text(s.id), platform: text(s.platform), username: text(s.username), points: kept };
      });
    }
    return ok(result);
  },
});

const listPublished = readTool({
  name: "list_published_posts", title: "Published posts", description: "Read your publishing history, newest first. Up to 48 posts per page.",
  inputSchema: { dealId: id.optional(), limit: z.number().int().min(1).max(48).default(20), cursor },
  async handler(args, actor) {
    const offset = offsetOf(args, actor, "list_published_posts");
    if (typeof offset !== "number") return offset;
    const missing = await checkDeal(args.dealId);
    if (missing) return missing;
    const response = await callRoute(publishedGet, { method: "GET", path: "/api/dashboard/latest-posts", query: {
      campaignId: queryText(args.dealId), offset, limit: args.limit as number,
    } });
    const error = routeError(response);
    if (error) return error;
    const tz = await timezone(actor);
    const body = object(response.json);
    return remotePage(rows(body.posts).map(p => ({
      platformPostId: text(p.postId), platform: text(p.platform), username: text(p.username), caption: clip(text(p.caption)),
      // aggregateLatestPosts carries no comments or shares: left out, never a permanent null.
      views: number(p.views), likes: number(p.likes),
      postedAt: iso(p.postedAt), postedAtLocal: local(p.postedAt, tz), permalink: text(p.permalinkUrl),
    })), number(body.total) ?? 0, offset, args, actor, "list_published_posts", "posts");
  },
});

const listVideos = readTool({
  name: "list_videos", title: "Your uploaded videos", description: "Find your uploaded footage and whether it is ready. Add a video with import_video, or give the user get_upload_link.",
  inputSchema: { query: z.string().max(280).optional(), unusedOnly: z.boolean().optional(), ...pagination },
  async handler(args, actor) {
    const videos = await prisma.video.findMany({ where: { userId: actor.userId }, select: {
      id: true, filename: true, durationSec: true, sizeBytes: true, createdAt: true, clipsDeletedAt: true,
    }, orderBy: { createdAt: "desc" }, take: 500 });
    const used = args.unusedOnly && videos.length ? await prisma.scheduledPost.findMany({
      where: { userId: actor.userId, videoId: { in: videos.map(v => v.id) }, status: { not: "CANCELLED" } }, select: { videoId: true },
    }) : [];
    const usedIds = new Set(used.map(p => p.videoId));
    return page(videos.filter(v => !usedIds.has(v.id) && (!args.query || v.filename.toLowerCase().includes((args.query as string).toLowerCase()))).map(v => ({
      id: v.id, filename: clip(v.filename), durationSec: v.durationSec, sizeMB: Number(v.sizeBytes) / (1024 * 1024),
      uploadedAt: iso(v.createdAt), ready: !v.clipsDeletedAt, notReadyReason: v.clipsDeletedAt ? "clips_deleted" : null,
    })), args, actor, "list_videos", "videos", { uploadUrl: appUrl("/posts/create") });
  },
});

const listAccounts = readTool({
  name: "list_accounts", title: "Your social accounts", description: "Read your social accounts and posting availability. Manage connections in Settings.",
  // GET /api/accounts never returns disconnected rows, so there is no includeDisconnected input.
  inputSchema: { platform: platform.optional(), dealId: id.optional() },
  async handler(args) {
    const missing = await checkDeal(args.dealId);
    if (missing) return missing;
    const response = await callRoute(accountsGet, { method: "GET", path: "/api/accounts", query: { campaignId: queryText(args.dealId) } });
    const error = routeError(response);
    if (error) return error;
    return ok({ accounts: rows(response.json).filter(a => (!args.platform || a.platform === args.platform) && !a.disconnectedAt).map(a => {
      // The composer's rule (lib/connected-account/deal-posting.ts), not a second notion.
      const blockedBy = postingBlock(a);
      return {
        id: text(a.id), platform: text(a.platform), username: text(a.username), displayName: text(a.displayName), followers: number(a.followersCount),
        deal: dealRef(a.campaign), canPost: blockedBy === null, blockedBy,
        tokenExpiresInDays: number(a.tokenExpiresInDays), appUrl: appUrl("/settings"),
      };
    }) });
  },
});

const listDeals = readTool({
  name: "list_deals", title: "Your deals", description: "List your personal, brand and community deals, including archived deals when requested.",
  inputSchema: { archived: z.boolean().default(false), ...pagination },
  async handler(args, actor) {
    const response = await callRoute(dealsGet, { method: "GET", path: "/api/campaigns", query: { archived: args.archived ? "1" : "0" } });
    const error = routeError(response);
    if (error) return error;
    return page(rows(response.json).map(dealRow), args, actor, "list_deals", "deals");
  },
});

const getDeal = readTool({
  name: "get_deal", title: "Deal details", description: "Read one of your deals, its accounts, activity stats and your pay terms. Community deals carry no pay terms.",
  inputSchema: { dealId: id },
  async handler(args) {
    const response = await callRoute(dealGet, { method: "GET", path: `/api/campaigns/${args.dealId}`, params: { id: args.dealId as string } });
    const error = routeError(response);
    if (error) return error;
    const stats = await callRoute(dealStatsGet, { method: "GET", path: `/api/campaigns/${args.dealId}/stats`, params: { id: args.dealId as string } });
    const statsError = routeError(stats);
    if (statsError) return statsError;
    const d = object(response.json);
    const s = object(stats.json);
    const summary = dealRow(d);
    const sum = (key: string) => rows(s.timeseries).reduce((total, day) => total + (number(day[key]) ?? 0), 0);
    return ok({
      ...summary, accounts: rows(d.connectedAccounts).map(a => ({ id: text(a.id), platform: text(a.platform), username: text(a.username), canPost: !postingBlock(a), blockedBy: postingBlock(a) })),
      stats: { videos: number(s.postCount), views: sum("views"), likes: sum("likes"), comments: sum("comments") },
      payTerms: summary.kind === "community" ? null : {
        paymentPerVideo: number(d.paymentPerVideo), basePayMinViews: number(d.basePayMinViews), cpmRate: number(d.cpmRate),
        viewBonuses: rows(d.viewBonuses).map(b => ({ views: number(b.views), bonus: number(b.bonus) })),
      },
    });
  },
});

const analytics = readTool({
  name: "get_analytics_summary", title: "Your analytics summary", description: "Read your views, engagement, publishing counts and live queue. No earnings are included.",
  inputSchema: { ...period },
  async handler(args) {
    const from = queryTime(args.from), to = queryTime(args.to);
    const response = await callRoute(dashboardGet, { method: "GET", path: "/api/dashboard", query: { from, to } });
    const error = routeError(response);
    if (error) return error;
    const d = object(response.json);
    return ok({
      window: { from: from ?? null, to: to ?? null },
      views: { total: number(d.totalViews), instagram: number(d.instagramViews), tiktok: number(d.tiktokViews), youtube: number(d.youtubeViews) },
      likes: number(d.totalLikes), comments: number(d.totalComments), videosPosted: number(d.totalPosted),
      publishedToday: number(d.publishedToday), publishedThisWeek: number(d.publishedThisWeek),
      queue: { scheduled: number(d.scheduledCount), failed: number(d.failedTotal) },
    });
  },
});

const viewsOverTime = readTool({
  name: "get_views_over_time", title: "Views over time", description: "Read daily views by platform and posting counts over 30 or 90 days, or a custom time window.",
  inputSchema: { window: z.enum(["30d", "90d"]).optional(), ...period },
  async handler(args) {
    if (!!args.from !== !!args.to) return fail("Send both from and to for a custom window.");
    const from = queryTime(args.from), to = queryTime(args.to);
    if (from && to && Date.parse(to) - Date.parse(from) > 180 * 86_400_000) return fail("Use a window of 180 days or less.");
    const response = await callRoute(bandsGet, { method: "GET", path: "/api/dashboard/analytics-bands", query: { window: queryText(args.window) ?? "30d", from, to } });
    const error = routeError(response);
    if (error) return error;
    const trends = object(object(response.json).trends);
    const cadence = new Map(rows(trends.cadence).map(p => [text(p.date), number(p.posts)]));
    return ok({ window: from ? { from, to } : text(trends.window) ?? "30d", days: rows(trends.viewsByPlatform).map(p => ({
      date: text(p.date), views: { instagram: number(p.INSTAGRAM), tiktok: number(p.TIKTOK), youtube: number(p.YOUTUBE), facebook: number(p.FACEBOOK), total: number(p.total) },
      posted: cadence.get(text(p.date)) ?? 0,
    })) });
  },
});

function topRow(p: Row): Row {
  return {
    postId: text(p.postId), platform: text(p.platform), platforms: strings(p.platforms), username: text(p.username), caption: clip(text(p.caption)),
    views: number(p.views), likes: number(p.likes), comments: number(p.comments), shares: number(p.shares), saves: number(p.saves),
    postedAt: iso(p.postedAt), permalink: text(p.permalinkUrl),
  };
}
const topVideos = readTool({
  name: "get_top_videos", title: "Your top videos", description: "Rank your published videos by views, engagement or recency within a chosen time range.",
  inputSchema: { range: z.enum(["day", "week", "month", "all", "custom"]).default("all"), start: time.optional(), end: time.optional(),
    sort: z.enum(["views", "likes", "comments", "shares", "saves", "recent"]).default("views"), dealId: id.optional(), ...pagination },
  async handler(args, actor) {
    if (args.range === "custom" && (!args.start || !args.end)) return fail("A custom range requires start and end with offsets.");
    if (args.range !== "custom" && (args.start || args.end)) return fail("Use range custom with start and end to filter by those times.");
    const missing = await checkDeal(args.dealId);
    if (missing) return missing;
    const directSort = args.sort === "views" || args.sort === "recent";
    const offset = directSort ? offsetOf(args, actor, "get_top_videos") : 0;
    if (typeof offset !== "number") return offset;
    const query = { range: queryText(args.range), start: queryTime(args.start), end: queryTime(args.end), campaignId: queryText(args.dealId),
      sort: directSort ? args.sort as string : "recent", limit: directSort ? Math.min(args.limit as number, 48) : 48 };
    const response = await callRoute(topGet, { method: "GET", path: "/api/dashboard/top-videos", query: { ...query, offset } });
    const error = routeError(response);
    if (error) return error;
    const body = object(response.json);
    const videos = rows(body.videos).map(topRow);
    if (directSort) return remotePage(videos, number(body.total) ?? 0, offset, args, actor, "get_top_videos", "videos");
    // Bound full-table route scans, then rank the newest videos by the requested metric.
    let next = number(body.nextOffset);
    for (let extraPages = 0; next !== null && extraPages < 5; extraPages++) {
      const response = await callRoute(topGet, { method: "GET", path: "/api/dashboard/top-videos", query: { ...query, offset: next, limit: 48 } });
      const error = routeError(response);
      if (error) return error;
      const batch = object(response.json);
      videos.push(...rows(batch.videos).map(topRow));
      const following = number(batch.nextOffset);
      if (following !== null && following <= next) return fail("Unable to page videos. Try again with a narrower range.");
      next = following;
    }
    videos.sort((a, b) => (number(b[args.sort as string]) ?? -1) - (number(a[args.sort as string]) ?? -1)
      || (text(a.postId) ?? "").localeCompare(text(b.postId) ?? ""));
    return page(videos, args, actor, "get_top_videos", "videos", {
      capped: next !== null,
      ...(next !== null ? { note: "Ranked the first 288 videos by date. Narrow the time range or deal for a complete ranking." } : {}),
    });
  },
});

const earnings = readTool({
  name: "get_earnings", title: "Your earnings", description: "Read your own earnings totals, totals by deal and paged video earnings. No payout destinations are included.",
  inputSchema: { start: time.optional(), end: time.optional(), ...pagination },
  async handler(args, actor) {
    const all = await callRoute(financesGet, { method: "GET", path: "/api/finances" });
    const error = routeError(all);
    if (error) return error;
    const windowed = args.start || args.end ? await callRoute(financesGet, { method: "GET", path: "/api/finances", query: { start: queryTime(args.start), end: queryTime(args.end) } }) : all;
    const windowError = routeError(windowed);
    if (windowError) return windowError;
    const d = object(windowed.json), lifetime = object(object(all.json).summary);
    return page(rows(d.earnings).map(v => {
      const best = rows(v.targets).sort((a, b) => (number(b.viewCount) ?? -1) - (number(a.viewCount) ?? -1))[0];
      return { platform: text(best?.platform), views: number(v.totalViews), earned: number(v.totalEarned), postedAt: iso(v.postedAt) };
    }), args, actor, "get_earnings", "videos", {
      summary: { allTime: number(lifetime.totalEarned), thisMonth: number(lifetime.thisMonth), inWindow: number(object(d.summary).totalEarned) },
      byDeal: rows(d.campaignEarnings).map(d => ({ dealId: text(d.campaignId), name: text(d.campaignName), earned: number(d.totalEarned), viewBonus: number(d.bonusDelta) })),
    });
  },
});

const IMPORT_NEXT: Record<string, string> = {
  queued: "call get_video_import again in a few seconds",
  downloading: "call get_video_import again in a few seconds",
  done: "pass videoId to update_post or schedule_post",
  failed: "tell the user the error",
};
const getVideoImport = readTool({
  name: "get_video_import", title: "Video import status", description: "Check a video import started with import_video. When status is done, pass videoId to update_post or schedule_post.",
  inputSchema: { importId: z.string().regex(/^[a-z0-9]{20,40}$/, "Use the importId from import_video.") },
  async handler(args) {
    const importId = String(args.importId);
    const response = await callRoute(importGet, { method: "GET", path: `/api/videos/import/${importId}`, params: { id: importId } });
    const error = routeError(response);
    if (error) return error;
    const body = object(response.json);
    const status = ["queued", "downloading", "done", "failed"].includes(text(body.status) ?? "") ? text(body.status)! : "queued";
    return ok({
      importId, status,
      videoId: status === "done" ? text(body.videoId) : null,
      error: status === "failed" ? clip(text(body.error) ?? "The import failed. Try again.") : null,
      next: IMPORT_NEXT[status],
    });
  },
});

const getUploadLink = readTool({
  name: "get_upload_link", title: "Link to add a video", description: "Get a link that opens one of your posts in Ripple with the video picker ready, for when the user would rather drop the file in Ripple themselves.",
  inputSchema: { postId: id },
  async handler(args) {
    const postId = String(args.postId);
    const response = await callRoute(postGet, { method: "GET", path: `/api/posts/${postId}`, params: { id: postId } });
    const error = routeError(response);
    if (error) return error;
    return ok({ postId, uploadUrl: appUrl(`/posts/${encodeURIComponent(postId)}?attach=video`) });
  },
});

// TikTok Content Sharing Guidelines point 4, word for word the composer's
// TikTokDisclaimer (components/posts/TikTokPostSettings.tsx), links added.
const MUSIC_USAGE = "Music Usage Confirmation (https://www.tiktok.com/legal/page/global/music-usage-confirmation/en)";
export const TIKTOK_CONSENT_TEXT = {
  standard: `By posting, you agree to TikTok's ${MUSIC_USAGE}.`,
  withBrandedContent: `By posting, you agree to TikTok's Branded Content Policy (https://www.tiktok.com/legal/page/global/bc-policy/en) and ${MUSIC_USAGE}.`,
};
// CSG points 3 and 4: the composer's disclosure explanation and label previews,
// verbatim. Branded content wins when both boxes are on, as in the composer.
export const TIKTOK_DISCLOSURE_TEXT = {
  explanation: "Turn on to disclose that this video promotes goods or services in exchange for something of value, or that it promotes your own business.",
  isBrandOrganic: "Your photo/video will be labeled as 'Promotional content'",
  isBrandedContent: "Your photo/video will be labeled as 'Paid partnership'",
};
const TIKTOK_UPSTREAM = "TikTok did not answer for this account. Try again in a few minutes.";
// TikTok's codes for a dead or under-scoped login (an expired or revoked token
// is access_token_invalid). Only the user can fix these, by reconnecting.
const TIKTOK_RECONNECT_CODES = new Set(["access_token_invalid", "scope_not_authorized", "scope_permission_missed"]);
export interface TikTokPostingOptions {
  accountId: string; username: string | null; nickname: string | null; privacyLevelOptions: string[];
  commentDisabled: boolean; duetDisabled: boolean; stitchDisabled: boolean; maxVideoDurationSec: number | null;
}
/** TikTok creator_info (CSG point 1) for one of the actor's accounts. Shared with the write checks. */
/** `handle` (e.g. "@maya") names the account in the reconnect message; callers that know it pass it. */
export async function tiktokPostingOptions(accountId: string, handle = "this TikTok account"): Promise<{ error: RouteToolResult } | { options: TikTokPostingOptions }> {
  const route = await callRoute(creatorInfoGet, { method: "GET", path: `/api/accounts/${accountId}/tiktok-creator-info`, params: { id: accountId } });
  // A 5xx carries TikTok's or axios's own text: never pass third-party text to
  // the model. Only TikTok's error code is read, to say "reconnect" when that is the fix.
  if (route.status >= 500) {
    const code = text(object(route.json).tiktokErrorCode);
    console.warn(redactMcpSecrets({ evt: "mcp.tiktok_creator_info_failed", status: route.status, code }));
    const message = code && TIKTOK_RECONNECT_CODES.has(code) ? `Reconnect ${handle} in Settings: ${appUrl("/settings")}` : TIKTOK_UPSTREAM;
    return { error: { status: 502, json: { error: message }, project: () => ({}) } };
  }
  // The route answers 401 for "reconnect this account"; the shared map reads 401 as wiring.
  const error = routeError(route.status === 401 ? { ...route, status: 400 } : route);
  if (error) return { error };
  const b = object(route.json);
  return { options: {
    accountId, username: text(b.creatorUsername), nickname: text(b.creatorNickname), privacyLevelOptions: strings(b.privacyLevelOptions),
    commentDisabled: b.commentDisabled === true, duetDisabled: b.duetDisabled === true, stitchDisabled: b.stitchDisabled === true,
    maxVideoDurationSec: number(b.maxVideoPostDurationSec),
  } };
}
const getTikTokPostingOptions = readTool({
  name: "get_tiktok_posting_options", title: "TikTok posting options",
  description: "Read what one of your TikTok accounts allows before a TikTok post. Show the user the nickname, ask them to choose every field in mustAskUser, and show consentText. When they turn on disclosure, show disclosureText.explanation and the label line for their choice. A disabled comment, duet or stitch must be sent false; so must all three for SELF_ONLY. Never choose these values for the user.",
  // creator_info can refresh the token and counts against TikTok's per-token limit.
  limit: { maxRequests: 10, windowSec: 60 },
  inputSchema: { accountId: id },
  async handler(args) {
    const result = await tiktokPostingOptions(String(args.accountId));
    if ("error" in result) return result.error;
    const o = result.options;
    const interactions = ([["allowComment", o.commentDisabled], ["allowDuet", o.duetDisabled], ["allowStitch", o.stitchDisabled]] as const).filter(([, off]) => !off).map(([field]) => field);
    return ok({ ...o, mustAskUser: ["privacyLevel", ...interactions, "disclosureEnabled", "isBrandOrganic", "isBrandedContent"], consentText: TIKTOK_CONSENT_TEXT, disclosureText: TIKTOK_DISCLOSURE_TEXT });
  },
});

export const readTools: ToolDef[] = [listPosts, getPost, listPublished, listVideos, listAccounts, listDeals, getDeal, analytics, viewsOverTime, topVideos, earnings, getVideoImport, getUploadLink, getTikTokPostingOptions];
