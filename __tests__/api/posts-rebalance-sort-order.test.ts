/**
 * Tests for POST /api/posts/rebalance-sort-order — guards against the
 * `$queryRawUnsafe` regression where the `$N::"CreativePhase"` parameter
 * cast silently failed at runtime, aborting every rebalance transaction.
 *
 * The route now uses Prisma's tagged-template `$queryRaw`. This test
 * verifies the handler calls the correct API and a happy-path batch
 * resolves to a 200 without throwing.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// ─── Mocks ──────────────────────────────────────────────────────────────────

const requireSessionMock = vi.fn();
const checkRateLimitMock = vi.fn();
const queryRawMock = vi.fn();
const queryRawUnsafeMock = vi.fn();
const executeRawMock = vi.fn();
const transactionMock = vi.fn();

vi.mock("@/lib/session", () => ({
  requireSession: () => requireSessionMock(),
}));

vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: (...args: unknown[]) => checkRateLimitMock(...args),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    $transaction: (cb: (tx: unknown) => Promise<unknown>) =>
      transactionMock(cb),
  },
}));

// Import AFTER mocks are wired so the route picks them up.
import { POST } from "@/app/api/posts/rebalance-sort-order/route";

function makeRequest(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/posts/rebalance-sort-order", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  requireSessionMock.mockResolvedValue({ userId: "user-1", error: null });
  checkRateLimitMock.mockResolvedValue({ allowed: true });

  // Default: section in DB matches the submitted batch exactly.
  queryRawMock.mockResolvedValue([{ id: "a" }, { id: "b" }]);
  queryRawUnsafeMock.mockImplementation(() => {
    // The old (broken) path. If the route falls back to this, fail loudly.
    throw new Error(
      "Route still calls $queryRawUnsafe — the enum-cast bug regressed",
    );
  });
  executeRawMock.mockResolvedValue(2);

  // Stand-in tx that records calls without touching a real db.
  transactionMock.mockImplementation(async (cb: (tx: unknown) => unknown) => {
    const tx = {
      $queryRaw: (strings: TemplateStringsArray, ...values: unknown[]) =>
        queryRawMock(strings, ...values),
      $queryRawUnsafe: (...args: unknown[]) => queryRawUnsafeMock(...args),
      // Fix #11: the per-row `scheduledPost.update` loop was collapsed into
      // a single `$executeRaw` UPDATE ... FROM (VALUES ...) round-trip.
      $executeRaw: (...args: unknown[]) => executeRawMock(...args),
    };
    return cb(tx);
  });
});

describe("POST /api/posts/rebalance-sort-order — uses $queryRaw, not $queryRawUnsafe", () => {
  it("happy path resolves 200 without throwing the enum-cast SQL error", async () => {
    const res = await POST(
      makeRequest({
        phase: "FILMING",
        campaignId: "cmp-1",
        sortOrders: [
          { id: "a", sortOrder: 20_000 },
          { id: "b", sortOrder: 10_000 },
        ],
      }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ success: true, count: 2 });

    // Critical: the handler must use the tagged-template `$queryRaw`,
    // not `$queryRawUnsafe`. The mock for the unsafe variant throws
    // — if the route still uses it, the response would be 500.
    expect(queryRawMock).toHaveBeenCalledTimes(1);
    expect(queryRawUnsafeMock).not.toHaveBeenCalled();
    // Fix #11: ONE $executeRaw round-trip updates every row in the batch —
    // not a per-row update loop.
    expect(executeRawMock).toHaveBeenCalledTimes(1);
  });

  it("passes phase, userId, and campaignId as tagged-template params (not string interpolation)", async () => {
    await POST(
      makeRequest({
        phase: "EDITING",
        campaignId: null,
        sortOrders: [
          { id: "a", sortOrder: 20_000 },
          { id: "b", sortOrder: 10_000 },
        ],
      }),
    );

    expect(queryRawMock).toHaveBeenCalledTimes(1);
    const [strings, ...values] = queryRawMock.mock.calls[0];
    // Tagged-template strings array has a `.raw` property and is frozen.
    expect(Array.isArray(strings)).toBe(true);
    expect(strings).toHaveProperty("raw");
    // Values include userId, phase, campaignId — exact order from the
    // route. We don't pin index because the SQL fragment may shift,
    // but all three must appear in the parameter array.
    expect(values).toContain("user-1");
    expect(values).toContain("EDITING");
    expect(values).toContain(null);
  });

  it("propagates a 500 if the underlying $queryRaw throws (no silent swallow)", async () => {
    queryRawMock.mockRejectedValueOnce(new Error("simulated db failure"));
    const res = await POST(
      makeRequest({
        phase: "FILMING",
        campaignId: "cmp-1",
        sortOrders: [
          { id: "a", sortOrder: 20_000 },
          { id: "b", sortOrder: 10_000 },
        ],
      }),
    );
    expect(res.status).toBe(500);
  });
});
