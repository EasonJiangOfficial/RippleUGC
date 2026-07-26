/**
 * Tests for POST /api/admin/inspiration/sync-popular-creators.
 *
 * Verifies:
 *   - non-admin → 403
 *   - rate limit → 429 on second call in the window
 *   - happy path → enqueues a sync job with scope="all"
 *   - ?creatorId=<id> → validates creator exists + isPopular, enqueues
 *     a scoped job
 *   - ?creatorId=<id> on non-popular creator → 400
 *   - ?creatorId=<id> on missing creator → 404
 *   - queue.add throwing → 502 with error envelope
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// ─── Auth mock ──────────────────────────────────────────────────────────────
const requireAdminMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...args: unknown[]) => requireAdminMock(...args),
}));

// ─── Rate-limit mock ────────────────────────────────────────────────────────
const checkRateLimitMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: (...args: unknown[]) => checkRateLimitMock(...args),
}));

// ─── Queue mock ─────────────────────────────────────────────────────────────
const queueAddMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/queue", () => ({
  popularCreatorDailySyncQueue: { add: queueAddMock },
}));

// ─── Prisma mock ────────────────────────────────────────────────────────────
const findUniqueMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: {
    publicCreator: {
      findUnique: (...args: unknown[]) => findUniqueMock(...args),
    },
  },
}));

// Import AFTER mocks so the route picks them up.
import { POST } from "@/app/api/admin/inspiration/sync-popular-creators/route";

function makeReq(query = ""): NextRequest {
  return new NextRequest(
    `http://localhost/api/admin/inspiration/sync-popular-creators${query}`,
    { method: "POST" },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  requireAdminMock.mockResolvedValue({ userId: "u-admin", error: null });
  checkRateLimitMock.mockResolvedValue({ allowed: true });
  queueAddMock.mockResolvedValue({ id: "job-1" });
  findUniqueMock.mockResolvedValue(null);
});

describe("POST /api/admin/inspiration/sync-popular-creators", () => {
  it("returns 403 when caller is not an admin", async () => {
    const forbidden = new Response(JSON.stringify({ error: "Forbidden" }), {
      status: 403,
    });
    requireAdminMock.mockResolvedValueOnce({ userId: null, error: forbidden });

    const res = await POST(makeReq());
    expect(res.status).toBe(403);
    expect(queueAddMock).not.toHaveBeenCalled();
    expect(checkRateLimitMock).not.toHaveBeenCalled();
  });

  it("returns 429 when the rate limit is exhausted", async () => {
    checkRateLimitMock.mockResolvedValueOnce({ allowed: false });

    const res = await POST(makeReq());
    expect(res.status).toBe(429);
    expect(queueAddMock).not.toHaveBeenCalled();
  });

  it("enqueues an all-scope sync job on the happy path", async () => {
    const res = await POST(makeReq());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ queued: true, scope: "all" });

    expect(queueAddMock).toHaveBeenCalledTimes(1);
    expect(queueAddMock).toHaveBeenCalledWith(
      "admin-sync",
      { creatorId: undefined },
      expect.objectContaining({
        jobId: expect.stringMatching(/^admin-sync-popular-creators-u-admin-all-/),
      }),
    );
  });

  it("enqueues a scoped job when ?creatorId is supplied and valid", async () => {
    findUniqueMock.mockResolvedValueOnce({ id: "c-123", isPopular: true });

    const res = await POST(makeReq("?creatorId=c-123"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ queued: true, scope: "c-123" });

    expect(queueAddMock).toHaveBeenCalledWith(
      "admin-sync",
      { creatorId: "c-123" },
      expect.objectContaining({
        jobId: expect.stringMatching(/^admin-sync-popular-creators-u-admin-c-123-/),
      }),
    );
  });

  it("returns 404 when the scoped creator does not exist", async () => {
    findUniqueMock.mockResolvedValueOnce(null);

    const res = await POST(makeReq("?creatorId=missing"));
    expect(res.status).toBe(404);
    expect(queueAddMock).not.toHaveBeenCalled();
  });

  it("returns 400 when the scoped creator is not flagged isPopular", async () => {
    findUniqueMock.mockResolvedValueOnce({ id: "c-1", isPopular: false });

    const res = await POST(makeReq("?creatorId=c-1"));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/not flagged isPopular/);
    expect(queueAddMock).not.toHaveBeenCalled();
  });

  it("returns 502 with an error envelope when queue.add throws", async () => {
    queueAddMock.mockRejectedValueOnce(new Error("redis is down"));

    const res = await POST(makeReq());
    expect(res.status).toBe(502);
    const body = await res.json();
    expect(body.error).toMatch(/redis is down/);
  });
});
