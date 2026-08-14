/**
 * `POST /api/editing/requests` — the SAME `[Tutorial] ` prefix guard, for
 * consistency, not for the SCHEDULED_POST money defect.
 *
 * `caption`/`title` here are unrelated to any ScheduledPost charge — this
 * route's own 4-credit EDIT debit is a different reference entirely — but
 * `addDeliveredEditToPlanner` (lib/editor/creator-requests.ts) later writes
 * `caption ?? title ?? ""` verbatim as the resulting planner row's
 * `description`, and both `PATCH /api/posts/[id]`'s tutorial guard and the
 * cleanup janitor treat that prefix as a fact about the row. Boundary-only
 * proof: validation happens before any DB write, so no Prisma/credit mocking
 * is needed to observe the refusal.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { NextRequest } from "next/server";

const creatorSession = vi.hoisted(() => ({
  requireCreatorWithPlan: vi.fn(async () => ({
    userId: "creator-1",
    plan: "PRO",
    creditMetered: true,
    error: null,
  })),
}));
vi.mock("@/lib/editor/creator-session", () => creatorSession);

const rateLimitMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: rateLimitMock }));

import { POST } from "@/app/api/editing/requests/route";

function req(over: Record<string, unknown>) {
  return new NextRequest("http://localhost/api/editing/requests", {
    method: "POST",
    body: JSON.stringify({
      referenceVideoId: "trend-1",
      referenceVideoType: "TREND_VIDEO",
      ...over,
    }),
    headers: { "content-type": "application/json" },
  });
}

beforeEach(() => {
  rateLimitMock.mockResolvedValue({ allowed: true });
});

describe("the '[Tutorial] ' prefix is refused on both fields that become a description", () => {
  it("400s a caption starting with the system-owned prefix", async () => {
    const res = await POST(req({ caption: "[Tutorial] my walkthrough" }));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(JSON.stringify(body.details)).toContain("[Tutorial] ");
  });

  it("400s a title starting with the system-owned prefix (the caption fallback)", async () => {
    const res = await POST(req({ title: "[Tutorial] my walkthrough" }));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(JSON.stringify(body.details)).toContain("[Tutorial] ");
  });

  it("an ordinary caption is unaffected (non-vacuity)", async () => {
    const res = await POST(req({ caption: "my walkthrough" }));
    expect(res.status).not.toBe(400);
  });

  it("a caption merely containing the word is still allowed", async () => {
    const res = await POST(req({ caption: "a [Tutorial] on serums" }));
    expect(res.status).not.toBe(400);
  });
});
