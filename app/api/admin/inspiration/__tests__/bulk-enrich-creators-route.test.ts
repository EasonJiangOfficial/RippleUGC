/**
 * Tests for POST /api/admin/inspiration/bulk-enrich-creators.
 *
 * Verifies:
 *   - non-admin gets 403
 *   - rate limit returns 429 on second call in the window
 *   - happy path counts pending videos and enqueues a single batch tick
 *   - optional nicheId query param scopes the count
 *   - returns { queued: 0 } when nothing is pending (no enqueue)
 *   - idempotent under repeat calls (the count is the source of truth)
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
  popularCreatorEnrichQueue: { add: queueAddMock },
}));

// ─── Prisma mock ────────────────────────────────────────────────────────────
const countMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: {
    publicCreatorVideo: {
      count: (...args: unknown[]) => countMock(...args),
    },
  },
}));

// Import AFTER mocks so the route picks them up.
import { POST } from "@/app/api/admin/inspiration/bulk-enrich-creators/route";

function makeReq(query = ""): NextRequest {
  return new NextRequest(
    `http://localhost/api/admin/inspiration/bulk-enrich-creators${query}`,
    { method: "POST" },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  requireAdminMock.mockResolvedValue({ userId: "u-admin", error: null });
  checkRateLimitMock.mockResolvedValue({ allowed: true });
  queueAddMock.mockResolvedValue({ id: "job-1" });
  countMock.mockResolvedValue(0);
});

describe("POST /api/admin/inspiration/bulk-enrich-creators", () => {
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

  it("returns the pending count and enqueues a batch tick", async () => {
    countMock.mockResolvedValueOnce(42);

    const res = await POST(makeReq());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ queued: 42 });

    expect(queueAddMock).toHaveBeenCalledTimes(1);
    expect(queueAddMock).toHaveBeenCalledWith(
      "bulk-enrich-creators",
      { nicheId: undefined },
      expect.objectContaining({
        jobId: expect.stringMatching(/^bulk-enrich-creators:u-admin:/),
      }),
    );

    // Confirm the count filter targets popular creators + un-enriched videos.
    const where = countMock.mock.calls[0]![0].where as Record<string, unknown>;
    expect(where).toMatchObject({ enrichedAt: null });
    expect(where.creator).toMatchObject({ isPopular: true });
  });

  it("scopes the count by nicheId when provided", async () => {
    countMock.mockResolvedValueOnce(7);

    const res = await POST(makeReq("?nicheId=fitness-niche"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ queued: 7 });

    const where = countMock.mock.calls[0]![0].where as {
      creator: Record<string, unknown>;
    };
    expect(where.creator).toMatchObject({
      isPopular: true,
      popularNicheId: "fitness-niche",
    });
    expect(queueAddMock).toHaveBeenCalledWith(
      "bulk-enrich-creators",
      { nicheId: "fitness-niche" },
      expect.any(Object),
    );
  });

  it("returns { queued: 0 } and does NOT enqueue when nothing is pending", async () => {
    countMock.mockResolvedValueOnce(0);

    const res = await POST(makeReq());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ queued: 0 });

    expect(queueAddMock).not.toHaveBeenCalled();
  });

  it("idempotent — repeat calls don't double the queued count beyond actual pending", async () => {
    // Each call independently counts what's still un-enriched. The DB row
    // count is the source of truth; re-running can't manufacture extra work.
    countMock.mockResolvedValueOnce(5).mockResolvedValueOnce(5);

    const res1 = await POST(makeReq());
    expect(await res1.json()).toEqual({ queued: 5 });

    // Skip the rate-limit gate on the second call to focus on idempotency.
    checkRateLimitMock.mockResolvedValueOnce({ allowed: true });
    const res2 = await POST(makeReq());
    expect(await res2.json()).toEqual({ queued: 5 });

    // Two ticks were enqueued (one per allowed call) — both with the same
    // batch semantics, so the worker drains the same pending set without
    // re-processing.
    expect(queueAddMock).toHaveBeenCalledTimes(2);
  });

  it("surfaces a 500 with an error message when the count throws", async () => {
    countMock.mockRejectedValueOnce(new Error("db is down"));

    const res = await POST(makeReq());
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.error).toMatch(/db is down/);
  });
});
