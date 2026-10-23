/**
 * Tests for referral conversion eligibility.
 *
 * The trial half of the rule (a $0 trial invoice never reaches this function)
 * lives in app/api/stripe/__tests__/webhook-referral-conversion.test.ts —
 * this file pins the attribution-state half.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockFindUnique = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: { referralAttribution: { findUnique: mockFindUnique } },
}));

import { isFirstPaidInvoiceForUser } from "@/lib/referral/conversion";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("isFirstPaidInvoiceForUser", () => {
  it("is true for a SIGNED_UP non-self attribution", async () => {
    mockFindUnique.mockResolvedValue({
      status: "SIGNED_UP",
      isSelfReferral: false,
    });
    await expect(isFirstPaidInvoiceForUser("u1")).resolves.toBe(true);
  });

  it("is false when the user has no attribution", async () => {
    mockFindUnique.mockResolvedValue(null);
    await expect(isFirstPaidInvoiceForUser("u1")).resolves.toBe(false);
  });

  // Renewals must not pay a second commission: once CONVERTED, every later
  // invoice.paid for the same subscription is a repeat charge, not a new sale.
  it.each(["CLICKED", "CONVERTED", "REVERSED", "INVALID"])(
    "is false for status %s",
    async (status) => {
      mockFindUnique.mockResolvedValue({ status, isSelfReferral: false });
      await expect(isFirstPaidInvoiceForUser("u1")).resolves.toBe(false);
    },
  );

  it("is false for a self-referral even when SIGNED_UP", async () => {
    mockFindUnique.mockResolvedValue({
      status: "SIGNED_UP",
      isSelfReferral: true,
    });
    await expect(isFirstPaidInvoiceForUser("u1")).resolves.toBe(false);
  });
});
