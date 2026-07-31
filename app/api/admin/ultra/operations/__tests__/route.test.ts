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
const vaWarmupTaskCount = vi.hoisted(() => vi.fn());
const campaignFindMany = vi.hoisted(() => vi.fn());
const vaProfileFindMany = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findMany: (...a: unknown[]) => userFindMany(...a) },
    vaAssignment: { findMany: (...a: unknown[]) => vaAssignmentFindMany(...a) },
    scheduledPost: { findMany: (...a: unknown[]) => scheduledPostFindMany(...a) },
    vaWarmupTask: {
      findMany: (...a: unknown[]) => vaWarmupTaskFindMany(...a),
      count: (...a: unknown[]) => vaWarmupTaskCount(...a),
    },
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
  vaWarmupTaskCount.mockResolvedValue(0);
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
    expect(vaWarmupTaskCount).not.toHaveBeenCalled();
    expect(campaignFindMany).not.toHaveBeenCalled();
    expect(vaProfileFindMany).not.toHaveBeenCalled();
  });
});

describe("query scoping + response shape", () => {
  const CREATOR = { id: "creator-1", name: "Alice", email: "alice@x.com" };

  // Spec Q17: the roster is MEMBERSHIP (a VaAssignment row), not a plan. The
  // dashboard shows the staff-fulfilment roster, so keying it on the plan
  // column would both miss managed creators on PRO/MAX and list unmanaged ones.
  it("queries a VA-MANAGED/CREATOR roster only", async () => {
    await GET();
    expect(userFindMany).toHaveBeenCalledWith({
      where: { managedByVa: { isNot: null }, role: "CREATOR" },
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
    // findMany serves a 3-day superset; buildOpsRows clamps to the creator's
    // VA-local day. The VA's timezone is UTC (mock below), so a task at the
    // request instant is always within today's UTC window — use `now` so the
    // echo assertion is independent of the wall clock the test runs at.
    const taskNow = new Date();
    vaWarmupTaskFindMany.mockResolvedValue([
      {
        kind: "PRE",
        status: "DONE",
        windowStart: taskNow,
        scheduledPost: { userId: "creator-1" },
      },
    ]);
    vaWarmupTaskCount.mockResolvedValue(2);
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
    vaProfileFindMany.mockResolvedValue([
      { vaUserId: "va-1", timezone: "UTC" },
    ]);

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
            windowStart: taskNow.toISOString(),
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

    // Fetch window: a 3-UTC-day SUPERSET ([todayStart − 24h, todayStart + 48h))
    // so no VA-local "today" is missed; buildOpsRows does the per-creator clamp.
    // Still roster-scoped, and the ONLY vaWarmupTask row fetch (misses are
    // DB-counted).
    expect(vaWarmupTaskFindMany).toHaveBeenCalledTimes(1);
    const todayCall = vaWarmupTaskFindMany.mock.calls[0][0] as {
      where: {
        status?: string;
        scheduledPost: { userId: { in: string[] } };
        windowStart: { gte: Date; lt: Date };
      };
    };
    expect(todayCall.where.status).toBeUndefined();
    expect(todayCall.where.scheduledPost.userId.in).toEqual(["creator-1"]);
    const { gte, lt } = todayCall.where.windowStart;
    // Bounds land on UTC midnight and span exactly three UTC days.
    expect(gte.toISOString()).toMatch(/T00:00:00\.000Z$/);
    expect(lt.toISOString()).toMatch(/T00:00:00\.000Z$/);
    expect(lt.getTime() - gte.getTime()).toBe(3 * 24 * 60 * 60 * 1000);

    // Missed total: a DB COUNT per roster creator — status MISSED, scoped to
    // exactly that creator, no select (no rows fetched).
    expect(vaWarmupTaskCount).toHaveBeenCalledTimes(1);
    expect(vaWarmupTaskCount).toHaveBeenCalledWith({
      where: {
        status: "MISSED",
        scheduledPost: { userId: "creator-1" },
      },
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

    // VaProfile presence + shift timezone fetched for the assigned VA ids.
    expect(vaProfileFindMany).toHaveBeenCalledWith({
      where: { vaUserId: { in: ["va-1"] } },
      select: { vaUserId: true, timezone: true },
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
    vaProfileFindMany.mockResolvedValue([
      { vaUserId: "va-1", timezone: "UTC" },
    ]);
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
    vaProfileFindMany.mockResolvedValue([
      { vaUserId: "va-1", timezone: "UTC" },
    ]);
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
    vaWarmupTaskCount.mockImplementation((args: unknown) => {
      const where = (args as { where: { scheduledPost: { userId: string } } })
        .where;
      return Promise.resolve(
        where.scheduledPost.userId === "creator-2" ? 3 : 0,
      );
    });
    const res = await GET();
    const body = await res.json();
    // One count per roster creator, each pinned to a single creator id.
    expect(vaWarmupTaskCount).toHaveBeenCalledTimes(2);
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
