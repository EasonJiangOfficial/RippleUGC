/**
 * lib/payout/creator-payout-methods — "which destinations can THIS brand pay?"
 *
 * The predicate exists because the answer has TWO sources and the old inline
 * version only knew one of them. Judging a brand purely by its own CONNECTED
 * `PaymentIntegration` rows is right for an ordinary brand and exactly backwards
 * for an escrow brand, which connects nothing and is paid out of Ripple's own
 * Wise/PayPal accounts by lib/escrow/disburse.ts.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  user: { findUnique: vi.fn() },
  paymentIntegration: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import {
  resolveBrandAcceptedPayoutMethods,
  brandAcceptsPayoutMethod,
} from "@/lib/payout/creator-payout-methods";

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.user.findUnique.mockResolvedValue({ escrowEnabled: false });
  mockPrisma.paymentIntegration.findMany.mockResolvedValue([]);
});

describe("BRAND_CREDENTIAL lane (ordinary brand)", () => {
  it("reports exactly the providers the brand has CONNECTED", async () => {
    mockPrisma.paymentIntegration.findMany.mockResolvedValue([
      { provider: "WISE" },
      { provider: "PAYPAL" },
    ]);

    const result = await resolveBrandAcceptedPayoutMethods("brand-1");

    expect(result.lane).toBe("BRAND_CREDENTIAL");
    expect(result.methods.sort()).toEqual(["PAYPAL", "WISE"]);
  });

  it("only counts CONNECTED rows for the two payout providers", async () => {
    await resolveBrandAcceptedPayoutMethods("brand-1");

    expect(mockPrisma.paymentIntegration.findMany).toHaveBeenCalledWith({
      where: { brandId: "brand-1", status: "CONNECTED", provider: { in: ["PAYPAL", "WISE"] } },
      select: { provider: true },
    });
  });

  it("a brand with nothing connected accepts nothing", async () => {
    const result = await resolveBrandAcceptedPayoutMethods("brand-1");
    expect(result.methods).toEqual([]);
  });

  it("de-duplicates repeated providers", async () => {
    mockPrisma.paymentIntegration.findMany.mockResolvedValue([
      { provider: "WISE" },
      { provider: "WISE" },
    ]);
    const result = await resolveBrandAcceptedPayoutMethods("brand-1");
    expect(result.methods).toEqual(["WISE"]);
  });

  it("an unknown brand id accepts nothing rather than throwing", async () => {
    mockPrisma.user.findUnique.mockResolvedValue(null);
    const result = await resolveBrandAcceptedPayoutMethods("nope");
    expect(result).toEqual({ lane: "BRAND_CREDENTIAL", methods: [] });
  });
});

describe("ESCROW_PLATFORM lane", () => {
  it("accepts both rails Ripple can dispatch, with zero integrations", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ escrowEnabled: true });
    mockPrisma.paymentIntegration.findMany.mockResolvedValue([]);

    const result = await resolveBrandAcceptedPayoutMethods("brand-1");

    expect(result).toEqual({ lane: "ESCROW_PLATFORM", methods: ["PAYPAL", "WISE"] });
  });

  it("short-circuits — an escrow brand's own integrations are never consulted", async () => {
    // Its cycles are disbursed from PLATFORM credentials, so a lingering legacy
    // PaymentIntegration row must not narrow (or widen) the answer.
    mockPrisma.user.findUnique.mockResolvedValue({ escrowEnabled: true });

    await resolveBrandAcceptedPayoutMethods("brand-1");

    expect(mockPrisma.paymentIntegration.findMany).not.toHaveBeenCalled();
  });

  it("returns a fresh array each call — callers must not mutate a shared constant", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ escrowEnabled: true });

    const a = await resolveBrandAcceptedPayoutMethods("brand-1");
    a.methods.pop();
    const b = await resolveBrandAcceptedPayoutMethods("brand-1");

    expect(b.methods).toEqual(["PAYPAL", "WISE"]);
  });
});

describe("brandAcceptsPayoutMethod — the write-path gate", () => {
  it("false for a rail the brand cannot pay", async () => {
    mockPrisma.paymentIntegration.findMany.mockResolvedValue([{ provider: "WISE" }]);
    await expect(brandAcceptsPayoutMethod("brand-1", "PAYPAL")).resolves.toBe(false);
  });

  it("true for a rail the brand has connected", async () => {
    mockPrisma.paymentIntegration.findMany.mockResolvedValue([{ provider: "WISE" }]);
    await expect(brandAcceptsPayoutMethod("brand-1", "WISE")).resolves.toBe(true);
  });

  it("true for PayPal on an escrow brand — the case that makes 'just remove PayPal' wrong", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ escrowEnabled: true });
    await expect(brandAcceptsPayoutMethod("brand-1", "PAYPAL")).resolves.toBe(true);
  });
});
