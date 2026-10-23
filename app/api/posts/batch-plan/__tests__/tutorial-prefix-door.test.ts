/**
 * `POST /api/posts/batch-plan` — the SAME `[Tutorial] ` prefix guard, for
 * consistency, not for money.
 *
 * This route is FREE at creation by shape (`BATCH_PLAN` is absent from
 * `CHARGEABLE_SCHEDULE_ORIGINS` — see the route's own header), so it cannot
 * reproduce the "charged, no rail, no refund" defect
 * `tutorial-prefix-post-door.test.ts` pins for `POST /api/posts`. It could
 * still MINT the prefix `PATCH /api/posts/[id]`'s tutorial guard and the
 * cleanup janitor both treat as a fact about the row — permanently freezing a
 * planner shell the creator could never finalize. This file proves only the
 * boundary refusal; no credit engine is exercised because none is reachable.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/session", () => ({ requireSession: vi.fn() }));
const rateLimitMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: rateLimitMock }));

import { requireSession } from "@/lib/session";
import { POST } from "@/app/api/posts/batch-plan/route";

const USER_ID = "creator-1";

function req(description: string) {
  return new NextRequest("http://localhost/api/posts/batch-plan", {
    method: "POST",
    body: JSON.stringify({
      // REQUIRED on this route: one identity, one retry semantic, no degraded
      // mode (see the route's `batchRunId` docblock and route.test.ts's
      // "requires a batchRunId"). Without it every case here 400s on the
      // schema before the caption is ever looked at, which made the two
      // non-vacuity cases pass for the wrong reason.
      batchRunId: "run-1",
      items: [
        {
          ref: "item-1",
          description,
          scheduledAt: "2026-08-20T14:00:00.000Z",
        },
      ],
    }),
    headers: { "content-type": "application/json" },
  });
}

beforeEach(() => {
  vi.mocked(requireSession).mockResolvedValue({
    session: { user: { id: USER_ID } } as never,
    userId: USER_ID,
    actingAsTarget: false,
    error: null,
  });
  rateLimitMock.mockResolvedValue({ allowed: true });
});

describe("the '[Tutorial] ' prefix is refused at this door too", () => {
  it("400s a batch item captioned with the system-owned prefix", async () => {
    const res = await POST(req("[Tutorial] my walkthrough"));
    expect(res.status).toBe(400);
    const body = await res.json();
    const itemErrors = body.error?.items as unknown;
    expect(JSON.stringify(itemErrors)).toContain("[Tutorial] ");
  });

  it("an ordinary caption is unaffected (non-vacuity)", async () => {
    const res = await POST(req("my walkthrough"));
    expect(res.status).not.toBe(400);
  });

  it("a caption merely containing the word is still allowed", async () => {
    const res = await POST(req("a [Tutorial] on serums"));
    expect(res.status).not.toBe(400);
  });
});
