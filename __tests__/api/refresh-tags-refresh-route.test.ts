import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const requireProUserMock = vi.fn();
const findFirstMock = vi.fn();
const enqueueTagRefreshMock = vi.fn();
const requireAdminMock = vi.fn();

vi.mock("@/lib/plan", () => ({
  requireSoftwareFeatureUser: () => requireProUserMock(),
}));

// Admin-only route (FIX 5 — the user-side tag UI was removed). This suite is
// about the refresh-enqueue behavior behind that gate, so default to an
// authenticated admin passing through.
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: () => requireAdminMock(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    refreshTag: {
      findFirst: (...args: unknown[]) => findFirstMock(...args),
    },
  },
}));

vi.mock("@/lib/refresh/enqueue-tag-refresh", () => ({
  enqueueTagRefresh: (tagId: string) => enqueueTagRefreshMock(tagId),
}));

import { POST } from "@/app/api/refresh/tags/[id]/refresh/route";

beforeEach(() => {
  vi.clearAllMocks();
  requireAdminMock.mockResolvedValue({ userId: "admin-1", error: null });
  requireProUserMock.mockResolvedValue({ userId: "user-1", error: null });
  findFirstMock.mockResolvedValue({ id: "tag-1", name: "Competitors" });
  enqueueTagRefreshMock.mockResolvedValue({
    queued: 2,
    totalTagged: 2,
    capped: false,
    creators: [
      { id: "pc-1", username: "a" },
      { id: "pc-2", username: "b" },
    ],
  });
});

describe("POST /api/refresh/tags/[id]/refresh", () => {
  it("returns 401 when unauthenticated", async () => {
    requireProUserMock.mockResolvedValueOnce({
      userId: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });
    const res = await POST(new NextRequest("http://localhost/api/refresh/tags/tag-1/refresh", { method: "POST" }), {
      params: Promise.resolve({ id: "tag-1" }),
    });
    expect(res.status).toBe(401);
  });

  it("returns 404 when tag not owned by user", async () => {
    findFirstMock.mockResolvedValueOnce(null);
    const res = await POST(new NextRequest("http://localhost/api/refresh/tags/tag-1/refresh", { method: "POST" }), {
      params: Promise.resolve({ id: "tag-1" }),
    });
    expect(res.status).toBe(404);
  });

  it("returns empty payload when no tagged creators", async () => {
    enqueueTagRefreshMock.mockResolvedValueOnce({
      queued: 0,
      totalTagged: 0,
      capped: false,
      creators: [],
    });
    const res = await POST(new NextRequest("http://localhost/api/refresh/tags/tag-1/refresh", { method: "POST" }), {
      params: Promise.resolve({ id: "tag-1" }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.queued).toBe(0);
    expect(body.message).toContain("No creators");
  });

  it("enqueues refresh for tagged creators", async () => {
    const res = await POST(new NextRequest("http://localhost/api/refresh/tags/tag-1/refresh", { method: "POST" }), {
      params: Promise.resolve({ id: "tag-1" }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.queued).toBe(2);
    expect(enqueueTagRefreshMock).toHaveBeenCalledWith("tag-1");
    expect(findFirstMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "tag-1", userId: "user-1" },
      }),
    );
  });
});
