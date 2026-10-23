/**
 * GET /api/inspiration/ask/proposal/[id] — the confirm card's read door.
 *
 * Two things are pinned here and they are the reason the route exists:
 *
 *   1. IT PLANS NOTHING. There is no POST, and the GET cannot mint a row.
 *   2. THE REFUSAL IS SERVED BEFORE THE BUTTON, as ONE sentence, and it is
 *      `evaluateBatchPlan`'s own — not a second copy of the rule.
 *
 * Plus the gate: `requireResearchAgentUser` (2026-08-31, was the software
 * guard), the SAME predicate the ask itself is behind,
 * re-asked NOW because a proposal lives an hour and a plan can lapse inside one.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";

const {
  requireResearchAgentUserMock,
  remainingPostsTodayMock,
  readAskProposalMock,
} = vi.hoisted(() => ({
  requireResearchAgentUserMock: vi.fn(),
  remainingPostsTodayMock: vi.fn(),
  readAskProposalMock: vi.fn(),
}));

vi.mock("@/lib/plan", () => ({
  // ⛔ NOT the tombstoned Max-tier guard (lib/plan.ts) — the
  // research agent is a LITE feature. Pinned by
  // lib/__tests__/plan-pro-max-feature-parity.test.ts.
  requireResearchAgentUser: requireResearchAgentUserMock,
  remainingPostsToday: remainingPostsTodayMock,
  // Identity: these cases feed `evaluateBatchPlan` the remaining-count directly,
  // which is what `remainingPostsTodayMock` already returns.
  batchGateRemaining: (v: number | null) => v,
}));
vi.mock("@/lib/inspiration/ask-proposal", async () => {
  // The REAL stale sentence — the client keys its copy off this route's body,
  // so stubbing it would let the two drift.
  const actual = await vi.importActual<
    typeof import("@/lib/inspiration/ask-proposal")
  >("@/lib/inspiration/ask-proposal");
  return { ...actual, readAskProposal: readAskProposalMock };
});
// The real `evaluateBatchPlan` is used deliberately: the whole point is that
// the card's sentence and the write door's sentence come from one function.

import { GET } from "@/app/api/inspiration/ask/proposal/[id]/route";
import { STALE_PROPOSAL_MESSAGE } from "@/lib/inspiration/ask-proposal";
import { MAX_BATCH_ITEMS } from "@/lib/planner/batch-plan";

const params = (id: string) => ({ params: Promise.resolve({ id }) });

function proposal(itemCount: number) {
  return {
    id: "p1",
    userId: "u1",
    createdAt: "2026-08-22T12:00:00.000Z",
    campaignId: null,
    batchRunId: "run-abc",
    items: Array.from({ length: itemCount }, (_, i) => ({
      ref: `p1:${i}`,
      scheduledAt: `2026-08-2${(i % 8) + 1}T13:00:00.000Z`,
      referenceType: "TREND_VIDEO" as const,
      referenceId: `v${i}`,
      handle: `c${i}`,
      thumbnailUrl: null,
      postUrl: null,
      postedAt: null,
      hasScript: false,
    })),
  };
}

beforeEach(() => {
  requireResearchAgentUserMock.mockReset().mockResolvedValue({ userId: "u1", error: null });
  remainingPostsTodayMock.mockReset().mockResolvedValue(null);
  readAskProposalMock.mockReset();
});

describe("the gate", () => {
  it("is the software-feature gate — a lapsed creator cannot even read a proposal", async () => {
    requireResearchAgentUserMock.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Paid plan required" }, { status: 403 }),
    });
    const res = await GET(new Request("http://x"), params("p1"));
    expect(res.status).toBe(403);
    // Refused BEFORE the store is touched.
    expect(readAskProposalMock).not.toHaveBeenCalled();
  });
});

describe("an expired proposal", () => {
  it("answers 410 with the sentence that offers a re-ask, and no items", async () => {
    readAskProposalMock.mockResolvedValue({ status: "expired" });
    const res = await GET(new Request("http://x"), params("p1"));
    expect(res.status).toBe(410);
    const body = await res.json();
    expect(body).toEqual({ status: "expired", error: STALE_PROPOSAL_MESSAGE });
    expect(body.items).toBeUndefined();
    expect(body.batchRunId).toBeUndefined();
  });
});

describe("a live proposal", () => {
  it("serves the rows, their instants, and the server's batchRunId", async () => {
    readAskProposalMock.mockResolvedValue({
      status: "pending",
      proposal: proposal(2),
    });
    const res = await GET(new Request("http://x"), params("p1"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.status).toBe("pending");
    // ⛳ The idempotency key the confirm press sends back unchanged.
    expect(body.batchRunId).toBe("run-abc");
    expect(body.items).toHaveLength(2);
    expect(body.items[0].scheduledAt).toBe("2026-08-21T13:00:00.000Z");
    expect(body.blocked).toBeNull();
    // Never echoes the owner back — the caller IS the owner by construction.
    expect(body.userId).toBeUndefined();
  });

  it("measures the batch as VIDEOLESS rows, so the day cap cannot refuse a proposal today", async () => {
    // Zero posts left today, and it still does not block: proposed rows carry
    // no video, and `countPostsCreatedToday` charges only rows that do. This
    // asserts the DOCUMENTED behaviour rather than a hoped-for one.
    remainingPostsTodayMock.mockResolvedValue(0);
    readAskProposalMock.mockResolvedValue({
      status: "pending",
      proposal: proposal(3),
    });
    const body = await (await GET(new Request("http://x"), params("p1"))).json();
    expect(body.blocked).toBeNull();
  });

  it("serves the gate's refusal as ONE sentence when the gate does refuse", async () => {
    // Over `MAX_BATCH_ITEMS` — the write door's own assembly rule, reached
    // through the SAME `evaluateBatchPlan` the route would apply after a press.
    readAskProposalMock.mockResolvedValue({
      status: "pending",
      proposal: proposal(MAX_BATCH_ITEMS + 2),
    });
    const body = await (await GET(new Request("http://x"), params("p1"))).json();
    expect(typeof body.blocked).toBe("string");
    // ONE string, never an array of per-item errors.
    expect(Array.isArray(body.blocked)).toBe(false);
    expect(body.blocked).toContain(String(MAX_BATCH_ITEMS));
  });
});

describe("the route is a read door", () => {
  it("exports no POST, PATCH, PUT or DELETE — it cannot mint a row", async () => {
    const mod = await import(
      "@/app/api/inspiration/ask/proposal/[id]/route"
    );
    expect(Object.keys(mod).sort()).toEqual(["GET"]);
  });
});
