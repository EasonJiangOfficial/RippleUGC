/**
 * Tests for POST /api/admin/inspiration/sync-group-inspiration.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const requireAdminMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...args: unknown[]) => requireAdminMock(...args),
}));

const checkRateLimitMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: (...args: unknown[]) => checkRateLimitMock(...args),
}));

const reconcileAllMock = vi.hoisted(() => vi.fn());
const reconcileOneMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/brand-inspiration", () => ({
  reconcileAllGroupInspirations: (...a: unknown[]) => reconcileAllMock(...a),
  reconcileGroupInspiration: (...a: unknown[]) => reconcileOneMock(...a),
}));

const findFirstMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: {
    campaign: {
      findFirst: (...args: unknown[]) => findFirstMock(...args),
    },
  },
}));

import { POST } from "@/app/api/admin/inspiration/sync-group-inspiration/route";

function makeReq(query = ""): NextRequest {
  return new NextRequest(
    `http://localhost/api/admin/inspiration/sync-group-inspiration${query}`,
    { method: "POST" },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  requireAdminMock.mockResolvedValue({ userId: "u-admin", error: null });
  checkRateLimitMock.mockResolvedValue({ allowed: true });
  reconcileAllMock.mockResolvedValue({ groupsScanned: 2, syncsRun: 6 });
  reconcileOneMock.mockResolvedValue({ syncsRun: 3 });
  findFirstMock.mockResolvedValue(null);
});

describe("POST /api/admin/inspiration/sync-group-inspiration", () => {
  it("returns 403 when caller is not an admin", async () => {
    const forbidden = new Response(JSON.stringify({ error: "Forbidden" }), {
      status: 403,
    });
    requireAdminMock.mockResolvedValueOnce({ userId: null, error: forbidden });

    const res = await POST(makeReq());
    expect(res.status).toBe(403);
    expect(reconcileAllMock).not.toHaveBeenCalled();
  });

  it("returns 429 when the rate limit is exhausted", async () => {
    checkRateLimitMock.mockResolvedValueOnce({ allowed: false });

    const res = await POST(makeReq());
    expect(res.status).toBe(429);
    expect(reconcileAllMock).not.toHaveBeenCalled();
  });

  it("reconciles all groups on the happy path", async () => {
    const res = await POST(makeReq());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({
      ok: true,
      scope: "all",
      groupsScanned: 2,
      syncsRun: 6,
    });
    expect(reconcileAllMock).toHaveBeenCalledTimes(1);
  });

  it("reconciles a single master when masterCampaignId is supplied", async () => {
    findFirstMock.mockResolvedValueOnce({
      id: "master-1",
      name: "Summer Launch",
      isMaster: true,
      masterCampaignId: null,
    });

    const res = await POST(makeReq("?masterCampaignId=master-1"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({
      ok: true,
      scope: "master-1",
      masterName: "Summer Launch",
      syncsRun: 3,
    });
    expect(reconcileOneMock).toHaveBeenCalledWith("master-1");
  });

  it("returns 404 when the scoped master does not exist", async () => {
    const res = await POST(makeReq("?masterCampaignId=missing"));
    expect(res.status).toBe(404);
    expect(reconcileOneMock).not.toHaveBeenCalled();
  });
});
