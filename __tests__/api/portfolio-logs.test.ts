/**
 * Tests for the two log API routes:
 *   - GET /api/portfolio/[id]/logs         (creator, magic-link)
 *   - GET /api/admin/portfolio-builder/portfolios/[id]/logs (admin)
 *
 * Both routes are pure read endpoints driven by Prisma + an auth check. We
 * mock the magic-link verifier, admin auth, and the relevant Prisma model
 * methods so the route handlers can be exercised directly without a DB.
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

// ─── Mocks ──────────────────────────────────────────────────────────────────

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

// ─── Helpers ────────────────────────────────────────────────────────────────

function makeReq(url: string): NextRequest {
  return new NextRequest(url);
}

function mkLogRow(opts: {
  id: string;
  level: string;
  message: string;
  timestamp: string;
}) {
  return {
    id: opts.id,
    level: opts.level,
    message: opts.message,
    timestamp: new Date(opts.timestamp),
  };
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

// ─── Creator route — /api/portfolio/[id]/logs ──────────────────────────────

describe("GET /api/portfolio/[id]/logs", () => {
  it("returns 401 with no token", async () => {
    const { GET } = await import("@/app/api/portfolio/[id]/logs/route");
    const req = makeReq("http://test/api/portfolio/p1/logs");
    const res = await GET(req, {
      params: Promise.resolve({ id: "p1" }),
    });
    expect(res.status).toBe(401);
  });

  it("returns 401 when the token verifies for a different portfolio", async () => {
    verifyMagicLinkMock.mockResolvedValue({
      portfolioId: "DIFFERENT_PORTFOLIO",
      purpose: "STATUS",
    });
    const { GET } = await import("@/app/api/portfolio/[id]/logs/route");
    const req = makeReq("http://test/api/portfolio/p1/logs?token=abc");
    const res = await GET(req, {
      params: Promise.resolve({ id: "p1" }),
    });
    expect(res.status).toBe(401);
  });

  it("returns logs + job for a matching token", async () => {
    verifyMagicLinkMock.mockResolvedValue({
      portfolioId: "p1",
      purpose: "STATUS",
    });
    findFirstJobMock.mockResolvedValue({
      id: "job-1",
      status: "RUNNING",
      startedAt: new Date("2026-05-22T01:00:00Z"),
      finishedAt: null,
      durationMs: null,
      errorPhase: null,
      errorMessage: null,
    });
    findManyLogsMock.mockResolvedValue([
      mkLogRow({
        id: "l1",
        level: "PHASE",
        message: "preparing workdir",
        timestamp: "2026-05-22T01:00:01Z",
      }),
      mkLogRow({
        id: "l2",
        level: "STDOUT",
        message: "claude starting",
        timestamp: "2026-05-22T01:00:02Z",
      }),
    ]);

    const { GET } = await import("@/app/api/portfolio/[id]/logs/route");
    const req = makeReq("http://test/api/portfolio/p1/logs?token=abc");
    const res = await GET(req, {
      params: Promise.resolve({ id: "p1" }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      job: { id: string; status: string };
      logs: { id: string; level: string; message: string }[];
    };
    expect(body.job.id).toBe("job-1");
    expect(body.logs.map((l) => l.id)).toEqual(["l1", "l2"]);
    // findFirst is called with a portfolioId filter — never returns another
    // portfolio's job. Verify the scoping argument shape.
    const call = findFirstJobMock.mock.calls[0][0] as {
      where: { portfolioId: string };
    };
    expect(call.where.portfolioId).toBe("p1");
  });

  it("returns empty logs when no job exists yet", async () => {
    verifyMagicLinkMock.mockResolvedValue({
      portfolioId: "p1",
      purpose: "STATUS",
    });
    findFirstJobMock.mockResolvedValue(null);
    const { GET } = await import("@/app/api/portfolio/[id]/logs/route");
    const req = makeReq("http://test/api/portfolio/p1/logs?token=abc");
    const res = await GET(req, {
      params: Promise.resolve({ id: "p1" }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { logs: unknown[]; job: unknown };
    expect(body.logs).toEqual([]);
    expect(body.job).toBeNull();
  });

  it("passes `?since` through as a timestamp filter to Prisma", async () => {
    verifyMagicLinkMock.mockResolvedValue({
      portfolioId: "p1",
      purpose: "STATUS",
    });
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
    const req = makeReq(
      `http://test/api/portfolio/p1/logs?token=abc&since=${encodeURIComponent(since)}`,
    );
    await GET(req, {
      params: Promise.resolve({ id: "p1" }),
    });
    const call = findManyLogsMock.mock.calls[0][0] as {
      where: { timestamp?: { gt: Date } };
    };
    expect(call.where.timestamp?.gt).toBeInstanceOf(Date);
    expect(call.where.timestamp?.gt.toISOString()).toBe(
      new Date(since).toISOString(),
    );
  });
});

// ─── Admin route — /api/admin/portfolio-builder/portfolios/[id]/logs ───────

describe("GET /api/admin/portfolio-builder/portfolios/[id]/logs", () => {
  it("returns 401/403 when not admin", async () => {
    requireAdminMock.mockResolvedValue({
      userId: null,
      error: new Response("Forbidden", { status: 403 }),
    });
    const { GET } = await import(
      "@/app/api/admin/portfolio-builder/portfolios/[id]/logs/route"
    );
    const req = makeReq(
      "http://test/api/admin/portfolio-builder/portfolios/p1/logs",
    );
    const res = await GET(req, {
      params: Promise.resolve({ id: "p1" }),
    });
    expect(res.status).toBe(403);
  });

  it("returns logs for the latest job by default (admin)", async () => {
    requireAdminMock.mockResolvedValue({ userId: "admin-1", error: null });
    findFirstJobMock.mockResolvedValue({
      id: "job-1",
      portfolioId: "p1",
      status: "FAILED",
      startedAt: null,
      finishedAt: null,
      durationMs: 4000,
      errorPhase: "OUT_MISSING",
      errorMessage: "Skill did not produce an ./out directory",
      errorContext: { workdirEntries: ["dist/"] },
    });
    findManyLogsMock.mockResolvedValue([
      mkLogRow({
        id: "l1",
        level: "ERROR",
        message: "Skill did not produce an ./out directory",
        timestamp: "2026-05-22T01:00:10Z",
      }),
    ]);

    const { GET } = await import(
      "@/app/api/admin/portfolio-builder/portfolios/[id]/logs/route"
    );
    const req = makeReq(
      "http://test/api/admin/portfolio-builder/portfolios/p1/logs",
    );
    const res = await GET(req, {
      params: Promise.resolve({ id: "p1" }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      job: { errorPhase: string; errorContext: { workdirEntries: string[] } };
      logs: { id: string }[];
    };
    expect(body.job.errorPhase).toBe("OUT_MISSING");
    expect(body.job.errorContext.workdirEntries).toEqual(["dist/"]);
    expect(body.logs.map((l) => l.id)).toEqual(["l1"]);
  });

  it("supports `?jobId` to pull a specific historical job", async () => {
    requireAdminMock.mockResolvedValue({ userId: "admin-1", error: null });
    findUniqueJobMock.mockResolvedValue({
      id: "job-old",
      portfolioId: "p1",
      status: "SUCCEEDED",
      startedAt: null,
      finishedAt: null,
      durationMs: 8000,
      errorPhase: null,
      errorMessage: null,
      errorContext: null,
    });
    findManyLogsMock.mockResolvedValue([]);

    const { GET } = await import(
      "@/app/api/admin/portfolio-builder/portfolios/[id]/logs/route"
    );
    const req = makeReq(
      "http://test/api/admin/portfolio-builder/portfolios/p1/logs?jobId=job-old",
    );
    const res = await GET(req, {
      params: Promise.resolve({ id: "p1" }),
    });
    expect(res.status).toBe(200);
    // findUnique was called with that exact jobId.
    expect(findUniqueJobMock.mock.calls[0][0]).toMatchObject({
      where: { id: "job-old" },
    });
  });

  it("404s when `?jobId` belongs to a different portfolio (ownership scoping)", async () => {
    requireAdminMock.mockResolvedValue({ userId: "admin-1", error: null });
    findUniqueJobMock.mockResolvedValue({
      id: "job-x",
      portfolioId: "OTHER_PORTFOLIO",
      status: "FAILED",
      startedAt: null,
      finishedAt: null,
      durationMs: 1000,
      errorPhase: "BUILD",
      errorMessage: "boom",
      errorContext: {},
    });
    const { GET } = await import(
      "@/app/api/admin/portfolio-builder/portfolios/[id]/logs/route"
    );
    const req = makeReq(
      "http://test/api/admin/portfolio-builder/portfolios/p1/logs?jobId=job-x",
    );
    const res = await GET(req, {
      params: Promise.resolve({ id: "p1" }),
    });
    expect(res.status).toBe(404);
  });
});
