/**
 * Authz + contract tests for the BRAND creator-trend-alert routes (§9.4):
 * GET /api/brand/alerts, POST /api/brand/alerts/[id]/read, POST
 * /api/brand/alerts/[id]/dismiss.
 *
 * Mirrors the mocking pattern of app/api/brand/dashboard/__tests__: only
 * prisma + the session guard + the image resolver are mocked; the real query
 * lib (lib/alerts/creator-trends/queries.ts) and the real
 * blockIfCommunityOrg gate run through the mocked prisma.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireBrandSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: () => mockRequireBrandSession(),
}));

const mockPrisma = vi.hoisted(() => ({
  user: { findUnique: vi.fn() },
  creatorTrendAlert: {
    findMany: vi.fn(),
    count: vi.fn(),
    findFirst: vi.fn(),
    update: vi.fn(),
  },
  editorTrendAlert: {
    findMany: vi.fn(),
    count: vi.fn(),
    findFirst: vi.fn(),
    update: vi.fn(),
  },
  vaTrendAlert: {
    findMany: vi.fn(),
    count: vi.fn(),
    findFirst: vi.fn(),
    update: vi.fn(),
  },
  campaignTrendAlert: {
    findMany: vi.fn(),
    count: vi.fn(),
    findFirst: vi.fn(),
    update: vi.fn(),
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

vi.mock("@/lib/resolve-image", () => ({
  resolveDisplayImage: (v: string | null) => Promise.resolve(v),
}));

import { GET } from "@/app/api/brand/alerts/route";
import { POST as readPOST } from "@/app/api/brand/alerts/[id]/read/route";
import { POST as dismissPOST } from "@/app/api/brand/alerts/[id]/dismiss/route";

const brandOk = {
  userId: "brand-1",
  brandId: "brand-1",
  teamRole: "OWNER" as const,
  error: null,
};

function listReq(qs = ""): NextRequest {
  return new NextRequest(`http://localhost/api/brand/alerts${qs}`);
}

function postReq(path: string, body?: unknown): NextRequest {
  return new NextRequest(`http://localhost${path}`, {
    method: "POST",
    ...(body !== undefined
      ? {
          body: JSON.stringify(body),
          headers: { "content-type": "application/json" },
        }
      : {}),
  });
}

const idParams = (id: string) => ({ params: Promise.resolve({ id }) });

function dbRow(over: Record<string, unknown> = {}) {
  return {
    id: "alert-1",
    creatorId: "creator-a",
    alertType: "MOMENTUM_SURGE",
    severity: "WIN",
    title: "Views surging week-over-week",
    message: "Views jumped 100%…",
    context: { deltaPct: 100 },
    readAt: null,
    dismissedAt: null,
    lastTriggeredAt: new Date("2026-06-10T05:30:00.000Z"),
    createdAt: new Date("2026-06-10T05:30:00.000Z"),
    creator: { name: "Alice", image: null },
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireBrandSession.mockResolvedValue(brandOk);
  // Default: a genuine BRAND org (blockIfCommunityOrg reads this) with
  // Alerts enabled (the route's own master-toggle lookup reads this same
  // mocked findUnique — both queries hit prisma.user.findUnique).
  mockPrisma.user.findUnique.mockResolvedValue({
    orgType: "BRAND",
    alertsEnabled: true,
  });
  mockPrisma.creatorTrendAlert.findMany.mockResolvedValue([]);
  mockPrisma.creatorTrendAlert.count.mockResolvedValue(0);
  mockPrisma.editorTrendAlert.findMany.mockResolvedValue([]);
  mockPrisma.editorTrendAlert.count.mockResolvedValue(0);
  mockPrisma.editorTrendAlert.findFirst.mockResolvedValue(null);
  mockPrisma.editorTrendAlert.update.mockResolvedValue({});
  mockPrisma.vaTrendAlert.findMany.mockResolvedValue([]);
  mockPrisma.vaTrendAlert.count.mockResolvedValue(0);
  mockPrisma.vaTrendAlert.findFirst.mockResolvedValue(null);
  mockPrisma.vaTrendAlert.update.mockResolvedValue({});
  mockPrisma.campaignTrendAlert.findMany.mockResolvedValue([]);
  mockPrisma.campaignTrendAlert.count.mockResolvedValue(0);
  mockPrisma.campaignTrendAlert.findFirst.mockResolvedValue(null);
  mockPrisma.campaignTrendAlert.update.mockResolvedValue({});
  mockPrisma.creatorTrendAlert.findFirst.mockResolvedValue(null);
  mockPrisma.creatorTrendAlert.update.mockResolvedValue({});
});

describe("GET /api/brand/alerts · auth", () => {
  it("propagates 401 for unauthenticated callers", async () => {
    const unauthorized = new Response(JSON.stringify({ error: "x" }), {
      status: 401,
    });
    mockRequireBrandSession.mockResolvedValue({
      userId: null,
      brandId: null,
      teamRole: null,
      error: unauthorized,
    });
    const res = await GET(listReq());
    expect(res.status).toBe(401);
    expect(mockPrisma.creatorTrendAlert.findMany).not.toHaveBeenCalled();
  });

  it("propagates 403 for a creator with no membership", async () => {
    const forbidden = new Response(JSON.stringify({ error: "Forbidden" }), {
      status: 403,
    });
    mockRequireBrandSession.mockResolvedValue({
      userId: null,
      brandId: null,
      teamRole: null,
      error: forbidden,
    });
    const res = await GET(listReq());
    expect(res.status).toBe(403);
  });

  it("rejects a COMMUNITY-org session with 403 (wrong surface)", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ orgType: "COMMUNITY" });
    const res = await GET(listReq());
    expect(res.status).toBe(403);
    expect(mockPrisma.creatorTrendAlert.findMany).not.toHaveBeenCalled();
  });

  it("admits a team MANAGER seat and filters every query to the session brandId", async () => {
    mockRequireBrandSession.mockResolvedValue({
      ...brandOk,
      userId: "coach-9",
      teamRole: "MANAGER" as const,
    });
    mockPrisma.creatorTrendAlert.findMany.mockResolvedValue([dbRow()]);
    mockPrisma.creatorTrendAlert.count.mockResolvedValue(1);

    const res = await GET(listReq());
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.alerts).toHaveLength(1);
    expect(body.alerts[0].group).toBe("WINS");
    expect(body.alerts[0].subjectKind).toBe("creator");

    expect(
      mockPrisma.creatorTrendAlert.findMany.mock.calls[0][0].where.brandId,
    ).toBe("brand-1");
    for (const call of mockPrisma.creatorTrendAlert.count.mock.calls) {
      expect(call[0].where.brandId).toBe("brand-1");
    }
  });
});

describe("GET /api/brand/alerts · alertsEnabled master toggle", () => {
  it("returns the disabled marker (200) instead of the feed when alertsEnabled is false", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      orgType: "BRAND",
      alertsEnabled: false,
    });
    const res = await GET(listReq());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({
      disabled: true,
      alerts: [],
      unreadCount: 0,
      total: 0,
      page: 1,
      limit: expect.any(Number),
    });
    // Never touches the feed — this org is not in effect at all.
    expect(mockPrisma.creatorTrendAlert.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.creatorTrendAlert.count).not.toHaveBeenCalled();
  });

  it("returns the normal feed (no disabled marker) when alertsEnabled is true", async () => {
    mockPrisma.creatorTrendAlert.findMany.mockResolvedValue([dbRow()]);
    mockPrisma.creatorTrendAlert.count.mockResolvedValue(1);
    const res = await GET(listReq());
    const body = await res.json();
    expect(body.disabled).toBeUndefined();
    expect(body.alerts).toHaveLength(1);
  });

  it("treats a missing/undefined alertsEnabled (e.g. select gap) as disabled — fails CLOSED, not open", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ orgType: "BRAND" });
    const res = await GET(listReq());
    const body = await res.json();
    expect(body.disabled).toBe(true);
  });
});

describe("GET /api/brand/alerts · filters + validation", () => {
  it("defaults exclude dismissed rows and apply the 14-day visibility window", async () => {
    await GET(listReq());
    const where = mockPrisma.creatorTrendAlert.findMany.mock.calls[0][0].where;
    expect(where.dismissedAt).toBeNull();
    expect(where.lastTriggeredAt.gte).toBeInstanceOf(Date);
  });

  it("scopes the list AND the unread badge to CURRENT BrandMembership members", async () => {
    // A creator removed from the org keeps their rows in the DB, but they
    // must vanish from every list and from the badge count immediately.
    await GET(listReq());
    const memberScope = { creatorMemberships: { some: { brandId: "brand-1" } } };
    expect(
      mockPrisma.creatorTrendAlert.findMany.mock.calls[0][0].where.creator,
    ).toEqual(memberScope);
    // Both counts (filtered total + org-wide unread badge) carry the scope.
    expect(mockPrisma.creatorTrendAlert.count).toHaveBeenCalledTimes(2);
    for (const call of mockPrisma.creatorTrendAlert.count.mock.calls) {
      expect(call[0].where.creator).toEqual(memberScope);
    }
  });

  it("status=unread filters to readAt+dismissedAt null", async () => {
    await GET(listReq("?status=unread"));
    const where = mockPrisma.creatorTrendAlert.findMany.mock.calls[0][0].where;
    expect(where.readAt).toBeNull();
    expect(where.dismissedAt).toBeNull();
  });

  it("group=wins narrows alertType to the WINS catalog", async () => {
    await GET(listReq("?group=wins"));
    const where = mockPrisma.creatorTrendAlert.findMany.mock.calls[0][0].where;
    expect(where.alertType.in.sort()).toEqual([
      "BREAKOUT_POST",
      "CONSISTENCY_MILESTONE",
      "ENGAGEMENT_SURGE",
      "MOMENTUM_SURGE",
      "VIRAL_VELOCITY",
    ]);
  });

  it("clamps limit=999 to 50", async () => {
    const res = await GET(listReq("?limit=999"));
    const body = await res.json();
    expect(body.limit).toBe(50);
    expect(
      mockPrisma.creatorTrendAlert.findMany.mock.calls[0][0].take,
    ).toBe(50);
  });

  it("rejects a malformed page with 400", async () => {
    const res = await GET(listReq("?page=banana"));
    expect(res.status).toBe(400);
    expect(mockPrisma.creatorTrendAlert.findMany).not.toHaveBeenCalled();
  });

  it("rejects page=0 with 400", async () => {
    const res = await GET(listReq("?page=0"));
    expect(res.status).toBe(400);
  });
});

describe("POST /api/brand/alerts/[id]/read", () => {
  it("404s on another brand's alert id (no existence leak)", async () => {
    // The brand-scoped findFirst returns null for a foreign row.
    mockPrisma.creatorTrendAlert.findFirst.mockResolvedValue(null);
    const res = await readPOST(
      postReq("/api/brand/alerts/foreign-id/read"),
      idParams("foreign-id"),
    );
    expect(res.status).toBe(404);
    const ff = mockPrisma.creatorTrendAlert.findFirst.mock.calls[0][0];
    // Same scope as the list queries — brand-keyed AND current-membership.
    expect(ff.where).toMatchObject({
      id: "foreign-id",
      brandId: "brand-1",
      creator: { creatorMemberships: { some: { brandId: "brand-1" } } },
    });
    expect(mockPrisma.creatorTrendAlert.update).not.toHaveBeenCalled();
  });

  it("marks an unread alert read", async () => {
    mockPrisma.creatorTrendAlert.findFirst.mockResolvedValue({
      id: "alert-1",
      readAt: null,
    });
    const res = await readPOST(
      postReq("/api/brand/alerts/alert-1/read"),
      idParams("alert-1"),
    );
    expect(res.status).toBe(200);
    expect((await res.json()).success).toBe(true);
    expect(mockPrisma.creatorTrendAlert.update).toHaveBeenCalledWith({
      where: { id: "alert-1" },
      data: { readAt: expect.any(Date) },
    });
  });

  it("is idempotent — a second POST succeeds without touching the timestamp", async () => {
    mockPrisma.creatorTrendAlert.findFirst.mockResolvedValue({
      id: "alert-1",
      readAt: new Date("2026-06-09T00:00:00.000Z"),
    });
    const res = await readPOST(
      postReq("/api/brand/alerts/alert-1/read"),
      idParams("alert-1"),
    );
    expect(res.status).toBe(200);
    expect((await res.json()).success).toBe(true);
    expect(mockPrisma.creatorTrendAlert.update).not.toHaveBeenCalled();
  });

  it("rejects a COMMUNITY org with 403", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ orgType: "COMMUNITY" });
    const res = await readPOST(
      postReq("/api/brand/alerts/alert-1/read"),
      idParams("alert-1"),
    );
    expect(res.status).toBe(403);
  });
});

describe("POST /api/brand/alerts/[id]/dismiss", () => {
  const existing = {
    id: "alert-1",
    dismissedAt: null,
    cooldownUntil: new Date("2026-06-12T00:00:00.000Z"),
  };

  it("dismisses and extends the cooldown to at least now + 7d (default snooze)", async () => {
    mockPrisma.creatorTrendAlert.findFirst.mockResolvedValue(existing);
    const res = await dismissPOST(
      postReq("/api/brand/alerts/alert-1/dismiss"),
      idParams("alert-1"),
    );
    expect(res.status).toBe(200);
    const update = mockPrisma.creatorTrendAlert.update.mock.calls[0][0];
    expect(update.data.dismissedAt).toBeInstanceOf(Date);
    const horizon =
      update.data.cooldownUntil.getTime() - update.data.dismissedAt.getTime();
    expect(horizon).toBe(7 * 24 * 60 * 60 * 1000);
  });

  it("never SHORTENS an existing longer cooldown", async () => {
    const farOut = new Date(Date.now() + 25 * 24 * 60 * 60 * 1000);
    mockPrisma.creatorTrendAlert.findFirst.mockResolvedValue({
      ...existing,
      cooldownUntil: farOut,
    });
    await dismissPOST(
      postReq("/api/brand/alerts/alert-1/dismiss"),
      idParams("alert-1"),
    );
    const update = mockPrisma.creatorTrendAlert.update.mock.calls[0][0];
    expect(update.data.cooldownUntil).toEqual(farOut);
  });

  it("accepts a custom snoozeDays in range", async () => {
    mockPrisma.creatorTrendAlert.findFirst.mockResolvedValue(existing);
    const res = await dismissPOST(
      postReq("/api/brand/alerts/alert-1/dismiss", { snoozeDays: 30 }),
      idParams("alert-1"),
    );
    expect(res.status).toBe(200);
  });

  it.each([0, 99])("rejects snoozeDays=%s with 400", async (days) => {
    const res = await dismissPOST(
      postReq("/api/brand/alerts/alert-1/dismiss", { snoozeDays: days }),
      idParams("alert-1"),
    );
    expect(res.status).toBe(400);
    expect(mockPrisma.creatorTrendAlert.update).not.toHaveBeenCalled();
  });

  it("is idempotent — re-dismissing changes nothing and still succeeds", async () => {
    mockPrisma.creatorTrendAlert.findFirst.mockResolvedValue({
      ...existing,
      dismissedAt: new Date("2026-06-09T00:00:00.000Z"),
    });
    const res = await dismissPOST(
      postReq("/api/brand/alerts/alert-1/dismiss"),
      idParams("alert-1"),
    );
    expect(res.status).toBe(200);
    expect((await res.json()).success).toBe(true);
    expect(mockPrisma.creatorTrendAlert.update).not.toHaveBeenCalled();
  });

  it("404s on another brand's alert id", async () => {
    mockPrisma.creatorTrendAlert.findFirst.mockResolvedValue(null);
    const res = await dismissPOST(
      postReq("/api/brand/alerts/foreign/dismiss"),
      idParams("foreign"),
    );
    expect(res.status).toBe(404);
  });
});
