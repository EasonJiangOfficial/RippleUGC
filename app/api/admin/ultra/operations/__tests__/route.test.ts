/**
 * Inc 9 — adversarial route tests for GET /api/admin/ultra/operations.
 *
 * Auth boundary (401/403 before ANY query), exact response shape, correct
 * query scoping (today window, MISSED filter, archivedAt null, roster ids),
 * and warning derivation through the real lib/ultra/ops-panel module.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";

const requireAdminMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...a: unknown[]) => requireAdminMock(...a),
}));

const userFindMany = vi.hoisted(() => vi.fn());
const vaAssignmentFindMany = vi.hoisted(() => vi.fn());
const scheduledPostFindMany = vi.hoisted(() => vi.fn());
const vaWarmupTaskFindMany = vi.hoisted(() => vi.fn());
const campaignFindMany = vi.hoisted(() => vi.fn());
const vaProfileFindMany = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findMany: (...a: unknown[]) => userFindMany(...a) },
    vaAssignment: { findMany: (...a: unknown[]) => vaAssignmentFindMany(...a) },
    scheduledPost: { findMany: (...a: unknown[]) => scheduledPostFindMany(...a) },
    vaWarmupTask: { findMany: (...a: unknown[]) => vaWarmupTaskFindMany(...a) },
    campaign: { findMany: (...a: unknown[]) => campaignFindMany(...a) },
    vaProfile: { findMany: (...a: unknown[]) => vaProfileFindMany(...a) },
  },
}));

import { GET } from "@/app/api/admin/ultra/operations/route";

function adminOk() {
  requireAdminMock.mockResolvedValue({ userId: "admin-1", error: null });
}

/** Empty-but-valid defaults so shape tests only override what they assert. */
function emptyData() {
  userFindMany.mockResolvedValue([]);
  vaAssignmentFindMany.mockResolvedValue([]);
  scheduledPostFindMany.mockResolvedValue([]);
  vaWarmupTaskFindMany.mockResolvedValue([]);
  campaignFindMany.mockResolvedValue([]);
  vaProfileFindMany.mockResolvedValue([]);
}

beforeEach(() => {
  vi.clearAllMocks();
  adminOk();
  emptyData();
});

describe("auth boundary", () => {
  it("returns 401 for an unauthenticated caller and runs NO queries", async () => {
    requireAdminMock.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });
    const res = await GET();
    expect(res.status).toBe(401);
    expect(userFindMany).not.toHaveBeenCalled();
    expect(vaAssignmentFindMany).not.toHaveBeenCalled();
    expect(vaWarmupTaskFindMany).not.toHaveBeenCalled();
  });

  it("returns 403 for a logged-in non-admin and runs NO queries", async () => {
    requireAdminMock.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
    });
    const res = await GET();
    expect(res.status).toBe(403);
    expect(userFindMany).not.toHaveBeenCalled();
    expect(campaignFindMany).not.toHaveBeenCalled();
  });
});

describe("empty roster", () => {
  it("returns creators: [] without running the roster-scoped queries", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.creators).toEqual([]);
    expect(typeof body.generatedAt).toBe("string");
    expect(vaAssignmentFindMany).not.toHaveBeenCalled();
    expect(scheduledPostFindMany).not.toHaveBeenCalled();
    expect(vaWarmupTaskFindMany).not.toHaveBeenCalled();
    expect(campaignFindMany).not.toHaveBeenCalled();
    expect(vaProfileFindMany).not.toHaveBeenCalled();
  });
});

describe("query scoping + response shape", () => {
  const CREATOR = { id: "creator-1", name: "Alice", email: "alice@x.com" };

  it("queries an ULTRA/CREATOR roster only", async () => {
    await GET();
    expect(userFindMany).toHaveBeenCalledWith({
      where: { plan: "ULTRA", role: "CREATOR" },
      select: { id: true, name: true, email: true },
      orderBy: { email: "asc" },
    });
  });

  it("scopes every roster query to the creator ids and returns the exact row shape", async () => {
    userFindMany.mockResolvedValue([CREATOR]);
    vaAssignmentFindMany.mockResolvedValue([
      {
        creatorUserId: "creator-1",
        vaUserId: "va-1",
        va: { name: "Vera", email: "vera@va.com" },
      },
    ]);
    scheduledPostFindMany.mockResolvedValue([
      {
        userId: "creator-1",
        scheduledAt: new Date("2026-07-08T15:00:00.000Z"),
        campaignId: "camp-1",
      },
    ]);
    // First vaWarmupTask call = today's window, second = all-time MISSED.
    vaWarmupTaskFindMany.mockImplementation((args: unknown) => {
      const where = (args as { where: { status?: string } }).where;
      if (where.status === "MISSED") {
        return Promise.resolve([
          { scheduledPost: { userId: "creator-1" } },
          { scheduledPost: { userId: "creator-1" } },
        ]);
      }
      return Promise.resolve([
        {
          kind: "PRE",
          status: "DONE",
          windowStart: new Date("2026-07-08T14:50:00.000Z"),
          scheduledPost: { userId: "creator-1" },
        },
      ]);
    });
    campaignFindMany.mockResolvedValue([
      {
        id: "camp-1",
        name: "Brand Push",
        userId: "creator-1",
        brandId: "brand-1",
        dailyVideos: 2,
        postIntervalMin: 120,
        driveWatchFolder: {
          folderId: "f-main",
          rawFolderId: "f-raw",
          readyFolderId: "f-ready",
        },
      },
    ]);
    vaProfileFindMany.mockResolvedValue([{ vaUserId: "va-1" }]);

    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.creators).toEqual([
      {
        creatorId: "creator-1",
        creatorName: "Alice",
        creatorEmail: "alice@x.com",
        nextPostAt: "2026-07-08T15:00:00.000Z",
        va: { name: "Vera", email: "vera@va.com" },
        todayTasks: [
          {
            kind: "PRE",
            status: "DONE",
            windowStart: "2026-07-08T14:50:00.000Z",
          },
        ],
        missedCount: 2,
        warnings: [],
      },
    ]);

    // Upcoming posts: SCHEDULED, video attached, future-only, ASC.
    expect(scheduledPostFindMany).toHaveBeenCalledWith({
      where: {
        userId: { in: ["creator-1"] },
        status: "SCHEDULED",
        videoId: { not: null },
        scheduledAt: { gte: expect.any(Date) },
      },
      orderBy: { scheduledAt: "asc" },
      select: { userId: true, scheduledAt: true, campaignId: true },
    });

    // Today window: [utc start, utc start + 24h), roster-scoped.
    const todayCall = vaWarmupTaskFindMany.mock.calls.find(
      (c) => !(c[0] as { where: { status?: string } }).where.status,
    )![0] as {
      where: {
        scheduledPost: { userId: { in: string[] } };
        windowStart: { gte: Date; lt: Date };
      };
    };
    expect(todayCall.where.scheduledPost.userId.in).toEqual(["creator-1"]);
    const { gte, lt } = todayCall.where.windowStart;
    expect(gte.toISOString()).toMatch(/T00:00:00\.000Z$/);
    expect(lt.getTime() - gte.getTime()).toBe(24 * 60 * 60 * 1000);

    // Missed query: status MISSED + roster-scoped (all-time, no window).
    const missedCall = vaWarmupTaskFindMany.mock.calls.find(
      (c) => (c[0] as { where: { status?: string } }).where.status === "MISSED",
    )![0];
    expect(missedCall).toEqual({
      where: {
        status: "MISSED",
        scheduledPost: { userId: { in: ["creator-1"] } },
      },
      select: { scheduledPost: { select: { userId: true } } },
    });

    // Campaigns: active only (archivedAt null), with the folder columns.
    expect(campaignFindMany).toHaveBeenCalledWith({
      where: { userId: { in: ["creator-1"] }, archivedAt: null },
      select: {
        id: true,
        name: true,
        userId: true,
        brandId: true,
        dailyVideos: true,
        postIntervalMin: true,
        driveWatchFolder: {
          select: { folderId: true, rawFolderId: true, readyFolderId: true },
        },
      },
    });

    // VaProfile presence checked for the assigned VA ids.
    expect(vaProfileFindMany).toHaveBeenCalledWith({
      where: { vaUserId: { in: ["va-1"] } },
      select: { vaUserId: true },
    });
  });

  it("skips the VaProfile query when nobody has a VA (and warns 'No VA assigned')", async () => {
    userFindMany.mockResolvedValue([CREATOR]);
    const res = await GET();
    const body = await res.json();
    expect(vaProfileFindMany).not.toHaveBeenCalled();
    expect(body.creators[0].warnings).toEqual(["No VA assigned"]);
    expect(body.creators[0].va).toBeNull();
    expect(body.creators[0].nextPostAt).toBeNull();
  });

  it("derives 'VA has no shift profile' when assigned but VaProfile row is absent", async () => {
    userFindMany.mockResolvedValue([CREATOR]);
    vaAssignmentFindMany.mockResolvedValue([
      {
        creatorUserId: "creator-1",
        vaUserId: "va-1",
        va: { name: "Vera", email: "vera@va.com" },
      },
    ]);
    vaProfileFindMany.mockResolvedValue([]); // no profile row
    const res = await GET();
    const body = await res.json();
    expect(body.creators[0].warnings).toEqual(["VA has no shift profile"]);
  });

  it("derives 'READY folder not configured' for a brand campaign whose folder has readyFolderId null", async () => {
    userFindMany.mockResolvedValue([CREATOR]);
    vaAssignmentFindMany.mockResolvedValue([
      {
        creatorUserId: "creator-1",
        vaUserId: "va-1",
        va: { name: "Vera", email: "vera@va.com" },
      },
    ]);
    vaProfileFindMany.mockResolvedValue([{ vaUserId: "va-1" }]);
    campaignFindMany.mockResolvedValue([
      {
        id: "camp-1",
        name: "Brand Push",
        userId: "creator-1",
        brandId: "brand-1",
        dailyVideos: 2,
        postIntervalMin: 120,
        driveWatchFolder: {
          folderId: "f-main",
          rawFolderId: null,
          readyFolderId: null,
        },
      },
    ]);
    const res = await GET();
    const body = await res.json();
    expect(body.creators[0].warnings).toEqual([
      "Brand Push: READY folder not configured",
    ]);
  });

  it("creator with no campaigns at all gets no campaign warnings", async () => {
    userFindMany.mockResolvedValue([CREATOR]);
    vaAssignmentFindMany.mockResolvedValue([
      {
        creatorUserId: "creator-1",
        vaUserId: "va-1",
        va: { name: "Vera", email: "vera@va.com" },
      },
    ]);
    vaProfileFindMany.mockResolvedValue([{ vaUserId: "va-1" }]);
    campaignFindMany.mockResolvedValue([]);
    const res = await GET();
    const body = await res.json();
    expect(body.creators[0].warnings).toEqual([]);
  });

  it("MISSED counting stays per-creator (a second creator's misses don't bleed over)", async () => {
    userFindMany.mockResolvedValue([
      CREATOR,
      { id: "creator-2", name: null, email: "bob@x.com" },
    ]);
    vaWarmupTaskFindMany.mockImplementation((args: unknown) => {
      const where = (args as { where: { status?: string } }).where;
      if (where.status === "MISSED") {
        return Promise.resolve([
          { scheduledPost: { userId: "creator-2" } },
          { scheduledPost: { userId: "creator-2" } },
          { scheduledPost: { userId: "creator-2" } },
        ]);
      }
      return Promise.resolve([]);
    });
    const res = await GET();
    const body = await res.json();
    const rowA = body.creators.find(
      (r: { creatorId: string }) => r.creatorId === "creator-1",
    );
    const rowB = body.creators.find(
      (r: { creatorId: string }) => r.creatorId === "creator-2",
    );
    expect(rowA.missedCount).toBe(0);
    expect(rowB.missedCount).toBe(3);
  });
});
