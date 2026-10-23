/**
 * Tests for notification API routes:
 * - GET /api/notifications — paginated list
 * - GET /api/notifications/count — unread count
 * - PATCH /api/notifications/read — mark as read
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ── Mock session ───────────────────────────────────────────────────────────
const mockRequireSession = vi.hoisted(() => vi.fn());

vi.mock("@/lib/session", () => ({
  requireSession: () => mockRequireSession(),
}));

// ── Mock Prisma ────────────────────────────────────────────────────────────
const mockPrisma = vi.hoisted(() => ({
  notification: {
    findMany: vi.fn(),
    count: vi.fn(),
    updateMany: vi.fn(),
  },
}));

vi.mock("@/lib/prisma", () => ({
  prisma: mockPrisma,
}));

import { GET as getNotifications } from "@/app/api/notifications/route";
import { GET as getCount } from "@/app/api/notifications/count/route";
import { PATCH as markRead } from "@/app/api/notifications/read/route";
import { NextRequest } from "next/server";
// The surface scoping every read is now bounded by — see
// lib/notifications/surface.ts and ./surface-scope.test.ts. Spread here (rather
// than re-typed) so these assertions stay about pagination and ids.
import { notificationSurfaceWhere } from "@/lib/notifications/surface";
const CREATOR = notificationSurfaceWhere("creator");

describe("GET /api/notifications", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRequireSession.mockResolvedValue({
      userId: "user-1",
      error: null,
    });
  });

  it("returns paginated notifications", async () => {
    const mockNotifications = [
      {
        id: "n1",
        type: "PAY_CYCLE_CLOSED",
        title: "Earnings ready",
        body: "Check your pay",
        linkUrl: "/finances",
        read: false,
        createdAt: new Date("2026-01-01"),
      },
    ];
    mockPrisma.notification.findMany.mockResolvedValue(mockNotifications);

    const req = new NextRequest("http://localhost/api/notifications?limit=10&offset=0");
    const res = await getNotifications(req);
    const data = await res.json();

    expect(data).toHaveLength(1);
    expect(data[0].id).toBe("n1");
    expect(mockPrisma.notification.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: "user-1", ...CREATOR },
        take: 10,
        skip: 0,
      })
    );
  });

  it("clamps limit to max 100", async () => {
    mockPrisma.notification.findMany.mockResolvedValue([]);

    const req = new NextRequest("http://localhost/api/notifications?limit=500");
    await getNotifications(req);

    expect(mockPrisma.notification.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ take: 100 })
    );
  });

  it("defaults limit to 50 and offset to 0", async () => {
    mockPrisma.notification.findMany.mockResolvedValue([]);

    const req = new NextRequest("http://localhost/api/notifications");
    await getNotifications(req);

    expect(mockPrisma.notification.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ take: 50, skip: 0 })
    );
  });

  it("returns 401 when not authenticated", async () => {
    const errorResponse = { status: 401, json: () => ({ error: "Unauthorized" }) };
    mockRequireSession.mockResolvedValue({
      userId: null,
      error: errorResponse,
    });

    const req = new NextRequest("http://localhost/api/notifications");
    const res = await getNotifications(req);

    expect(res.status).toBe(401);
  });

  // Fix #36: a non-numeric limit/offset used to feed NaN straight into
  // Prisma's take/skip and 500. Reject it with a clear 400 instead.
  it("returns 400 for a non-numeric limit instead of 500ing on NaN", async () => {
    const req = new NextRequest("http://localhost/api/notifications?limit=abc");
    const res = await getNotifications(req);

    expect(res.status).toBe(400);
    expect(mockPrisma.notification.findMany).not.toHaveBeenCalled();
  });

  it("returns 400 for a non-numeric offset instead of 500ing on NaN", async () => {
    const req = new NextRequest("http://localhost/api/notifications?offset=xyz");
    const res = await getNotifications(req);

    expect(res.status).toBe(400);
    expect(mockPrisma.notification.findMany).not.toHaveBeenCalled();
  });

  it("returns 400 for a negative limit or offset", async () => {
    const negLimit = await getNotifications(
      new NextRequest("http://localhost/api/notifications?limit=-5"),
    );
    expect(negLimit.status).toBe(400);

    const negOffset = await getNotifications(
      new NextRequest("http://localhost/api/notifications?offset=-1"),
    );
    expect(negOffset.status).toBe(400);
  });

  it("returns 400 for a non-integer (fractional) limit or offset", async () => {
    const res = await getNotifications(
      new NextRequest("http://localhost/api/notifications?limit=10.5"),
    );
    expect(res.status).toBe(400);
  });
});

describe("GET /api/notifications/count", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRequireSession.mockResolvedValue({
      userId: "user-1",
      error: null,
    });
  });

  it("returns unread notification count", async () => {
    mockPrisma.notification.count.mockResolvedValue(5);

    const res = await getCount(
      new NextRequest("http://localhost/api/notifications/count"),
    );
    const data = await res.json();

    expect(data.unread).toBe(5);
    expect(mockPrisma.notification.count).toHaveBeenCalledWith({
      where: { userId: "user-1", read: false, ...CREATOR },
    });
  });

  it("returns 0 when no unread notifications", async () => {
    mockPrisma.notification.count.mockResolvedValue(0);

    const res = await getCount(
      new NextRequest("http://localhost/api/notifications/count"),
    );
    const data = await res.json();

    expect(data.unread).toBe(0);
  });
});

describe("PATCH /api/notifications/read", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRequireSession.mockResolvedValue({
      userId: "user-1",
      error: null,
    });
    mockPrisma.notification.updateMany.mockResolvedValue({ count: 1 });
  });

  it("marks a specific notification as read when id provided", async () => {
    const req = new NextRequest("http://localhost/api/notifications/read", {
      method: "PATCH",
      body: JSON.stringify({ id: "notif-1" }),
      headers: { "Content-Type": "application/json" },
    });

    const res = await markRead(req, {});
    const data = await res.json();

    expect(data.ok).toBe(true);
    expect(mockPrisma.notification.updateMany).toHaveBeenCalledWith({
      where: { id: "notif-1", userId: "user-1" },
      data: { read: true },
    });
  });

  it("marks all unread notifications as read when no id provided", async () => {
    const req = new NextRequest("http://localhost/api/notifications/read", {
      method: "PATCH",
      body: JSON.stringify({}),
      headers: { "Content-Type": "application/json" },
    });

    const res = await markRead(req, {});
    const data = await res.json();

    expect(data.ok).toBe(true);
    expect(mockPrisma.notification.updateMany).toHaveBeenCalledWith({
      where: { userId: "user-1", read: false, ...CREATOR },
      data: { read: true },
    });
  });

  it("handles malformed JSON body gracefully", async () => {
    const req = new NextRequest("http://localhost/api/notifications/read", {
      method: "PATCH",
      body: "not json",
      headers: { "Content-Type": "application/json" },
    });

    const res = await markRead(req, {});
    const data = await res.json();

    // Falls back to marking all as read
    expect(data.ok).toBe(true);
    expect(mockPrisma.notification.updateMany).toHaveBeenCalledWith({
      where: { userId: "user-1", read: false, ...CREATOR },
      data: { read: true },
    });
  });
});
