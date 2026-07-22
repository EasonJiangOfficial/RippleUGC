/**
 * previewWiseEligibilitySplit (Codex F1/F8) — the pre-close Wise-eligible split the
 * close-confirm modal shows. Negative-heavy: non-WISE methods, missing Wise email,
 * missing payout info, detached rows, self-payment leaks, and zero-pay entries must
 * NOT count toward the Wise-eligible total; a missing cycle throws (→ 404 at the
 * route). Asserts the exact cents math, not just "it returned something".
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  payCycle: { findUnique: vi.fn() },
  creatorPayoutInfo: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

// decrypt is identity so `details` can be plain JSON in the fixtures.
vi.mock("@/lib/encrypt", () => ({ decrypt: (s: string) => s }));

import {
  previewWiseEligibilitySplit,
  parseWiseEmail,
  wiseEligibleSetDigest,
  computeWiseBalanceState,
} from "@/lib/payout/wise-eligibility";

interface EntrySpec {
  creatorId: string | null;
  totalPay: number;
}
interface InfoSpec {
  creatorId: string;
  method: string;
  wiseEmail?: string;
}

function wire(entries: EntrySpec[], infos: InfoSpec[]) {
  mockPrisma.payCycle.findUnique.mockResolvedValue({
    id: "cycle-1",
    entries: entries.map((e) => ({ creatorId: e.creatorId, totalPay: e.totalPay })),
  });
  mockPrisma.creatorPayoutInfo.findMany.mockResolvedValue(
    infos.map((i) => ({
      creatorId: i.creatorId,
      method: i.method,
      details: JSON.stringify(i.wiseEmail ? { wiseEmail: i.wiseEmail } : {}),
    })),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("parseWiseEmail", () => {
  it("extracts a trimmed wiseEmail", () => {
    expect(parseWiseEmail(JSON.stringify({ wiseEmail: "  a@w.com " }))).toBe(
      "a@w.com",
    );
  });
  it("returns undefined for an absent/empty email or corrupt blob", () => {
    expect(parseWiseEmail(JSON.stringify({}))).toBeUndefined();
    expect(parseWiseEmail(JSON.stringify({ wiseEmail: "   " }))).toBeUndefined();
    expect(parseWiseEmail("not json")).toBeUndefined();
  });
});

describe("previewWiseEligibilitySplit", () => {
  it("throws 'Pay cycle not found' when the cycle is gone (→ 404 at the route)", async () => {
    mockPrisma.payCycle.findUnique.mockResolvedValue(null);
    await expect(
      previewWiseEligibilitySplit("brand-1", "gone"),
    ).rejects.toThrow("Pay cycle not found");
  });

  it("counts ONLY WISE-with-email creators toward the eligible total", async () => {
    wire(
      [
        { creatorId: "c1", totalPay: 40 }, // WISE + email → eligible
        { creatorId: "c2", totalPay: 20 }, // WISE + email → eligible
        { creatorId: "c3", totalPay: 15 }, // PAYPAL → ineligible
        { creatorId: "c4", totalPay: 30 }, // WISE, no email → ineligible
        { creatorId: "c5", totalPay: 10 }, // no payout info at all → ineligible
      ],
      [
        { creatorId: "c1", method: "WISE", wiseEmail: "c1@w.com" },
        { creatorId: "c2", method: "WISE", wiseEmail: "c2@w.com" },
        { creatorId: "c3", method: "PAYPAL", wiseEmail: "c3@w.com" },
        { creatorId: "c4", method: "WISE" /* no email */ },
        // c5 intentionally has no info row.
      ],
    );

    const split = await previewWiseEligibilitySplit("brand-1", "cycle-1");

    // 40.00 + 20.00 = $60.00 → 6000 cents; c3/c4/c5 fall to the manual lane.
    // I-2: the eligible creator IDs are returned so the close can FREEZE that exact set.
    expect(split).toEqual({
      wiseEligibleTotalCents: 6_000,
      eligibleCount: 2,
      ineligibleCount: 3,
      eligibleCreatorIds: ["c1", "c2"],
      // K-3: the SET digest binds {c1:4000, c2:2000} exactly.
      digest: wiseEligibleSetDigest([
        { creatorId: "c1", amountCents: 4_000 },
        { creatorId: "c2", amountCents: 2_000 },
      ]),
    });
  });

  it("skips detached rows, self-payment leaks, and zero-pay entries (neither count)", async () => {
    wire(
      [
        { creatorId: null, totalPay: 99 }, // detached → skipped
        { creatorId: "brand-1", totalPay: 99 }, // self-payment leak → skipped
        { creatorId: "c1", totalPay: 0 }, // zero pay → skipped
        { creatorId: "c2", totalPay: 25 }, // WISE + email → the only eligible
      ],
      [
        { creatorId: "c1", method: "WISE", wiseEmail: "c1@w.com" },
        { creatorId: "c2", method: "WISE", wiseEmail: "c2@w.com" },
      ],
    );

    const split = await previewWiseEligibilitySplit("brand-1", "cycle-1");

    expect(split).toEqual({
      wiseEligibleTotalCents: 2_500,
      eligibleCount: 1,
      ineligibleCount: 0,
      eligibleCreatorIds: ["c2"],
      digest: wiseEligibleSetDigest([{ creatorId: "c2", amountCents: 2_500 }]),
    });
  });

  it("all-ineligible cycle → zero eligible total, everyone remains for manual", async () => {
    wire(
      [
        { creatorId: "c1", totalPay: 10 },
        { creatorId: "c2", totalPay: 20 },
      ],
      [
        { creatorId: "c1", method: "PAYPAL" },
        { creatorId: "c2", method: "GUSTO" },
      ],
    );

    const split = await previewWiseEligibilitySplit("brand-1", "cycle-1");

    expect(split).toEqual({
      wiseEligibleTotalCents: 0,
      eligibleCount: 0,
      ineligibleCount: 2,
      eligibleCreatorIds: [],
      digest: wiseEligibleSetDigest([]),
    });
  });

  it("no payable entries → zero split without querying payout infos", async () => {
    wire([{ creatorId: null, totalPay: 50 }], []);

    const split = await previewWiseEligibilitySplit("brand-1", "cycle-1");

    expect(split).toEqual({
      wiseEligibleTotalCents: 0,
      eligibleCount: 0,
      ineligibleCount: 0,
      eligibleCreatorIds: [],
      digest: wiseEligibleSetDigest([]),
    });
    expect(mockPrisma.creatorPayoutInfo.findMany).not.toHaveBeenCalled();
  });
});

describe("computeWiseBalanceState — Phase C (gap G3) balance observation", () => {
  it("sufficient: balance strictly exceeds the eligible total", () => {
    expect(computeWiseBalanceState(10_000, 6_000)).toBe("sufficient");
  });

  it("exact-boundary: equal cents is sufficient (>=, matching the batch's own pre-flight)", () => {
    expect(computeWiseBalanceState(6_000, 6_000)).toBe("sufficient");
  });

  it("insufficient: balance below the eligible total", () => {
    expect(computeWiseBalanceState(5_999, 6_000)).toBe("insufficient");
  });

  it("zero eligible total: any non-negative balance (including zero) is sufficient", () => {
    expect(computeWiseBalanceState(0, 0)).toBe("sufficient");
    expect(computeWiseBalanceState(500, 0)).toBe("sufficient");
  });

  it("null balance (fetch failed) → unknown, never a guess", () => {
    expect(computeWiseBalanceState(null, 6_000)).toBe("unknown");
    // Even when the eligible total is 0 — null still means "we don't know",
    // not "there's nothing to check".
    expect(computeWiseBalanceState(null, 0)).toBe("unknown");
  });

  it("NaN balance is guarded → unknown (never coerced into a false 'insufficient')", () => {
    expect(computeWiseBalanceState(NaN, 6_000)).toBe("unknown");
  });

  it("non-finite (Infinity) balance is guarded → unknown", () => {
    expect(computeWiseBalanceState(Infinity, 6_000)).toBe("unknown");
  });

  it("negative balance is guarded → unknown (a corrupt/unexpected figure, never trusted)", () => {
    expect(computeWiseBalanceState(-100, 6_000)).toBe("unknown");
  });

  it("negative or non-finite eligible total is guarded → unknown (defensive; should never occur in practice)", () => {
    expect(computeWiseBalanceState(10_000, -1)).toBe("unknown");
    expect(computeWiseBalanceState(10_000, NaN)).toBe("unknown");
  });
});

describe("wiseEligibleSetDigest — K-3 set + cents binding", () => {
  it("is ORDER-INDEPENDENT (same set, different input order → same digest)", () => {
    const a = wiseEligibleSetDigest([
      { creatorId: "c1", amountCents: 4_000 },
      { creatorId: "c2", amountCents: 2_000 },
    ]);
    const b = wiseEligibleSetDigest([
      { creatorId: "c2", amountCents: 2_000 },
      { creatorId: "c1", amountCents: 4_000 },
    ]);
    expect(a).toBe(b);
  });

  it("an equal-total creator SWAP changes the digest (binds the SET, not just the total)", () => {
    // {c1:4000,c2:2000} vs {c1:5000,c2:1000} — SAME total (6000), DIFFERENT set.
    const original = wiseEligibleSetDigest([
      { creatorId: "c1", amountCents: 4_000 },
      { creatorId: "c2", amountCents: 2_000 },
    ]);
    const swapped = wiseEligibleSetDigest([
      { creatorId: "c1", amountCents: 5_000 },
      { creatorId: "c2", amountCents: 1_000 },
    ]);
    expect(original).not.toBe(swapped);
  });

  it("a +1¢ per-creator change changes the digest", () => {
    const base = wiseEligibleSetDigest([{ creatorId: "c1", amountCents: 4_000 }]);
    const inflated = wiseEligibleSetDigest([{ creatorId: "c1", amountCents: 4_001 }]);
    expect(base).not.toBe(inflated);
  });

  it("a DIFFERENT creator membership (add/remove) changes the digest", () => {
    const two = wiseEligibleSetDigest([
      { creatorId: "c1", amountCents: 4_000 },
      { creatorId: "c2", amountCents: 2_000 },
    ]);
    const three = wiseEligibleSetDigest([
      { creatorId: "c1", amountCents: 4_000 },
      { creatorId: "c2", amountCents: 2_000 },
      { creatorId: "c3", amountCents: 0 },
    ]);
    expect(two).not.toBe(three);
  });
});
