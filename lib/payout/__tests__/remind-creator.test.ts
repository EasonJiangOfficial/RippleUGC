/**
 * remindCreatorToAddPayoutInfo — the real "Remind creator" send.
 *
 * Edges the stub hid: no creator, already paid, double-click (dedupeKey).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  payment: { findFirst: vi.fn() },
  payCycleMaturityPayment: { findFirst: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

const mockNotify = vi.hoisted(() => vi.fn());
vi.mock("@/lib/notification-service", () => ({
  notifyPayoutInfoReminder: (...args: unknown[]) => mockNotify(...args),
}));

import {
  payoutInfoRemindDedupeKey,
  remindCreatorToAddPayoutInfo,
} from "@/lib/payout/remind-creator";

const PENDING = {
  id: "pay-1",
  creatorId: "cr-1",
  status: "PENDING",
  amount: { toNumber: () => 125.5 },
  currency: "USD",
  campaignId: "camp-1",
  brand: { name: "Acme" },
  creator: { id: "cr-1" },
};

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.payment.findFirst.mockResolvedValue(PENDING);
  mockNotify.mockResolvedValue({ ok: true, notificationId: "n1" });
});

describe("remindCreatorToAddPayoutInfo", () => {
  it("sends an in-app + email reminder for a pending payment with a live creator", async () => {
    const res = await remindCreatorToAddPayoutInfo({
      brandId: "brand-1",
      paymentId: "pay-1",
    });
    expect(res).toEqual({ ok: true, deduped: false, notificationId: "n1" });
    expect(mockNotify).toHaveBeenCalledWith({
      userId: "cr-1",
      brandName: "Acme",
      amount: 125.5,
      currency: "USD",
      linkUrl: "/campaigns/camp-1",
      dedupeKey: payoutInfoRemindDedupeKey("PAYMENT", "pay-1"),
    });
  });

  it("NO_CREATOR — detached / deleted creator is refused and notifies nobody", async () => {
    mockPrisma.payment.findFirst.mockResolvedValue({
      ...PENDING,
      creatorId: null,
      creator: null,
    });
    const res = await remindCreatorToAddPayoutInfo({
      brandId: "brand-1",
      paymentId: "pay-1",
    });
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error("unreachable");
    expect(res.reason).toBe("NO_CREATOR");
    expect(res.status).toBe(409);
    expect(mockNotify).not.toHaveBeenCalled();
  });

  it("ALREADY_PAID — SENT and CONFIRMED are refused and notify nobody", async () => {
    for (const status of ["SENT", "CONFIRMED"] as const) {
      mockNotify.mockClear();
      mockPrisma.payment.findFirst.mockResolvedValue({ ...PENDING, status });
      const res = await remindCreatorToAddPayoutInfo({
        brandId: "brand-1",
        paymentId: "pay-1",
      });
      expect(res.ok, status).toBe(false);
      if (res.ok) throw new Error("unreachable");
      expect(res.reason).toBe("ALREADY_PAID");
      expect(mockNotify).not.toHaveBeenCalled();
    }
  });

  it("double-click — a deduped notify is still ok:true and does not look like a failure", async () => {
    mockNotify.mockResolvedValue({ ok: true, deduped: true });
    const first = await remindCreatorToAddPayoutInfo({
      brandId: "brand-1",
      paymentId: "pay-1",
    });
    const second = await remindCreatorToAddPayoutInfo({
      brandId: "brand-1",
      paymentId: "pay-1",
    });
    expect(first).toEqual({ ok: true, deduped: true, notificationId: undefined });
    expect(second).toEqual({ ok: true, deduped: true, notificationId: undefined });
    expect(mockNotify).toHaveBeenCalledTimes(2);
    expect(mockNotify.mock.calls[0]![0].dedupeKey).toBe(
      payoutInfoRemindDedupeKey("PAYMENT", "pay-1"),
    );
  });

  it("NOT_FOUND when the payment is not this brand's", async () => {
    mockPrisma.payment.findFirst.mockResolvedValue(null);
    const res = await remindCreatorToAddPayoutInfo({
      brandId: "brand-1",
      paymentId: "pay-missing",
    });
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error("unreachable");
    expect(res.reason).toBe("NOT_FOUND");
    expect(mockNotify).not.toHaveBeenCalled();
  });
});
