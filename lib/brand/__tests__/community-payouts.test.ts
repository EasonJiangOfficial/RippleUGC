/**
 * Unit tests for the COMMUNITY-LEADER payouts rollup
 * (`aggregateCommunityPayouts` in `lib/brand/overview.ts`) — the one money
 * figure the community lens surfaces, and only to the leader.
 *
 * Unlike the brand rollup (`aggregatePayouts`, keyed by `brandId`), the
 * community rollup sums Payment by `creatorId IN memberIds` (members earn FROM
 * brands; the community org never pays), windowed on `createdAt` (no pay
 * cycles in the community lens).
 *
 * Pinned invariants:
 *  - Empty memberIds → all zeros AND zero DB reads (cheap short-circuit; never
 *    issues a `creatorId IN []` query that would scan / return nothing).
 *  - paid = SENT|CONFIRMED; pending = PENDING|APPROVED; FAILED/REFUNDED count
 *    in neither; total = paid + pending. Money is summed in Prisma.Decimal and
 *    serialized to plain numbers via `toNum` at the boundary (no float drift).
 *  - The WHERE clause scopes to exactly the given member ids (security: a
 *    non-member's Payment must never be counted) and threads the window's
 *    optional gte/lte into `createdAt`.
 *  - A large memberIds list (stress) doesn't error.
 *
 * Only `@/lib/prisma` is mocked; the real Prisma.Decimal math and `toNum`
 * boundary run against the mocked rows.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { Prisma } from "@prisma/client";

const mockPrisma = vi.hoisted(() => ({
  payment: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { aggregateCommunityPayouts } from "@/lib/brand/overview";

/** Build a minimal Payment row (amount as Prisma.Decimal, as Prisma surfaces it). */
function pay(amount: number | string, status: string) {
  return { amount: new Prisma.Decimal(amount), status };
}

/** The `where` arg of the (single) payment.findMany call. */
function paymentWhere(): Record<string, any> {
  return mockPrisma.payment.findMany.mock.calls[0][0].where;
}

const MEMBERS = ["creator-a", "creator-b", "creator-c"];

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.payment.findMany.mockResolvedValue([]);
});

describe("aggregateCommunityPayouts · empty memberIds", () => {
  it("returns all zeros and makes NO prisma query", async () => {
    const result = await aggregateCommunityPayouts([], {});
    expect(result).toEqual({ total: 0, paid: 0, pending: 0 });
    expect(mockPrisma.payment.findMany).not.toHaveBeenCalled();
  });

  it("short-circuits even when a window is supplied", async () => {
    const result = await aggregateCommunityPayouts([], {
      gte: new Date("2026-01-01T00:00:00Z"),
      lte: new Date("2026-02-01T00:00:00Z"),
    });
    expect(result).toEqual({ total: 0, paid: 0, pending: 0 });
    expect(mockPrisma.payment.findMany).not.toHaveBeenCalled();
  });
});

describe("aggregateCommunityPayouts · status split", () => {
  it("counts SENT + CONFIRMED as paid", async () => {
    mockPrisma.payment.findMany.mockResolvedValue([
      pay(100, "SENT"),
      pay(50.5, "CONFIRMED"),
    ]);
    const result = await aggregateCommunityPayouts(MEMBERS, {});
    expect(result).toEqual({ total: 150.5, paid: 150.5, pending: 0 });
  });

  it("counts PENDING + APPROVED as pending", async () => {
    mockPrisma.payment.findMany.mockResolvedValue([
      pay(200, "PENDING"),
      pay(25.25, "APPROVED"),
    ]);
    const result = await aggregateCommunityPayouts(MEMBERS, {});
    expect(result).toEqual({ total: 225.25, paid: 0, pending: 225.25 });
  });

  it("excludes FAILED and REFUNDED from BOTH paid and pending", async () => {
    mockPrisma.payment.findMany.mockResolvedValue([
      pay(999, "FAILED"),
      pay(123, "REFUNDED"),
    ]);
    const result = await aggregateCommunityPayouts(MEMBERS, {});
    expect(result).toEqual({ total: 0, paid: 0, pending: 0 });
  });

  it("splits a mixed batch correctly and totals paid + pending only", async () => {
    mockPrisma.payment.findMany.mockResolvedValue([
      pay(100, "SENT"), // paid
      pay(50, "CONFIRMED"), // paid
      pay(40, "PENDING"), // pending
      pay(10, "APPROVED"), // pending
      pay(500, "FAILED"), // excluded
      pay(300, "REFUNDED"), // excluded
    ]);
    const result = await aggregateCommunityPayouts(MEMBERS, {});
    // paid = 150, pending = 50, total = 200 (FAILED/REFUNDED never enter).
    expect(result).toEqual({ total: 200, paid: 150, pending: 50 });
  });

  it("ignores any unknown status (counts in neither bucket)", async () => {
    mockPrisma.payment.findMany.mockResolvedValue([
      pay(100, "SENT"),
      pay(77, "PROCESSING"), // not a known bucket → excluded
    ]);
    const result = await aggregateCommunityPayouts(MEMBERS, {});
    expect(result).toEqual({ total: 100, paid: 100, pending: 0 });
  });
});

describe("aggregateCommunityPayouts · decimal money math (no float drift)", () => {
  it("sums cent-fraction amounts exactly via Prisma.Decimal", async () => {
    // Classic binary-float trap: 0.1 + 0.2 !== 0.3 in plain JS.
    mockPrisma.payment.findMany.mockResolvedValue([
      pay("0.10", "SENT"),
      pay("0.20", "SENT"),
    ]);
    const result = await aggregateCommunityPayouts(MEMBERS, {});
    expect(result.paid).toBe(0.3);
    expect(result.total).toBe(0.3);
  });

  it("output fields are plain numbers, never Prisma.Decimal", async () => {
    mockPrisma.payment.findMany.mockResolvedValue([
      pay(100, "SENT"),
      pay(40, "PENDING"),
    ]);
    const result = await aggregateCommunityPayouts(MEMBERS, {});
    // toNum collapses Decimal at the boundary — a raw Decimal would
    // JSON.stringify to a quoted string and break clients.
    expect(typeof result.total).toBe("number");
    expect(typeof result.paid).toBe("number");
    expect(typeof result.pending).toBe("number");
    expect(JSON.stringify(result)).toBe('{"total":140,"paid":100,"pending":40}');
  });
});

describe("aggregateCommunityPayouts · window threading", () => {
  it("passes gte AND lte into the createdAt filter", async () => {
    const gte = new Date("2026-05-01T00:00:00Z");
    const lte = new Date("2026-06-01T00:00:00Z");
    await aggregateCommunityPayouts(MEMBERS, { gte, lte });
    expect(paymentWhere().createdAt).toEqual({ gte, lte });
  });

  it("passes only gte when lte is absent (open-ended trailing window)", async () => {
    const gte = new Date("2026-05-01T00:00:00Z");
    await aggregateCommunityPayouts(MEMBERS, { gte });
    expect(paymentWhere().createdAt).toEqual({ gte });
  });

  it("passes only lte when gte is absent", async () => {
    const lte = new Date("2026-06-01T00:00:00Z");
    await aggregateCommunityPayouts(MEMBERS, { lte });
    expect(paymentWhere().createdAt).toEqual({ lte });
  });

  it("omits the createdAt filter entirely for an all-time window", async () => {
    await aggregateCommunityPayouts(MEMBERS, {});
    expect(paymentWhere().createdAt).toBeUndefined();
  });
});

describe("aggregateCommunityPayouts · creatorId scoping (security)", () => {
  it("scopes the query to EXACTLY the given member ids", async () => {
    await aggregateCommunityPayouts(MEMBERS, {});
    const where = paymentWhere();
    expect(where.creatorId).toEqual({ in: MEMBERS });
    // Community rollup is creator-keyed — it must NOT scope by brandId
    // (members earn from brands; the community org never pays).
    expect(where.brandId).toBeUndefined();
    expect(where.payCycleId).toBeUndefined();
  });

  it("copies memberIds into a fresh array (does not alias the caller's input)", async () => {
    await aggregateCommunityPayouts(MEMBERS, {});
    const passedIn = paymentWhere().creatorId.in;
    expect(passedIn).toEqual(MEMBERS);
    expect(passedIn).not.toBe(MEMBERS); // spread → new array
  });

  it("a non-member's Payment is never counted (the mock returns only scoped rows)", async () => {
    // The aggregator relies on the DB to filter by creatorId; this proves the
    // scope is in the WHERE clause, so a non-member row is never even fetched.
    await aggregateCommunityPayouts(["creator-a"], {});
    expect(paymentWhere().creatorId.in).toEqual(["creator-a"]);
    expect(paymentWhere().creatorId.in).not.toContain("creator-outsider");
  });
});

describe("aggregateCommunityPayouts · stress", () => {
  it("handles a 5000-member id list without error", async () => {
    const big = Array.from({ length: 5000 }, (_, i) => `creator-${i}`);
    mockPrisma.payment.findMany.mockResolvedValue([
      pay(10, "SENT"),
      pay(5, "PENDING"),
    ]);
    const result = await aggregateCommunityPayouts(big, {});
    expect(result).toEqual({ total: 15, paid: 10, pending: 5 });
    expect(paymentWhere().creatorId.in).toHaveLength(5000);
  });

  it("sums a large row set in Decimal without drift", async () => {
    // 1000 rows of $0.01 each = $10.00 exactly (float reduce would drift).
    const rows = Array.from({ length: 1000 }, () => pay("0.01", "SENT"));
    mockPrisma.payment.findMany.mockResolvedValue(rows);
    const result = await aggregateCommunityPayouts(MEMBERS, {});
    expect(result.paid).toBe(10);
    expect(result.total).toBe(10);
  });
});
