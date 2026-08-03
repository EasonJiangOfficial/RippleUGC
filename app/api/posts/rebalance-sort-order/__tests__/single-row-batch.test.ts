/**
 * D1 — POST /api/posts/rebalance-sort-order must accept a SINGLE-row batch.
 *
 * The `sortOrders` schema used to require `.min(2)`, on the reasoning that
 * "you can't compress a one-row section". True of the GROUPED planner, where
 * sections render independently and a lone row's rank is unobservable. False
 * of the FLAT (default) view, which sorts one list GLOBALLY by `sortOrder
 * DESC` — there a row alone in its (phase, campaign) is compared against every
 * other row on screen and needs a persisted rank like any other. Because the
 * endpoint rejected its batch, the client dropped that section entirely
 * (`rows.length >= 2` in `buildFlatCustomOrderSeed`), the new rank lived only
 * in client state, and the next /api/posts poll snapped the row back to its
 * stale server value — a visible jump.
 *
 * Everything ELSE about the contract must be unchanged, so these tests pin the
 * relaxation AND re-assert the guarantees around it: ownership / same-section
 * (403), whole-section coverage (409), duplicate rejection, the empty-batch
 * floor, the auth short-circuit and the rate limit.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const requireSessionMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({
  requireSession: () => requireSessionMock(),
}));

const checkRateLimitMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: (...args: unknown[]) => checkRateLimitMock(...args),
}));

const queryRawMock = vi.hoisted(() => vi.fn());
const executeRawMock = vi.hoisted(() => vi.fn());
const txMock = vi.hoisted(() => ({
  $queryRaw: queryRawMock,
  $executeRaw: executeRawMock,
}));
const transactionMock = vi.hoisted(() =>
  vi.fn(async (fn: (tx: typeof txMock) => Promise<unknown>, ..._rest: unknown[]) =>
    fn(txMock),
  ),
);
vi.mock("@/lib/prisma", () => ({
  prisma: {
    $transaction: (fn: (tx: typeof txMock) => Promise<unknown>, opts?: unknown) =>
      transactionMock(fn, opts),
  },
}));

import { POST } from "@/app/api/posts/rebalance-sort-order/route";

function makeReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/posts/rebalance-sort-order", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

/** A lone row in its (phase, campaign) — the exact D1 shape. */
const loneRowBatch = {
  phase: "FILMING",
  campaignId: "cmp-solo",
  sortOrders: [{ id: "solo", sortOrder: 40_000 }],
};

beforeEach(() => {
  vi.clearAllMocks();
  requireSessionMock.mockResolvedValue({ userId: "u1", error: null });
  checkRateLimitMock.mockResolvedValue({ allowed: true, remaining: 29 });
  // The locked section contains exactly the submitted id.
  queryRawMock.mockResolvedValue([{ id: "solo" }]);
  executeRawMock.mockResolvedValue(1);
});

describe("single-row batch is accepted (D1)", () => {
  it("persists a lone row's rank instead of 400ing it", async () => {
    const res = await POST(makeReq(loneRowBatch));

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ success: true, count: 1 });
    // It really wrote — not a no-op 200.
    expect(executeRawMock).toHaveBeenCalledTimes(1);
  });

  it("still locks the section and checks ownership for a 1-row batch", async () => {
    await POST(makeReq(loneRowBatch));

    expect(queryRawMock).toHaveBeenCalledTimes(1);
    const [strings, ...values] = queryRawMock.mock.calls[0];
    expect(strings).toHaveProperty("raw"); // tagged template, not Unsafe
    expect(values).toContain("u1");
    expect(values).toContain("FILMING");
    expect(values).toContain("cmp-solo");
  });

  it("accepts a 1-row batch for the uncategorised (null campaign) bucket too", async () => {
    const res = await POST(
      makeReq({ ...loneRowBatch, campaignId: null }),
    );
    expect(res.status).toBe(200);
  });
});

describe("everything else about the contract is unchanged", () => {
  it("still rejects an EMPTY batch", async () => {
    const res = await POST(
      makeReq({ phase: "FILMING", campaignId: "cmp-solo", sortOrders: [] }),
    );
    expect(res.status).toBe(400);
    expect(executeRawMock).not.toHaveBeenCalled();
  });

  it("still 403s a single id that is NOT in the claimed section", async () => {
    // Cross-section: the locked (FILMING, cmp-solo) section does not contain
    // the submitted id, so this is another section's row (or another user's).
    queryRawMock.mockResolvedValue([{ id: "someone-else" }]);

    const res = await POST(makeReq(loneRowBatch));

    expect(res.status).toBe(403);
    expect(executeRawMock).not.toHaveBeenCalled();
  });

  it("still 403s a MIXED batch that spans two sections", async () => {
    // The client claimed (FILMING, cmp-1) but one id lives elsewhere, so the
    // FOR UPDATE section query returns only the id that really belongs.
    queryRawMock.mockResolvedValue([{ id: "a" }]);

    const res = await POST(
      makeReq({
        phase: "FILMING",
        campaignId: "cmp-1",
        sortOrders: [
          { id: "a", sortOrder: 20_000 },
          { id: "other-section", sortOrder: 10_000 },
        ],
      }),
    );

    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({
      error: expect.stringMatching(/not in the claimed section/i),
    });
    expect(executeRawMock).not.toHaveBeenCalled();
  });

  it("still 409s a batch that does not cover the whole section", async () => {
    // Section really has two rows; the client submitted only one. Relaxing the
    // floor to 1 must NOT weaken this — an omitted row would keep a stale rank.
    queryRawMock.mockResolvedValue([{ id: "solo" }, { id: "sibling" }]);

    const res = await POST(makeReq(loneRowBatch));

    expect(res.status).toBe(409);
    expect(executeRawMock).not.toHaveBeenCalled();
  });

  it("still rejects duplicate ids and duplicate sortOrders", async () => {
    queryRawMock.mockResolvedValue([{ id: "a" }, { id: "b" }]);

    const dupeIds = await POST(
      makeReq({
        phase: "FILMING",
        campaignId: "cmp-1",
        sortOrders: [
          { id: "a", sortOrder: 20_000 },
          { id: "a", sortOrder: 10_000 },
        ],
      }),
    );
    expect(dupeIds.status).toBe(400);

    const dupeRanks = await POST(
      makeReq({
        phase: "FILMING",
        campaignId: "cmp-1",
        sortOrders: [
          { id: "a", sortOrder: 10_000 },
          { id: "b", sortOrder: 10_000 },
        ],
      }),
    );
    expect(dupeRanks.status).toBe(400);
    expect(executeRawMock).not.toHaveBeenCalled();
  });

  it("still requires a session — an unauthenticated 1-row batch never reaches the db", async () => {
    requireSessionMock.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });

    const res = await POST(makeReq(loneRowBatch));

    expect(res.status).toBe(401);
    expect(checkRateLimitMock).not.toHaveBeenCalled();
    expect(transactionMock).not.toHaveBeenCalled();
  });

  it("still rate-limits — a 1-row batch is not a bypass", async () => {
    checkRateLimitMock.mockResolvedValue({ allowed: false });

    const res = await POST(makeReq(loneRowBatch));

    expect(res.status).toBe(429);
    expect(transactionMock).not.toHaveBeenCalled();
  });

  it("still rejects an out-of-range sortOrder", async () => {
    const res = await POST(
      makeReq({
        phase: "FILMING",
        campaignId: "cmp-solo",
        sortOrders: [{ id: "solo", sortOrder: 0 }],
      }),
    );
    expect(res.status).toBe(400);
  });
});
