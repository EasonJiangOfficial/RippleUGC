import { createHash } from "node:crypto";
import { z } from "zod";
import { GET as listCreators } from "@/app/api/community/creators/route";
import { GET as getCreator } from "@/app/api/community/creators/[id]/route";
import { GET as latestPosts } from "@/app/api/community/creators/[id]/latest-posts/route";
import { GET as topVideos } from "@/app/api/community/creators/[id]/top-videos/route";
import { GET as postDetail } from "@/app/api/org/members/[creatorId]/posts/[postId]/route";
import { GET as dailyTargets } from "@/app/api/org/members/[creatorId]/daily-targets/route";
import { GET as dashboard } from "@/app/api/community/dashboard/route";
import { requireCommunityLeader } from "@/lib/community/auth";
import { callRoute, type RouteResult } from "../call-route";
import { defineTool, type ToolDef } from "../define-tool";
import { appUrl, clip, fail, ok, pageOf } from "../result";

const id = z.string().cuid().max(40);
const paging = { limit: z.number().int().min(1).max(50).default(20), cursor: z.string().max(512).optional() };
const student = { studentId: id };
const topFilters = {
  range: z.enum(["day", "week", "month", "all", "custom"]).default("all"),
  start: z.string().datetime({ offset: true }).optional(),
  end: z.string().datetime({ offset: true }).optional(),
  sort: z.enum(["views", "likes", "comments", "shares", "saves", "recent"]).default("views"),
  dealId: id.optional(),
};
type Row = Record<string, unknown>;
const row = (value: unknown): Row => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Row : {};
const rows = (value: unknown): Row[] => Array.isArray(value) ? value.map(row) : [];
const text = (value: unknown): string | null => typeof value === "string" ? value : null;
const number = (value: unknown): number | null => typeof value === "number" && Number.isFinite(value) ? value : null;
const strings = (value: unknown): string[] => Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
const handles = (value: unknown) => rows(value).map(a => ({ platform: text(a.platform), username: text(a.username) }));
// The roster handler sends deal names without ids; never emit a permanent null id.
const deals = (value: unknown) => rows(value).map(d => { const id = text(d.id); return { ...(id ? { id } : {}), name: text(d.name ?? d.campaignName) }; });
const platforms = (value: unknown) => {
  const p = row(value);
  return { instagram: number(p.instagram), tiktok: number(p.tiktok), youtube: number(p.youtube), facebook: number(p.facebook) };
};
const metrics = (value: unknown) => {
  const p = row(value);
  return { views: number(p.views), likes: number(p.likes), comments: number(p.comments), shares: number(p.shares) };
};
const delta = (value: unknown) => {
  const d = row(value);
  return { current: number(d.current), previous: number(d.previous), deltaPct: number(d.deltaPct), direction: text(d.direction) };
};
const studentUrl = (studentId: string) => appUrl(`/community/creators/${encodeURIComponent(studentId)}`);
const route = (response: RouteResult, project: (json: unknown) => Row) => ({ ...response, project });

/** Only membership denials are normalized; permission and wiring failures retain the framework map. */
function memberResult(response: RouteResult): RouteResult {
  const message = row(response.json).error;
  if (response.status === 403 && (message === "Creator is not a member of your community" || message === "Not a member of this org")) {
    return { status: 404, json: {} };
  }
  return response;
}

function cursorHash(filters: unknown) {
  return createHash("sha256").update(JSON.stringify(filters)).digest("hex");
}
function readOffset(cursor: unknown, hash: string): number | null {
  if (cursor === undefined) return 0;
  if (typeof cursor !== "string" || !/^[A-Za-z0-9_-]+$/.test(cursor)) return null;
  try {
    const parsed = row(JSON.parse(Buffer.from(cursor, "base64url").toString()));
    return parsed.h === hash && Number.isSafeInteger(parsed.o) && (parsed.o as number) >= 0 ? parsed.o as number : null;
  } catch { return null; }
}
const cursorFor = (offset: number, hash: string) => Buffer.from(JSON.stringify({ o: offset, h: hash })).toString("base64url");

/** Keep native handler offsets, including rows dropped by pageOf's size cap. */
function page(items: Row[], key: "students" | "posts" | "videos", limit: number, offset: number, hash: string, total: number, hasMore: boolean, community?: Row, capped = false) {
  for (let size = Math.min(limit, Math.max(1, items.length)); size >= 1; size--) {
    const result = pageOf(items, size, undefined, {}, key);
    if (result.isError) return result;
    const body = row(result.structuredContent);
    const kept = rows(body[key]);
    const next = kept.length > 0 && (kept.length < items.length || hasMore) ? cursorFor(offset + kept.length, hash) : null;
    const output = key === "students"
      ? ok({ community, students: kept, nextCursor: next, total, capped })
      : key === "posts" ? ok({ posts: kept, nextCursor: next, total }) : ok({ videos: kept, nextCursor: next, total });
    if (!output.isError) return output;
  }
  return fail("A row is too large. Narrow your request.");
}

/** SDK validates the same shape; parsing here also protects direct/internal callers. */
function coachTool(def: Omit<ToolDef, "scope">): ToolDef {
  return defineTool({
    ...def, scope: "ripple:read", planGate: false,
    handler: async (input, actor) => {
      const parsed = z.object(def.inputSchema).strict().safeParse(input);
      if (!parsed.success) {
        if (parsed.error.issues.some(issue => issue.path[0] === "start" || issue.path[0] === "end")) {
          return fail("Send ISO-8601 times with an offset for start and end. Call get_me for your current time zone and offset.");
        }
        return fail(parsed.error.issues.map(issue => `${issue.path.join(".")}: ${issue.message}`).join("; "));
      }
      const args = parsed.data;
      const leader = await requireCommunityLeader();
      if (leader.error) return route({ status: leader.error.status, json: await leader.error.json() }, () => ({}));
      if (args.studentId === actor.userId) return fail("Use the creator tools to view your own account.");
      return def.handler({ ...args, _community: { id: leader.communityId, name: leader.communityName } }, actor);
    },
  });
}

const publishedRow = (p: Row) => ({
  platformPostId: text(p.postId), platform: text(p.platform), username: text(p.username), caption: clip(text(p.caption)),
  // aggregateLatestPosts carries no comments, shares or local time: those keys are left out, not null.
  views: number(p.views), likes: number(p.likes),
  postedAt: text(p.postedAt), permalink: text(p.permalinkUrl),
});
const topRow = (p: Row) => ({
  postId: text(p.postId), platform: text(p.platform), platforms: strings(p.platforms), username: text(p.username),
  caption: clip(text(p.caption)), views: number(p.views), likes: number(p.likes), comments: number(p.comments),
  shares: number(p.shares), saves: number(p.saves), postedAt: text(p.postedAt), permalink: text(p.permalinkUrl),
});

export const orgTools: ToolDef[] = [
  coachTool({
    name: "list_students", title: "Community students", description: "List students in your community by name, handle, views or videos.",
    inputSchema: { query: z.string().max(200).optional(), sort: z.enum(["views", "videos", "name"]).default("name"), ...paging },
    handler: async (args, actor) => {
      const community = row(args._community);
      const hash = cursorHash({ tool: "list_students", userId: actor.userId, communityId: community.id, query: args.query, sort: args.sort });
      const offset = readOffset(args.cursor, hash);
      if (offset === null) return fail("Invalid cursor; call again without cursor");
      const response = await callRoute(listCreators, { method: "GET", path: "/api/community/creators" });
      if (response.status < 200 || response.status >= 300) return route(response, () => ({}));
      const query = String(args.query ?? "").toLowerCase();
      const students = rows(row(response.json).creators).filter(c => c.creatorId !== actor.userId).map(c => ({
        studentId: text(c.creatorId), name: text(c.name), handles: handles(c.accounts), activeDeals: deals(c.deals),
        views: number(c.totalViews), videos: number(c.videoCount), appUrl: studentUrl(String(c.creatorId)),
      })).filter(c => !query || [c.name, ...c.handles.map(h => h.username)].some(v => v?.toLowerCase().includes(query)));
      students.sort((a, b) => (args.sort === "views" ? (b.views ?? 0) - (a.views ?? 0) : args.sort === "videos" ? (b.videos ?? 0) - (a.videos ?? 0) : (a.name ?? "").localeCompare(b.name ?? "")) || (a.studentId ?? "").localeCompare(b.studentId ?? ""));
      if (offset > students.length) return fail("Invalid cursor; call again without cursor");
      const limit = args.limit as number;
      return page(students.slice(offset, offset + limit), "students", limit, offset, hash, students.length, offset + limit < students.length, community, row(response.json).truncated === true);
    },
  }),
  coachTool({
    name: "get_student", title: "Student details", description: "Get a community student's handles, deals and activity without financial or contact details.", inputSchema: student,
    handler: async args => route(memberResult(await callRoute(getCreator, { method: "GET", path: `/api/community/creators/${args.studentId}`, params: { id: args.studentId as string } })), json => {
      const data = row(json), c = row(data.creator), facts = row(data.now), status = row(facts.status), roadmap = row(facts.roadmap);
      return {
        studentId: text(c.id), name: text(c.name), handles: handles(c.accounts), deals: deals(data.campaignOptions),
        totals: { views: number(c.totalViews), videos: number(c.videoCount) }, byPlatform: platforms(data.viewsPerPlatform),
        recentFacts: { status: { id: text(status.id), label: text(status.label) }, dayN: number(facts.dayN), roadmap: { done: number(roadmap.done), total: number(roadmap.total), overdue: number(roadmap.overdue) }, lastCheckIn: text(facts.lastCheckIn), videosLast7d: number(facts.videosLast7d), openAlerts: rows(facts.openAlerts).map(a => ({ id: text(a.id), title: clip(text(a.title)) })) },
        appUrl: studentUrl(args.studentId as string),
      };
    }),
  }),
  coachTool({
    name: "list_student_posts", title: "Student published posts", description: "List a community student's published posts, up to 48 per page.",
    inputSchema: { ...student, dealId: id.optional(), ...paging, limit: z.number().int().min(1).max(48).default(20) },
    handler: async (args, actor) => {
      const hash = cursorHash({ tool: "list_student_posts", userId: actor.userId, community: args._community, studentId: args.studentId, dealId: args.dealId });
      const offset = readOffset(args.cursor, hash);
      if (offset === null) return fail("Invalid cursor; call again without cursor");
      const response = memberResult(await callRoute(latestPosts, { method: "GET", path: `/api/community/creators/${args.studentId}/latest-posts`, params: { id: args.studentId as string }, query: { campaignId: args.dealId as string | undefined, offset, limit: args.limit as number } }));
      if (response.status < 200 || response.status >= 300) return route(response, () => ({}));
      const data = row(response.json);
      return page(rows(data.posts).map(publishedRow), "posts", args.limit as number, offset, hash, number(data.total) ?? 0, data.nextOffset != null);
    },
  }),
  coachTool({
    name: "get_student_top_videos", title: "Student top videos", description: "Rank a community student's videos by engagement or date. Custom ranges require start and end times with offsets.",
    inputSchema: { ...student, ...topFilters, ...paging },
    handler: async (args, actor) => {
      if (args.range === "custom" && (!args.start || !args.end || new Date(args.start as string) > new Date(args.end as string))) return fail("Custom range requires start and end, with start on or before end.");
      const start = args.start ? new Date(args.start as string).toISOString() : undefined;
      const end = args.end ? new Date(args.end as string).toISOString() : undefined;
      const hash = cursorHash({ tool: "get_student_top_videos", userId: actor.userId, community: args._community, studentId: args.studentId, dealId: args.dealId, range: args.range, start, end, sort: args.sort });
      const offset = readOffset(args.cursor, hash);
      if (offset === null) return fail("Invalid cursor; call again without cursor");
      const response = memberResult(await callRoute(topVideos, { method: "GET", path: `/api/community/creators/${args.studentId}/top-videos`, params: { id: args.studentId as string }, query: { range: args.range as string, sort: args.sort as string, start, end, campaignId: args.dealId as string | undefined, offset, limit: args.limit as number } }));
      if (response.status < 200 || response.status >= 300) return route(response, () => ({}));
      const data = row(response.json);
      return page(rows(data.videos).map(topRow), "videos", args.limit as number, offset, hash, number(data.total) ?? 0, data.nextOffset != null);
    },
  }),
  coachTool({
    name: "get_student_post", title: "Student post details", description: "Get a community student's post metrics, platform copies and coach feedback.", inputSchema: { ...student, postId: id },
    handler: async args => route(memberResult(await callRoute(postDetail, { method: "GET", path: `/api/org/members/${args.studentId}/posts/${args.postId}`, params: { creatorId: args.studentId as string, postId: args.postId as string }, query: { orgKind: "community" } })), json => {
      const data = row(json), p = row(data.post), m = metrics(p.metrics);
      return { post: { platform: text(p.platform), username: text(p.username), caption: text(p.caption), views: m.views, likes: m.likes, comments: m.comments, shares: m.shares, postedAt: text(p.postedAt) },
        copies: rows(data.copies).map(c => ({ postId: text(c.postId), platform: text(c.platform), username: text(c.username), metrics: metrics(c.metrics) })),
        feedback: rows(data.feedback).map(f => ({ at: text(f.createdAt), text: text(f.body), discordStatus: text(f.discordStatus) })),
      };
    }),
  }),
  coachTool({
    name: "get_student_daily_targets", title: "Student daily targets", description: "Get a community student's daily video targets for a month in YYYY-MM format.",
    inputSchema: { ...student, month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "month must be YYYY-MM").optional() },
    handler: async args => route(memberResult(await callRoute(dailyTargets, { method: "GET", path: `/api/org/members/${args.studentId}/daily-targets`, params: { creatorId: args.studentId as string }, query: { orgKind: "community", month: args.month as string | undefined } })), json => {
      const data = row(json);
      return { month: text(data.month), timezone: text(data.timeZone), days: rows(data.days).map(d => ({ date: text(d.date), target: number(d.target), posted: number(d.posted), result: text(d.status) })) };
    }),
  }),
  coachTool({
    name: "get_community_overview", title: "Community overview", description: "Get community member, video and view totals and daily trends.", inputSchema: { window: z.enum(["30d", "90d"]).default("30d") },
    handler: async args => route(await callRoute(dashboard, { method: "GET", path: "/api/community/dashboard", query: { window: args.window as string } }), json => {
      const data = row(json), hero = row(data.hero), deltas = row(hero.deltas), trends = row(data.trends);
      const cadence = new Map(rows(trends.cadence).map(d => [d.date, number(d.posts)]));
      const joined = new Map(rows(trends.newMembers).map(d => [d.date, number(d.joined)]));
      return { community: args._community, kpis: { members: number(hero.totalMembers), videos: number(hero.totalVideos), views: number(hero.totalViews), deltas: { members: delta(deltas.members), videos: delta(deltas.videos), views: delta(deltas.views) } },
        days: rows(trends.viewsByPlatform).map(d => ({ date: text(d.date), viewsByPlatform: { instagram: number(d.INSTAGRAM), tiktok: number(d.TIKTOK), youtube: number(d.YOUTUBE), facebook: number(d.FACEBOOK), total: number(d.total) }, posted: cadence.get(d.date) ?? 0, newMembers: joined.get(d.date) ?? 0 })),
      };
    }),
  }),
];
