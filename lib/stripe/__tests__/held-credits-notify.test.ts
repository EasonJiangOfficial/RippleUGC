import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  creditAccount: { findUnique: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));

const notify = vi.hoisted(() => ({
  createNotification: vi.fn(async (_input: { body: string }) => ({ ok: true })),
}));
vi.mock("@/lib/notification-service", () => notify);

import { notifyHeldCreditsOnUnmeteredPlan } from "../held-credits-notify";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("notifyHeldCreditsOnUnmeteredPlan", () => {
  it("tells the creator when a leftover balance is stranded", async () => {
    db.creditAccount.findUnique.mockResolvedValue({
      balanceCredits: { toNumber: () => 12 },
    });

    await notifyHeldCreditsOnUnmeteredPlan("u1", "LITE", "sub_1");

    expect(notify.createNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "u1",
        type: "CREDITS_HELD",
        dedupeKey: "credits-held-unmetered:u1:LITE:sub_1",
        // SPEC CHANGED 2026-10-23: held credits are purchased credits that
        // work again on Pro or Max, so the link is Billing, not /credits.
        linkUrl: "/billing",
      }),
    );
    expect(notify.createNotification.mock.calls[0][0].body).toBe(
      "12 credits stay on your account. They work again on Pro or Max.",
    );
  });

  it("reads as one credit in the singular", async () => {
    db.creditAccount.findUnique.mockResolvedValue({
      balanceCredits: { toNumber: () => 1 },
    });

    await notifyHeldCreditsOnUnmeteredPlan("u1", "LITE", "sub_1");
    expect(notify.createNotification.mock.calls[0][0].body).toBe(
      "1 credit stays on your account. It works again on Pro or Max.",
    );
  });

  it("stays quiet when there is nothing to hold", async () => {
    db.creditAccount.findUnique.mockResolvedValue({
      balanceCredits: { toNumber: () => 0 },
    });

    await notifyHeldCreditsOnUnmeteredPlan("u1", "FREE", "sub_1");
    expect(notify.createNotification).not.toHaveBeenCalled();
  });
});
