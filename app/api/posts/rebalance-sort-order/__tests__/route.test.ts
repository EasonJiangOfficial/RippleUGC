/**
 * Fix #11: the rebalance transaction had no explicit tx budget (inheriting
 * Prisma's 5s interactive-transaction default) and updated up to 500 rows
 * one-at-a-time inside a single `SELECT ... FOR UPDATE` lock. These tests
 * pin the fix: an explicit { timeout, maxWait } wide enough for a 500-row
 * batch, the per-row loop collapsed into ONE $executeRaw round-trip, and a
 * P2028 tx-timeout mapped to a retryable 409 instead of a bare 500.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const requireSessionMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({
  requireSession: () => requireSessionMock(),
}));

vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: async () => ({
    allowed: true,
    remaining: 29,
    retryAfterSec: 0,
  }),
}));

const queryRawMock = vi.hoisted(() => vi.fn());
const executeRawMock = vi.hoisted(() => vi.fn());
const txMock = vi.hoisted(() => ({
  $queryRaw: queryRawMock,
  $executeRaw: executeRawMock,
}));
const transactionMock = vi.hoisted(() =>
  vi.fn(
    async (
      fn: (tx: typeof txMock) => Promise<unknown>,
      ..._rest: unknown[]
    ) => fn(txMock),
  ),
);
vi.mock("@/lib/prisma", () => ({
  prisma: {
    // Forward BOTH args (callback + options) so tests can assert on the tx
    // budget the route passes.
    $transaction: (
      fn: (tx: typeof txMock) => Promise<unknown>,
      opts?: unknown,
    ) => transactionMock(fn, opts),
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

const validBody = {
  phase: "FILMING",
  campaignId: "cmp-1",
  sortOrders: [
    { id: "a", sortOrder: 20_000 },
    { id: "b", sortOrder: 10_000 },
  ],
};

beforeEach(() => {
  vi.clearAllMocks();
  requireSessionMock.mockResolvedValue({ userId: "u1", error: null });
  // The locked section contains exactly the submitted ids — happy path.
  queryRawMock.mockResolvedValue([{ id: "a" }, { id: "b" }]);
  executeRawMock.mockResolvedValue(2);
});

describe("POST /api/posts/rebalance-sort-order — tx budget + batching (fix #11)", () => {
  it("passes an explicit { timeout, maxWait } to $transaction, wider than Prisma's 5s default", async () => {
    const res = await POST(makeReq(validBody));
    expect(res.status).toBe(200);
    expect(transactionMock).toHaveBeenCalledTimes(1);
    const opts = transactionMock.mock.calls[0]![1] as
      | { timeout?: number; maxWait?: number }
      | undefined;
    expect(opts).toBeDefined();
    expect(opts!.timeout).toBeGreaterThan(5_000);
    expect(typeof opts!.maxWait).toBe("number");
  });

  it("collapses the per-row update loop into ONE $executeRaw round-trip, not N sequential updates", async () => {
    const manyRows = Array.from({ length: 50 }, (_, i) => ({
      id: `r${i}`,
      sortOrder: (i + 1) * 1000,
    }));
    queryRawMock.mockResolvedValue(manyRows.map((r) => ({ id: r.id })));

    const res = await POST(
      makeReq({ phase: "FILMING", campaignId: "cmp-1", sortOrders: manyRows }),
    );

    expect(res.status).toBe(200);
    // Exactly one $executeRaw call regardless of batch size — the whole
    // point of the fix is collapsing N round-trips into 1.
    expect(executeRawMock).toHaveBeenCalledTimes(1);
  });

  it("maps a P2028 (interactive-transaction timeout) to a retryable 409, never a bare 500", async () => {
    const { Prisma } = await import("@prisma/client");
    transactionMock.mockImplementationOnce(async () => {
      throw new Prisma.PrismaClientKnownRequestError(
        "Transaction API error: Transaction already closed (timeout)",
        { code: "P2028", clientVersion: "6.19.3" },
      );
    });

    const res = await POST(makeReq(validBody));

    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toMatch(/timed out/i);
  });

  it("still returns 500 for a non-P2028, non-ownership tx failure", async () => {
    transactionMock.mockImplementationOnce(async () => {
      throw new Error("db exploded");
    });

    const res = await POST(makeReq(validBody));

    expect(res.status).toBe(500);
  });

  it("still 403s when a submitted id is outside the locked section (unrelated to the tx-budget fix)", async () => {
    queryRawMock.mockResolvedValue([{ id: "a" }]); // "b" missing from section

    const res = await POST(makeReq(validBody));

    expect(res.status).toBe(403);
    expect(executeRawMock).not.toHaveBeenCalled();
  });
});
