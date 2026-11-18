import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { PLANNER_HIDDEN_SHELL_WHERE } from "@/lib/planner/visible-rows-where";
import {
  emptyPipelineCounts,
  PIPELINE_PHASES,
  PIPELINE_VIDEOS_PER_PHASE,
  type CreatorPipelineResponse,
  type PipelinePhase,
} from "@/lib/dashboard/pipeline-types";

const mocks = vi.hoisted(() => ({
  acting: vi.fn(),
  controlled: vi.fn(),
  personal: vi.fn(),
  prisma: {
    campaign: { findMany: vi.fn() },
    scheduledPost: { groupBy: vi.fn(), findMany: vi.fn() },
  },
}));
vi.mock("@/lib/community", () => ({ resolveActingUserId: mocks.acting }));
vi.mock("@/lib/community/session-scope", () => ({
  filterSessionControlledCampaigns: mocks.controlled,
  scopeAdmitsPersonalCampaigns: mocks.personal,
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/storage", () => ({
  getPublicUrl: (path: string) => {
    if (path === "broken") throw new Error("Missing bucket");
    return `https://cdn.test/${path}`;
  },
}));

import { GET } from "@/app/api/dashboard/pipeline/route";

const campaigns = [
  { id: "a", name: "Deal A", userId: "creator", brandId: "org", masterCampaignId: null },
  { id: "b", name: "Deal B", userId: "creator", brandId: "other-org", masterCampaignId: null },
];
const self = { actingUserId: "creator", scopeOrgId: null, impersonating: false, error: null };

function post(id: string, campaignId: string | null, creativePhase: PipelinePhase) {
  return {
    id, campaignId, creativePhase,
    userId: "creator",
    status: "SCHEDULED",
    videoId: `video-${id}` as string | null,
    description: `Caption ${id}`,
    hashtags: null,
    targets: [],
    plannedEditRequests: [],
    scheduledAt: new Date("2026-11-14T12:00:00.000Z"),
    video: { filename: `${id}.mp4`, thumbnailPath: `${id}.jpg` } as {
      filename: string; thumbnailPath: string | null;
    } | null,
    campaign: campaigns.find((campaign) => campaign.id === campaignId) ?? null,
  };
}
type Post = ReturnType<typeof post>;
let posts: Post[];

// Small in-memory Prisma predicate evaluator: the real route + query builder
// run, and fixtures are returned only if their query-time predicates admit them.
function matches(row: Record<string, unknown>, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([key, value]) => {
    if (key === "AND") return (value as Record<string, unknown>[]).every((clause) => matches(row, clause));
    if (key === "OR") return (value as Record<string, unknown>[]).some((clause) => matches(row, clause));
    if (key === "NOT") return !matches(row, value as Record<string, unknown>);
    if (value !== null && typeof value === "object") {
      const filter = value as { in?: unknown[]; notIn?: unknown[]; none?: unknown };
      if (filter.in) return filter.in.includes(row[key]);
      if (filter.notIn) return !filter.notIn.includes(row[key]);
      if (filter.none) return (row[key] as unknown[]).length === 0;
      throw new Error(`Unsupported mock predicate: ${key}`);
    }
    return row[key] === value;
  });
}

async function read(query = "") {
  const response = await GET(new NextRequest(`http://localhost/api/dashboard/pipeline${query}`));
  const body = await response.json() as CreatorPipelineResponse;
  return { response, body };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.acting.mockResolvedValue(self);
  mocks.personal.mockResolvedValue(false);
  mocks.controlled.mockImplementation(async (_org, rows) => rows.filter((row: typeof campaigns[number]) => row.brandId === "org"));
  posts = [
    post("a1", "a", "FILMING"), post("a2", "a", "FILMING"),
    post("a3", "a", "POSTED"), post("b1", "b", "EDITING"),
    post("personal", null, "NOT_STARTED"),
    { ...post("cancelled", "a", "FILMING"), status: "CANCELLED" },
    { ...post("rejected", "a", "FEEDBACK"), status: "REJECTED" },
    { ...post("shell", null, "NOT_STARTED"), status: "CANCELLED", videoId: null, video: null, description: "" },
    { ...post("foreign-user", "a", "ERROR"), userId: "someone-else" },
  ];
  mocks.prisma.campaign.findMany.mockImplementation(async ({ where }) =>
    campaigns.filter((campaign) => where.userId
      ? campaign.userId === where.userId
      : where.id.in.includes(campaign.id)),
  );
  mocks.prisma.scheduledPost.groupBy.mockImplementation(async ({ where }) => {
    const groups = new Map<string, { campaignId: string | null; creativePhase: PipelinePhase; _count: { _all: number } }>();
    for (const row of posts.filter((row) => matches(row, where))) {
      const key = `${row.campaignId}:${row.creativePhase}`;
      const group = groups.get(key) ?? { campaignId: row.campaignId, creativePhase: row.creativePhase, _count: { _all: 0 } };
      group._count._all++;
      groups.set(key, group);
    }
    return [...groups.values()];
  });
  // Like Prisma, a relation comes back only when the select asks for it.
  mocks.prisma.scheduledPost.findMany.mockImplementation(async ({ where, take, select }) =>
    posts.filter((row) => matches(row, where))
      .sort((a, b) => b.scheduledAt.getTime() - a.scheduledAt.getTime() || b.id.localeCompare(a.id))
      .slice(0, take)
      .map(({ campaign, ...row }) => (select?.campaign ? { ...row, campaign } : row)),
  );
});

describe("GET /api/dashboard/pipeline", () => {
  it("names every video's deal from ONE campaign read, with no relation on the six lists", async () => {
    // 2026-11-16 audit, finding R4: each list selected `campaign { name }`, one
    // more statement per list, for names the single read already loads.
    const { body } = await read();

    expect(mocks.prisma.scheduledPost.findMany).toHaveBeenCalledTimes(PIPELINE_PHASES.length);
    for (const [args] of mocks.prisma.scheduledPost.findMany.mock.calls) {
      expect(args.select.campaign).toBeUndefined();
      expect(args.select.video).toEqual({ select: { filename: true, thumbnailPath: true } });
    }
    expect(mocks.prisma.campaign.findMany).toHaveBeenCalledTimes(1);
    expect(mocks.prisma.campaign.findMany.mock.calls[0][0].where.id.in.sort()).toEqual(["a", "b"]);
    const nameOf = Object.fromEntries(body.videos.map((video) => [video.id, video.campaignName]));
    expect(nameOf).toMatchObject({ a1: "Deal A", a3: "Deal A", b1: "Deal B", personal: "No deal" });
  });

  it("still names a deal that only the lists saw (a row written between the two reads)", async () => {
    const real = mocks.prisma.scheduledPost.groupBy.getMockImplementation()!;
    // The grouped read ran a moment earlier and never saw deal B's post.
    mocks.prisma.scheduledPost.groupBy.mockImplementation(async (args) =>
      (await real(args)).filter((group: { campaignId: string | null }) => group.campaignId !== "b"),
    );

    const { body } = await read();

    expect(body.videos.find((video) => video.id === "b1")?.campaignName).toBe("Deal B");
  });

  it("counts every row the planner lists, omits only the hidden shell, and includes every deal", async () => {
    const { response, body } = await read();
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    // The cancelled post with a video and the rejected post both list in the planner.
    expect(body.counts).toEqual({ NOT_STARTED: 1, FILMING: 3, EDITING: 1, FEEDBACK: 1, ERROR: 0, POSTED: 1 });
    expect(body.total).toBe(7);
    expect(body.campaigns.map(({ campaignId, campaignName, total }) => ({ campaignId, campaignName, total }))).toEqual([
      { campaignId: "a", campaignName: "Deal A", total: 5 },
      { campaignId: "b", campaignName: "Deal B", total: 1 },
      { campaignId: null, campaignName: "No deal", total: 1 },
    ]);
    expect(body.campaigns[0].counts).toEqual({ ...emptyPipelineCounts(), FILMING: 3, FEEDBACK: 1, POSTED: 1 });
    expect(body.videos).toHaveLength(7);
    expect(body.videos.some((video) => video.id === "shell")).toBe(false);
    expect(body.truncatedPhases).toEqual([]);
    expect(mocks.controlled).not.toHaveBeenCalled();
    expect(mocks.personal).not.toHaveBeenCalled();
    expect(mocks.prisma.campaign.findMany).toHaveBeenCalledTimes(1);
    expect(mocks.prisma.campaign.findMany).toHaveBeenCalledWith({ where: { id: { in: ["a", "b"] } }, select: { id: true, name: true } });
    const args = mocks.prisma.scheduledPost.groupBy.mock.calls[0][0];
    expect(args.by).toEqual(["campaignId", "creativePhase"]);
    expect(args.where.status).toBeUndefined();
  });

  it("hides rows with the planner's own shared predicate (parity with GET /api/posts)", async () => {
    await read();
    expect(mocks.prisma.scheduledPost.groupBy.mock.calls[0][0].where.NOT).toBe(PLANNER_HIDDEN_SHELL_WHERE);
    for (const [args] of mocks.prisma.scheduledPost.findMany.mock.calls) {
      expect(args.where.AND[0].NOT).toBe(PLANNER_HIDDEN_SHELL_WHERE);
    }
    const planner = readFileSync(join(process.cwd(), "app/api/posts/route.ts"), "utf8");
    const listWhere = planner.slice(planner.indexOf("const listWhere"), planner.indexOf("};", planner.indexOf("const listWhere")));
    expect(listWhere).toContain("NOT: PLANNER_HIDDEN_SHELL_WHERE");
    expect(listWhere).not.toMatch(/notIn/);
  });

  it("counts and lists a REJECTED post in FEEDBACK under FEEDBACK", async () => {
    posts = [{ ...post("rejected", "a", "FEEDBACK"), status: "REJECTED" }];
    const { body } = await read();
    expect(body.counts).toEqual({ ...emptyPipelineCounts(), FEEDBACK: 1 });
    expect(body.videos).toEqual([expect.objectContaining({ id: "rejected", phase: "FEEDBACK", status: "REJECTED" })]);
  });

  it("narrows counts and videos by a trimmed campaign id, preserving all campaign rows", async () => {
    const { body } = await read("?campaignId=%20a%20");
    expect(body.counts).toEqual({ ...emptyPipelineCounts(), FILMING: 3, FEEDBACK: 1, POSTED: 1 });
    expect(body.total).toBe(5);
    expect(body.videos.map((video) => video.id).sort()).toEqual(["a1", "a2", "a3", "cancelled", "rejected"]);
    expect(body.campaigns).toHaveLength(3);
  });

  it("narrows to campaignless videos with ?campaignId=none, never the hidden shell", async () => {
    const { body } = await read("?campaignId=none");
    expect(body.counts).toEqual({ ...emptyPipelineCounts(), NOT_STARTED: 1 });
    expect(body.total).toBe(1);
    expect(body.videos.map((video) => video.id)).toEqual(["personal"]);
    expect(body.campaigns).toHaveLength(3);
  });

  it("returns empty counts and videos for an unowned campaign without disclosing existence", async () => {
    const { response, body } = await read("?campaignId=unowned");
    expect(response.status).toBe(200);
    expect(body.counts).toEqual(emptyPipelineCounts());
    expect(body.total).toBe(0);
    expect(body.videos).toEqual([]);
    expect(body.campaigns).toHaveLength(3);
  });

  it("treats a blank campaign param as all deals", async () => {
    expect((await read("?campaignId=%20")).body.total).toBe(7);
  });

  it("excludes other-org campaigns from all response lanes under brand View-as", async () => {
    mocks.acting.mockResolvedValue({ ...self, impersonating: true, scopeOrgId: "org" });
    const { body } = await read();
    expect(body.total).toBe(5);
    expect(body.counts).toEqual({ ...emptyPipelineCounts(), FILMING: 3, FEEDBACK: 1, POSTED: 1 });
    expect(body.campaigns.map((row) => row.campaignId)).toEqual(["a"]);
    expect(body.videos).toHaveLength(5);
    expect(body.videos.every((video) => video.campaignId === "a")).toBe(true);
    expect(JSON.stringify(body)).not.toContain("Deal B");
    expect(mocks.controlled).toHaveBeenCalledWith("org", campaigns);
    expect(mocks.personal).toHaveBeenCalledWith("org");
    expect(mocks.prisma.campaign.findMany.mock.calls[0][0]).toEqual({ where: { userId: "creator" }, select: { id: true, userId: true, brandId: true, masterCampaignId: true } });
    expect(mocks.prisma.campaign.findMany.mock.calls[1][0].where.id.in).toEqual(["a"]);
  });

  it("cannot widen a View-as campaign set through the picker", async () => {
    mocks.acting.mockResolvedValue({ ...self, impersonating: true, scopeOrgId: "org" });
    const { body } = await read("?campaignId=b");
    expect(body.counts).toEqual(emptyPipelineCounts());
    expect(body.total).toBe(0);
    expect(body.videos).toEqual([]);
    expect(body.campaigns.map((row) => row.campaignId)).toEqual(["a"]);
  });

  it("returns zeros for ?campaignId=none under brand View-as, never the personal rows", async () => {
    mocks.acting.mockResolvedValue({ ...self, impersonating: true, scopeOrgId: "org" });
    const { body } = await read("?campaignId=none");
    expect(body.counts).toEqual(emptyPipelineCounts());
    expect(body.total).toBe(0);
    expect(body.videos).toEqual([]);
    expect(body.truncatedPhases).toEqual([]);
    expect(body.campaigns.map((row) => row.campaignId)).toEqual(["a"]);
    expect(JSON.stringify(body)).not.toContain("personal");
  });

  it("admits campaignless posts for community View-as while excluding other-org posts", async () => {
    mocks.acting.mockResolvedValue({ ...self, impersonating: true, scopeOrgId: "org" });
    mocks.personal.mockResolvedValue(true);
    const { body } = await read();
    expect(body.total).toBe(6);
    expect(body.counts.NOT_STARTED).toBe(1);
    expect(body.campaigns.map((row) => row.campaignId)).toEqual(["a", null]);
    expect(body.videos.some((video) => video.campaignId === "b")).toBe(false);
    expect((await read("?campaignId=none")).body.videos.map((video) => video.id)).toEqual(["personal"]);
  });

  it("fails closed when View-as owns no campaigns and cannot admit personal rows", async () => {
    mocks.acting.mockResolvedValue({ ...self, impersonating: true, scopeOrgId: "org" });
    mocks.controlled.mockResolvedValue([]);
    const { body } = await read("?campaignId=a");
    expect(body).toEqual({ counts: emptyPipelineCounts(), total: 0, campaigns: [], videos: [], truncatedPhases: [] });
  });

  it("serializes titles, safe thumbnails, campaign names, phases and ISO dates", async () => {
    posts = [
      { ...post("caption", "a", "FEEDBACK"), description: `\r\n  ${"x".repeat(90)}  \nignored` },
      { ...post("filename", null, "ERROR"), description: " \n\t\r\n", video: { filename: "fallback.mp4", thumbnailPath: "broken" } },
      { ...post("untitled", null, "NOT_STARTED"), description: "", video: null },
    ];
    const { body } = await read();
    expect(body.videos.find((video) => video.id === "caption")).toEqual({
      id: "caption", title: "x".repeat(80), campaignId: "a", campaignName: "Deal A",
      phase: "FEEDBACK", status: "SCHEDULED", scheduledAt: "2026-11-14T12:00:00.000Z", thumbnailUrl: "https://cdn.test/caption.jpg",
    });
    expect(body.videos.find((video) => video.id === "filename")).toMatchObject({ title: "fallback.mp4", campaignName: "No deal", thumbnailUrl: null });
    expect(body.videos.find((video) => video.id === "untitled")).toMatchObject({ title: "Untitled video", thumbnailUrl: null });
  });

  it("lists up to 50 newest per phase, so a full phase cannot push another out", async () => {
    posts = [
      ...Array.from({ length: PIPELINE_VIDEOS_PER_PHASE + 1 }, (_, i) => ({
        ...post(`e${String(i).padStart(3, "0")}`, "a", "ERROR"),
        scheduledAt: new Date(i < 2 ? "2026-11-15T00:00:00Z" : "2026-11-14T00:00:00Z"),
      })),
      // Older than every ERROR row: a single global cut would drop these first.
      ...["p1", "p2", "p3"].map((id) => ({ ...post(id, "a", "POSTED"), scheduledAt: new Date("2026-10-01T00:00:00Z") })),
    ];
    const { body } = await read();
    expect(body.counts).toEqual({ ...emptyPipelineCounts(), ERROR: 51, POSTED: 3 });
    expect(body.videos.filter((video) => video.phase === "ERROR")).toHaveLength(50);
    expect(body.videos.filter((video) => video.phase === "POSTED").map((video) => video.id)).toEqual(["p3", "p2", "p1"]);
    expect(body.truncatedPhases).toEqual(["ERROR"]);
    expect(body.videos.slice(0, 2).map((video) => video.id)).toEqual(["e001", "e000"]);
    expect(mocks.prisma.scheduledPost.findMany).toHaveBeenCalledTimes(PIPELINE_PHASES.length);
    for (const [index, [args]] of mocks.prisma.scheduledPost.findMany.mock.calls.entries()) {
      expect(args).toMatchObject({ take: 51, orderBy: [{ scheduledAt: "desc" }, { id: "desc" }] });
      expect(args.where.AND[1]).toEqual({ creativePhase: PIPELINE_PHASES[index] });
    }
    posts.shift();
    expect((await read()).body.truncatedPhases).toEqual([]);
  });

  it("propagates auth errors without reading any data", async () => {
    const error = new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401 });
    mocks.acting.mockResolvedValue({ ...self, actingUserId: null, error });
    const response = await GET(new NextRequest("http://localhost/api/dashboard/pipeline"));
    expect(response).toBe(error);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(mocks.prisma.scheduledPost.groupBy).not.toHaveBeenCalled();
    expect(mocks.prisma.scheduledPost.findMany).not.toHaveBeenCalled();
    expect(mocks.prisma.campaign.findMany).not.toHaveBeenCalled();
  });
});
