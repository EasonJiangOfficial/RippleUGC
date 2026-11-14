import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import {
  emptyPipelineCounts,
  PIPELINE_VIDEO_CAP,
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
  mocks.prisma.scheduledPost.findMany.mockImplementation(async ({ where, take }) =>
    posts.filter((row) => matches(row, where))
      .sort((a, b) => b.scheduledAt.getTime() - a.scheduledAt.getTime() || b.id.localeCompare(a.id))
      .slice(0, take),
  );
});

describe("GET /api/dashboard/pipeline", () => {
  it("counts creative phases, omits terminal posts and shells, and includes every deal", async () => {
    const { response, body } = await read();
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(body.counts).toEqual({ NOT_STARTED: 1, FILMING: 2, EDITING: 1, FEEDBACK: 0, ERROR: 0, POSTED: 1 });
    expect(body.total).toBe(5);
    expect(body.campaigns.map(({ campaignId, campaignName, total }) => ({ campaignId, campaignName, total }))).toEqual([
      { campaignId: "a", campaignName: "Deal A", total: 3 },
      { campaignId: "b", campaignName: "Deal B", total: 1 },
      { campaignId: null, campaignName: "No deal", total: 1 },
    ]);
    expect(body.campaigns[0].counts).toEqual({ ...emptyPipelineCounts(), FILMING: 2, POSTED: 1 });
    expect(body.videos).toHaveLength(5);
    expect(body.videosTruncated).toBe(false);
    expect(mocks.controlled).not.toHaveBeenCalled();
    expect(mocks.personal).not.toHaveBeenCalled();
    expect(mocks.prisma.campaign.findMany).toHaveBeenCalledTimes(1);
    expect(mocks.prisma.campaign.findMany).toHaveBeenCalledWith({ where: { id: { in: ["a", "b"] } }, select: { id: true, name: true } });
    const args = mocks.prisma.scheduledPost.groupBy.mock.calls[0][0];
    expect(args.by).toEqual(["campaignId", "creativePhase"]);
    expect(args.where.NOT).toEqual({ status: "CANCELLED", videoId: null, targets: { none: {} }, description: "", creativePhase: "NOT_STARTED", plannedEditRequests: { none: {} }, hashtags: null });
    expect(args.where.status).toEqual({ notIn: ["CANCELLED", "REJECTED"] });
  });

  it("narrows counts and videos by a trimmed campaign id, preserving all campaign rows", async () => {
    const { body } = await read("?campaignId=%20a%20");
    expect(body.counts).toEqual({ ...emptyPipelineCounts(), FILMING: 2, POSTED: 1 });
    expect(body.total).toBe(3);
    expect(body.videos.map((video) => video.id).sort()).toEqual(["a1", "a2", "a3"]);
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
    expect((await read("?campaignId=%20")).body.total).toBe(5);
  });

  it("excludes other-org campaigns from all response lanes under brand View-as", async () => {
    mocks.acting.mockResolvedValue({ ...self, impersonating: true, scopeOrgId: "org" });
    const { body } = await read();
    expect(body.total).toBe(3);
    expect(body.counts).toEqual({ ...emptyPipelineCounts(), FILMING: 2, POSTED: 1 });
    expect(body.campaigns.map((row) => row.campaignId)).toEqual(["a"]);
    expect(body.videos).toHaveLength(3);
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

  it("admits campaignless posts for community View-as while excluding other-org posts", async () => {
    mocks.acting.mockResolvedValue({ ...self, impersonating: true, scopeOrgId: "org" });
    mocks.personal.mockResolvedValue(true);
    const { body } = await read();
    expect(body.total).toBe(4);
    expect(body.counts.NOT_STARTED).toBe(1);
    expect(body.campaigns.map((row) => row.campaignId)).toEqual(["a", null]);
    expect(body.videos.some((video) => video.campaignId === "b")).toBe(false);
  });

  it("fails closed when View-as owns no campaigns and cannot admit personal rows", async () => {
    mocks.acting.mockResolvedValue({ ...self, impersonating: true, scopeOrgId: "org" });
    mocks.controlled.mockResolvedValue([]);
    const { body } = await read("?campaignId=a");
    expect(body).toEqual({ counts: emptyPipelineCounts(), total: 0, campaigns: [], videos: [], videosTruncated: false });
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

  it("caps videos with a lookahead, keeps full counts, and queries newest first with an id tiebreak", async () => {
    posts = Array.from({ length: PIPELINE_VIDEO_CAP + 1 }, (_, i) => ({
      ...post(`v${String(i).padStart(3, "0")}`, "a", "FILMING"),
      scheduledAt: new Date(i < 2 ? "2026-11-15T00:00:00Z" : "2026-11-14T00:00:00Z"),
    }));
    const { body } = await read();
    expect(body.total).toBe(301);
    expect(body.counts.FILMING).toBe(301);
    expect(body.videos).toHaveLength(300);
    expect(body.videosTruncated).toBe(true);
    expect(body.videos.slice(0, 2).map((video) => video.id)).toEqual(["v001", "v000"]);
    expect(mocks.prisma.scheduledPost.findMany).toHaveBeenCalledWith(expect.objectContaining({
      take: 301, orderBy: [{ scheduledAt: "desc" }, { id: "desc" }],
    }));
    posts.pop();
    expect((await read()).body.videosTruncated).toBe(false);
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
