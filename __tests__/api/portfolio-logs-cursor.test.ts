/**
 * Tuple-cursor tests for the log routes.
 *
 * The first review pass tested only the basic `?since` filter. This pass
 * pins down the multi-row-same-millisecond skip bug that the second review
 * found: when chatty Claude output emits many rows in one ms, a naive
 * `timestamp > since` cursor drops the boundary rows. The fix is a tuple
 * cursor `(timestamp, id)` so same-ms rows can be paged through without loss.
 *
 * Covers:
 *   - Default `orderBy` is now `(timestamp asc, id asc)`.
 *   - `?since` alone keeps the legacy `gt` behavior.
 *   - `?since` + `?sinceId` emits the OR-tuple where clause.
 *   - Admin route honors the same tuple cursor.
 *   - Auth negative paths (expired magic link, cross-portfolio jobId).
 */
import {
  describe,
  it,
  expect,
  vi,
  beforeEach,
  afterEach,
} from "vitest";
import { NextRequest } from "next/server";

const verifyMagicLinkMock = vi.fn();
const requireAdminMock = vi.fn();
const findFirstJobMock = vi.fn();
const findUniqueJobMock = vi.fn();
const findManyLogsMock = vi.fn();

vi.mock("@/lib/portfolio/magic-link", () => ({
  verifyMagicLink: (t: string) => verifyMagicLinkMock(t),
}));
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: () => requireAdminMock(),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    portfolioJob: {
      findFirst: (args: unknown) => findFirstJobMock(args),
      findUnique: (args: unknown) => findUniqueJobMock(args),
    },
    portfolioJobLog: {
      findMany: (args: unknown) => findManyLogsMock(args),
    },
  },
}));
vi.mock("@/lib/rate-limit", () => ({
  getClientIp: () => "127.0.0.1",
  checkRateLimit: async () => ({ allowed: true }),
}));

function makeReq(url: string): NextRequest {
  return new NextRequest(url);
}

beforeEach(() => {
  verifyMagicLinkMock.mockReset();
  requireAdminMock.mockReset();
  findFirstJobMock.mockReset();
  findUniqueJobMock.mockReset();
  findManyLogsMock.mockReset();
});

afterEach(() => {
  vi.resetModules();
});

describe("creator logs — tuple cursor", () => {
  it("orders by (timestamp asc, id asc)", async () => {
    verifyMagicLinkMock.mockResolvedValue({ portfolioId: "p1", purpose: "STATUS" });
    findFirstJobMock.mockResolvedValue({
      id: "job-1",
      status: "RUNNING",
      startedAt: null,
      finishedAt: null,
      durationMs: null,
      errorPhase: null,
      errorMessage: null,
    });
    findManyLogsMock.mockResolvedValue([]);
    const { GET } = await import("@/app/api/portfolio/[id]/logs/route");
    await GET(makeReq("http://t/api/portfolio/p1/logs?token=abc"), {
      params: Promise.resolve({ id: "p1" }),
    });
    const args = findManyLogsMock.mock.calls[0][0] as {
      orderBy: Array<Record<string, string>>;
    };
    expect(args.orderBy).toEqual([
      { timestamp: "asc" },
      { id: "asc" },
    ]);
  });

  it("emits OR-tuple cursor when both `since` and `sinceId` are passed", async () => {
    verifyMagicLinkMock.mockResolvedValue({ portfolioId: "p1", purpose: "STATUS" });
    findFirstJobMock.mockResolvedValue({
      id: "job-1",
      status: "RUNNING",
      startedAt: null,
      finishedAt: null,
      durationMs: null,
      errorPhase: null,
      errorMessage: null,
    });
    findManyLogsMock.mockResolvedValue([]);
    const { GET } = await import("@/app/api/portfolio/[id]/logs/route");
    const since = "2026-05-22T01:00:00.500Z";
    await GET(
      makeReq(
        `http://t/api/portfolio/p1/logs?token=abc&since=${encodeURIComponent(since)}&sinceId=log_xyz`,
      ),
      { params: Promise.resolve({ id: "p1" }) },
    );
    const args = findManyLogsMock.mock.calls[0][0] as {
      where: {
        OR?: Array<Record<string, unknown>>;
      };
    };
    expect(args.where.OR).toBeTruthy();
    expect(args.where.OR?.length).toBe(2);
    // First branch: timestamp > since
    const branch1 = args.where.OR?.[0] as {
      timestamp?: { gt: Date };
    };
    expect(branch1.timestamp?.gt.toISOString()).toBe(new Date(since).toISOString());
    // Second branch: AND [timestamp = since, id > sinceId]
    const branch2 = args.where.OR?.[1] as {
      AND?: Array<Record<string, unknown>>;
    };
    expect(branch2.AND?.length).toBe(2);
    const idBranch = branch2.AND?.[1] as { id?: { gt: string } };
    expect(idBranch.id?.gt).toBe("log_xyz");
  });

  it("falls back to `gt` when only `since` (legacy clients) is passed", async () => {
    verifyMagicLinkMock.mockResolvedValue({ portfolioId: "p1", purpose: "STATUS" });
    findFirstJobMock.mockResolvedValue({
      id: "job-1",
      status: "RUNNING",
      startedAt: null,
      finishedAt: null,
      durationMs: null,
      errorPhase: null,
      errorMessage: null,
    });
    findManyLogsMock.mockResolvedValue([]);
    const { GET } = await import("@/app/api/portfolio/[id]/logs/route");
    const since = "2026-05-22T01:00:00.500Z";
    await GET(
      makeReq(`http://t/api/portfolio/p1/logs?token=abc&since=${encodeURIComponent(since)}`),
      { params: Promise.resolve({ id: "p1" }) },
    );
    const args = findManyLogsMock.mock.calls[0][0] as {
      where: { timestamp?: { gt: Date }; OR?: unknown };
    };
    expect(args.where.timestamp?.gt).toBeInstanceOf(Date);
    expect(args.where.OR).toBeUndefined();
  });

  it("returns 401 when verifyMagicLink returns null (expired token)", async () => {
    verifyMagicLinkMock.mockResolvedValue(null);
    const { GET } = await import("@/app/api/portfolio/[id]/logs/route");
    const res = await GET(
      makeReq("http://t/api/portfolio/p1/logs?token=expired"),
      { params: Promise.resolve({ id: "p1" }) },
    );
    expect(res.status).toBe(401);
  });
});

describe("admin logs — tuple cursor", () => {
  it("emits OR-tuple cursor with `since` + `sinceId`", async () => {
    requireAdminMock.mockResolvedValue({ userId: "admin", error: null });
    findFirstJobMock.mockResolvedValue({
      id: "job-1",
      portfolioId: "p1",
      status: "RUNNING",
      startedAt: null,
      finishedAt: null,
      durationMs: null,
      errorPhase: null,
      errorMessage: null,
      errorContext: null,
    });
    findManyLogsMock.mockResolvedValue([]);
    const { GET } = await import(
      "@/app/api/admin/portfolio-builder/portfolios/[id]/logs/route"
    );
    const since = "2026-05-22T01:00:00.500Z";
    await GET(
      makeReq(
        `http://t/api/admin/portfolio-builder/portfolios/p1/logs?since=${encodeURIComponent(since)}&sinceId=log_z`,
      ),
      { params: Promise.resolve({ id: "p1" }) },
    );
    const args = findManyLogsMock.mock.calls[0][0] as {
      where: { OR?: unknown[]; AND?: unknown };
      orderBy: Array<Record<string, string>>;
    };
    expect(args.where.OR).toBeTruthy();
    expect(args.orderBy).toEqual([
      { timestamp: "asc" },
      { id: "asc" },
    ]);
  });

  it("rejects ?jobId for a different portfolio (cross-portfolio guard)", async () => {
    requireAdminMock.mockResolvedValue({ userId: "admin", error: null });
    findUniqueJobMock.mockResolvedValue({
      id: "job-x",
      portfolioId: "DIFFERENT",
      status: "FAILED",
      startedAt: null,
      finishedAt: null,
      durationMs: 100,
      errorPhase: "BUILD",
      errorMessage: "x",
      errorContext: {},
    });
    const { GET } = await import(
      "@/app/api/admin/portfolio-builder/portfolios/[id]/logs/route"
    );
    const res = await GET(
      makeReq(
        "http://t/api/admin/portfolio-builder/portfolios/p1/logs?jobId=job-x",
      ),
      { params: Promise.resolve({ id: "p1" }) },
    );
    expect(res.status).toBe(404);
  });

  it("rejects non-admin sessions with the response from requireAdmin", async () => {
    requireAdminMock.mockResolvedValue({
      userId: null,
      error: new Response("Forbidden", { status: 403 }),
    });
    const { GET } = await import(
      "@/app/api/admin/portfolio-builder/portfolios/[id]/logs/route"
    );
    const res = await GET(
      makeReq("http://t/api/admin/portfolio-builder/portfolios/p1/logs"),
      { params: Promise.resolve({ id: "p1" }) },
    );
    expect(res.status).toBe(403);
  });
});
