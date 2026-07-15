/**
 * Authz + contract tests for the COMMUNITY creator-trend-alert routes (§9.4):
 * GET /api/community/alerts, POST /api/community/alerts/[id]/read|dismiss.
 *
 * Focus: `requireCommunityLeader()` gating (a brand org gets 403), the
 * in-route impersonation mutation guard (the REAL `mutation-guard` module
 * runs — cookie present + POST ⇒ 403 read-only; GET unaffected), and that
 * every query is keyed to the leader's communityId.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { NextResponse } from "next/server";

const mockRequireCommunityLeader = vi.hoisted(() => vi.fn());
vi.mock("@/lib/community/auth", () => ({
  requireCommunityLeader: () => mockRequireCommunityLeader(),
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

import { GET } from "@/app/api/community/alerts/route";
import { POST as readPOST } from "@/app/api/community/alerts/[id]/read/route";
import { POST as dismissPOST } from "@/app/api/community/alerts/[id]/dismiss/route";
import { IMPERSONATION_COOKIE } from "@/lib/community/cookie";

const leaderOk = {
  userId: "leader-1",
  communityId: "community-1",
  communityName: "Creator Catalyst",
  teamRole: "OWNER" as const,
  error: null,
};

function listReq(qs = "", impersonating = false): NextRequest {
  return new NextRequest(`http://localhost/api/community/alerts${qs}`, {
    ...(impersonating
      ? { headers: { cookie: `${IMPERSONATION_COOKIE}=signed-token` } }
      : {}),
  });
}

function postReq(path: string, impersonating = false): NextRequest {
  return new NextRequest(`http://localhost${path}`, {
    method: "POST",
    ...(impersonating
      ? { headers: { cookie: `${IMPERSONATION_COOKIE}=signed-token` } }
      : {}),
  });
}

const idParams = (id: string) => ({ params: Promise.resolve({ id }) });

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireCommunityLeader.mockResolvedValue(leaderOk);
  // Alerts master toggle (Settings → Features): enabled by default so every
  // existing test keeps its current (feed-visible) behavior.
  mockPrisma.user.findUnique.mockResolvedValue({ alertsEnabled: true });
  mockPrisma.creatorTrendAlert.findMany.mockResolvedValue([]);
  mockPrisma.creatorTrendAlert.count.mockResolvedValue(0);
  mockPrisma.creatorTrendAlert.findFirst.mockResolvedValue(null);
  mockPrisma.creatorTrendAlert.update.mockResolvedValue({});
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
});

describe("GET /api/community/alerts", () => {
  it("rejects a brand-org (non-community) session with the guard's 403", async () => {
    mockRequireCommunityLeader.mockResolvedValue({
      userId: null,
      communityId: null,
      communityName: null,
      teamRole: null,
      error: NextResponse.json(
        { error: "Community access required" },
        { status: 403 },
      ),
    });
    const res = await GET(listReq());
    expect(res.status).toBe(403);
    expect(mockPrisma.creatorTrendAlert.findMany).not.toHaveBeenCalled();
  });

  it("keys every query to the leader's communityId", async () => {
    await GET(listReq());
    expect(
      mockPrisma.creatorTrendAlert.findMany.mock.calls[0][0].where.brandId,
    ).toBe("community-1");
    for (const call of mockPrisma.creatorTrendAlert.count.mock.calls) {
      expect(call[0].where.brandId).toBe("community-1");
    }
  });

  it("scopes lists to CURRENT members — a removed creator's alerts vanish", async () => {
    await GET(listReq());
    const memberScope = {
      creatorMemberships: { some: { brandId: "community-1" } },
    };
    expect(
      mockPrisma.creatorTrendAlert.findMany.mock.calls[0][0].where.creator,
    ).toEqual(memberScope);
    for (const call of mockPrisma.creatorTrendAlert.count.mock.calls) {
      expect(call[0].where.creator).toEqual(memberScope);
    }
  });

  it("is UNAFFECTED by an impersonation cookie (guard only blocks non-GET)", async () => {
    const res = await GET(listReq("", true));
    expect(res.status).toBe(200);
  });

  it("rejects a malformed page with 400", async () => {
    const res = await GET(listReq("?page=banana"));
    expect(res.status).toBe(400);
  });
});

describe("GET /api/community/alerts · alertsEnabled master toggle", () => {
  it("returns the disabled marker (200) instead of the feed when alertsEnabled is false", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ alertsEnabled: false });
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
    expect(mockPrisma.creatorTrendAlert.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.creatorTrendAlert.count).not.toHaveBeenCalled();
  });

  it("looks up alertsEnabled by the leader's communityId (no cross-org leak)", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ alertsEnabled: false });
    await GET(listReq());
    expect(mockPrisma.user.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "community-1" } }),
    );
  });

  it("returns the normal feed when alertsEnabled is true", async () => {
    const res = await GET(listReq());
    const body = await res.json();
    expect(body.disabled).toBeUndefined();
  });
});

describe("POST /api/community/alerts/[id]/read|dismiss · impersonation guard", () => {
  it("read POST with the impersonation cookie → 403 read-only (before auth/DB)", async () => {
    const res = await readPOST(
      postReq("/api/community/alerts/alert-1/read", true),
      idParams("alert-1"),
    );
    expect(res.status).toBe(403);
    expect((await res.json()).error).toMatch(/read-only session/i);
    expect(mockRequireCommunityLeader).not.toHaveBeenCalled();
    expect(mockPrisma.creatorTrendAlert.findFirst).not.toHaveBeenCalled();
  });

  it("dismiss POST with the impersonation cookie → 403 read-only", async () => {
    const res = await dismissPOST(
      postReq("/api/community/alerts/alert-1/dismiss", true),
      idParams("alert-1"),
    );
    expect(res.status).toBe(403);
    expect((await res.json()).error).toMatch(/read-only session/i);
    expect(mockPrisma.creatorTrendAlert.update).not.toHaveBeenCalled();
  });
});

describe("POST /api/community/alerts/[id]/read|dismiss · normal flow", () => {
  it("marks a community alert read, keyed to the communityId", async () => {
    mockPrisma.creatorTrendAlert.findFirst.mockResolvedValue({
      id: "alert-1",
      readAt: null,
    });
    const res = await readPOST(
      postReq("/api/community/alerts/alert-1/read"),
      idParams("alert-1"),
    );
    expect(res.status).toBe(200);
    expect(
      mockPrisma.creatorTrendAlert.findFirst.mock.calls[0][0].where,
    ).toMatchObject({
      id: "alert-1",
      brandId: "community-1",
      creator: { creatorMemberships: { some: { brandId: "community-1" } } },
    });
  });

  it("404s on a foreign alert id (no existence leak)", async () => {
    mockPrisma.creatorTrendAlert.findFirst.mockResolvedValue(null);
    const res = await dismissPOST(
      postReq("/api/community/alerts/foreign/dismiss"),
      idParams("foreign"),
    );
    expect(res.status).toBe(404);
  });

  it("read POST is idempotent (second call leaves the timestamp alone)", async () => {
    mockPrisma.creatorTrendAlert.findFirst.mockResolvedValue({
      id: "alert-1",
      readAt: new Date("2026-06-09T00:00:00.000Z"),
    });
    const res = await readPOST(
      postReq("/api/community/alerts/alert-1/read"),
      idParams("alert-1"),
    );
    expect(res.status).toBe(200);
    expect((await res.json()).success).toBe(true);
    expect(mockPrisma.creatorTrendAlert.update).not.toHaveBeenCalled();
  });
});
