/**
 * Tests for POST /api/posts/[id]/retry-target — the ASYNC route.
 *
 * Since the async-retry change the route no longer publishes inline (which hit
 * Vercel's 300s cap and stranded targets in PUBLISHING). It now: auth + rate
 * limit + ownership + a light FAILED pre-check, then ENQUEUES to the worker and
 * returns 202. The actual publish + double-post guard lives in
 * retryPublishTarget (see retry-target-idempotency.test.ts), which the worker
 * runs. These tests pin the route's gate + enqueue behavior.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireSession = vi.fn();
vi.mock("@/lib/session", () => ({
  requireSession: () => mockRequireSession(),
}));

const mockCheckRateLimit = vi.fn(async () => ({ allowed: true }));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: (...a: unknown[]) => mockCheckRateLimit(...(a as [])),
}));

const mockEnqueueRetryTarget = vi.fn(async (..._a: unknown[]) => {});
vi.mock("@/lib/queue", () => ({
  enqueueRetryTarget: (...a: unknown[]) => mockEnqueueRetryTarget(...a),
}));

const store = vi.hoisted(() => ({
  post: null as any,
  target: null as any,
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    scheduledPost: { findFirst: async () => store.post },
    postTarget: { findFirst: async () => store.target },
  },
}));

import { POST } from "../[id]/retry-target/route";

function req(): NextRequest {
  return new NextRequest("http://localhost/api/posts/sp_1/retry-target", {
    method: "POST",
    body: JSON.stringify({ targetId: "pt_1" }),
  });
}
const params = Promise.resolve({ id: "sp_1" });

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireSession.mockResolvedValue({ userId: "user-1", error: null });
  mockCheckRateLimit.mockResolvedValue({ allowed: true });
  store.post = { id: "sp_1" };
  store.target = { status: "FAILED" };
});

describe("POST /retry-target — enqueue gate", () => {
  it("a FAILED target → 202 queued and enqueues exactly once with (postId, targetId)", async () => {
    const res = await POST(req(), { params });
    expect(res.status).toBe(202);
    expect(await res.json()).toMatchObject({ ok: true, status: "queued" });
    expect(mockEnqueueRetryTarget).toHaveBeenCalledTimes(1);
    expect(mockEnqueueRetryTarget).toHaveBeenCalledWith("sp_1", "pt_1");
  });

  it("a non-FAILED target (PUBLISHING) → 409 and NEVER enqueues (no double-post)", async () => {
    store.target = { status: "PUBLISHING" };
    const res = await POST(req(), { params });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/only failed targets can be retried/i);
    expect(mockEnqueueRetryTarget).not.toHaveBeenCalled();
  });

  it("target not found under this post → 404, no enqueue", async () => {
    store.target = null;
    const res = await POST(req(), { params });
    expect(res.status).toBe(404);
    expect(mockEnqueueRetryTarget).not.toHaveBeenCalled();
  });

  it("post not owned by the session user → 404, no enqueue", async () => {
    store.post = null; // findFirst scoped to userId returns nothing
    const res = await POST(req(), { params });
    expect(res.status).toBe(404);
    expect(mockEnqueueRetryTarget).not.toHaveBeenCalled();
  });

  it("rate-limited → 429, no enqueue", async () => {
    mockCheckRateLimit.mockResolvedValue({ allowed: false });
    const res = await POST(req(), { params });
    expect(res.status).toBe(429);
    expect(mockEnqueueRetryTarget).not.toHaveBeenCalled();
  });
});
