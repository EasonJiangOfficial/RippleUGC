/**
 * Inc 9 (test-author, area=panel) — ADVERSARIAL tests for
 * GET /api/admin/ultra/operations.
 *
 * Focus: the admin gate is airtight (401/403 → ZERO prisma calls), the roster
 * is pinned to VA-managed membership + role=CREATOR, every downstream query is scoped to
 * exactly the roster ids (IDOR surface), leaked foreign rows from a sloppy
 * query can never surface in the response, and the VaProfile lookup is
 * deduped + skipped when nobody is assigned.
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

const ALL_QUERY_MOCKS = [
  userFindMany,
  vaAssignmentFindMany,
  scheduledPostFindMany,
  vaWarmupTaskFindMany,
  vaWarmupTaskCount,
  campaignFindMany,
  vaProfileFindMany,
];

beforeEach(() => {
  vi.clearAllMocks();
  requireAdminMock.mockResolvedValue({ userId: "admin-1", error: null });
  userFindMany.mockResolvedValue([]);
  vaAssignmentFindMany.mockResolvedValue([]);
  scheduledPostFindMany.mockResolvedValue([]);
  vaWarmupTaskFindMany.mockResolvedValue([]);
  vaWarmupTaskCount.mockResolvedValue(0);
  campaignFindMany.mockResolvedValue([]);
  vaProfileFindMany.mockResolvedValue([]);
});

describe("admin gate — hard boundary before any data access", () => {
  it("401 unauthenticated: the requireAdmin error is returned verbatim and ZERO queries run", async () => {
    requireAdminMock.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });
    const res = await GET();
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Unauthorized" });
    for (const mock of ALL_QUERY_MOCKS) expect(mock).not.toHaveBeenCalled();
  });

  it("403 non-admin creator (IDOR probe): no roster data of any other user is readable", async () => {
    requireAdminMock.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
    });
    const res = await GET();
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "Forbidden" });
    for (const mock of ALL_QUERY_MOCKS) expect(mock).not.toHaveBeenCalled();
  });
});

describe("roster + query scoping (IDOR surface)", () => {
  const ROSTER = [
    { id: "u-ultra-1", name: "Alice", email: "alice@x.com" },
    { id: "u-ultra-2", name: "Bob", email: "bob@x.com" },
  ];

  // Spec Q17 deleted the ULTRA plan; the roster predicate is now MEMBERSHIP
  // (a VaAssignment row exists) AND role CREATOR. The IDOR concern is unchanged
  // — a membership-only or role-only WHERE would still widen the dashboard past
  // the staff-fulfilment roster — so the shape of this assertion is preserved
  // exactly, with the plan term swapped for the relation term.
  it("roster query pins VA-MANAGED membership AND role CREATOR (never one alone)", async () => {
    await GET();
    expect(userFindMany).toHaveBeenCalledTimes(1);
    const arg = userFindMany.mock.calls[0][0] as {
      where: Record<string, unknown>;
    };
    expect(arg.where).toEqual({
      managedByVa: { isNot: null },
      role: "CREATOR",
    });
  });

  it("every downstream query is scoped to exactly the roster ids", async () => {
    userFindMany.mockResolvedValue(ROSTER);
    await GET();

    const ids = ["u-ultra-1", "u-ultra-2"];
    expect(vaAssignmentFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { creatorUserId: { in: ids } } }),
    );
    expect(scheduledPostFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ userId: { in: ids } }),
      }),
    );
    expect(campaignFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: { in: ids }, archivedAt: null },
      }),
    );
    // The today-window row query is roster-scoped…
    expect(vaWarmupTaskFindMany).toHaveBeenCalledTimes(1);
    const todayWhere = (
      vaWarmupTaskFindMany.mock.calls[0][0] as {
        where: { scheduledPost: { userId: { in: string[] } } };
      }
    ).where;
    expect(todayWhere.scheduledPost.userId.in).toEqual(ids);
    // …and the all-time MISSED total is ONE DB count per roster creator,
    // each pinned to a single roster id (never an unscoped count).
    expect(vaWarmupTaskCount).toHaveBeenCalledTimes(ids.length);
    const countedIds = vaWarmupTaskCount.mock.calls.map(
      (call) =>
        (
          call[0] as {
            where: { status: string; scheduledPost: { userId: string } };
          }
        ).where.scheduledPost.userId,
    );
    expect(countedIds.sort()).toEqual([...ids].sort());
    for (const call of vaWarmupTaskCount.mock.calls) {
      expect(
        (call[0] as { where: { status: string } }).where.status,
      ).toBe("MISSED");
    }
  });

  it("leaked foreign rows (userId outside the roster) never surface in the response", async () => {
    userFindMany.mockResolvedValue(ROSTER);
    // Simulate a sloppy/leaky data layer returning rows for a foreign user.
    scheduledPostFindMany.mockResolvedValue([
      {
        userId: "u-foreign",
        scheduledAt: new Date("2026-07-08T01:00:00.000Z"),
        campaignId: "camp-foreign",
      },
      {
        userId: "u-ultra-1",
        scheduledAt: new Date("2026-07-08T12:00:00.000Z"),
        campaignId: "camp-a",
      },
    ]);
    // Today-window rows leak a foreign user; the per-creator MISSED counts
    // are pinned to roster ids by construction (count where userId = <id>),
    // so the leak surface is the row query only.
    vaWarmupTaskFindMany.mockResolvedValue([
      {
        kind: "PRE",
        status: "PENDING",
        windowStart: new Date("2026-07-08T11:40:00.000Z"),
        scheduledPost: { userId: "u-foreign" },
      },
    ]);
    campaignFindMany.mockResolvedValue([
      {
        id: "camp-foreign",
        name: "Foreign Brand",
        userId: "u-foreign",
        brandId: "brand-f",
        dailyVideos: 1,
        postIntervalMin: null,
        driveWatchFolder: null,
      },
    ]);

    const res = await GET();
    const body = await res.json();

    // Exactly the two roster creators — the foreign user never becomes a row.
    expect(
      body.creators.map((r: { creatorId: string }) => r.creatorId),
    ).toEqual(["u-ultra-1", "u-ultra-2"]);

    const [rowA, rowB] = body.creators;
    // Foreign post at 01:00 doesn't become anyone's nextPostAt.
    expect(rowA.nextPostAt).toBe("2026-07-08T12:00:00.000Z");
    expect(rowB.nextPostAt).toBeNull();
    // Foreign warmup chips / missed counts / campaign warnings don't bleed.
    for (const row of body.creators) {
      expect(row.todayTasks).toEqual([]);
      expect(row.missedCount).toBe(0);
      expect(row.warnings).not.toContain(
        "Foreign Brand: no Drive folder linked",
      );
    }
  });

  it("VaProfile lookup dedupes a shared VA and is scoped to assigned vaIds only", async () => {
    userFindMany.mockResolvedValue(ROSTER);
    vaAssignmentFindMany.mockResolvedValue([
      {
        creatorUserId: "u-ultra-1",
        vaUserId: "va-shared",
        va: { name: "Vera", email: "vera@va.com" },
      },
      {
        creatorUserId: "u-ultra-2",
        vaUserId: "va-shared",
        va: { name: "Vera", email: "vera@va.com" },
      },
    ]);
    vaProfileFindMany.mockResolvedValue([
      { vaUserId: "va-shared", timezone: "UTC" },
    ]);
    const res = await GET();
    expect(vaProfileFindMany).toHaveBeenCalledTimes(1);
    expect(vaProfileFindMany).toHaveBeenCalledWith({
      where: { vaUserId: { in: ["va-shared"] } },
      select: { vaUserId: true, timezone: true },
    });
    const body = await res.json();
    for (const row of body.creators) {
      expect(row.va).toEqual({ name: "Vera", email: "vera@va.com" });
      expect(row.warnings).toEqual([]);
    }
  });

  it("empty roster short-circuits: no roster-scoped queries, empty creators array", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.creators).toEqual([]);
    expect(vaAssignmentFindMany).not.toHaveBeenCalled();
    expect(scheduledPostFindMany).not.toHaveBeenCalled();
    expect(vaWarmupTaskFindMany).not.toHaveBeenCalled();
    expect(vaWarmupTaskCount).not.toHaveBeenCalled();
    expect(campaignFindMany).not.toHaveBeenCalled();
    expect(vaProfileFindMany).not.toHaveBeenCalled();
  });
});
