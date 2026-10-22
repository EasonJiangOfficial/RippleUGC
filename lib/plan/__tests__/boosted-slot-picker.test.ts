/**
 * lib/plan/boosted-slot-picker.ts — the one-time "you have free boosted
 * slots" offer.
 *
 * Covers the owner's three trigger cases via the ONE shared predicate
 * (`boostedCampaignEntitlement`): a legacy upgrade, a legacy trial grant, and
 * a new trial signup all resolve to "this account now has N > 0 included
 * slots", and this module does not care WHICH of the three produced that fact
 * — it only asks "has THIS count already been offered".
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const createNotificationMock = vi.fn();
vi.mock("@/lib/notification-service", () => ({
  createNotification: (...a: unknown[]) => createNotificationMock(...a),
}));

import {
  boostedSlotPickerDedupeKey,
  offerBoostedSlotPickerIfNewlyEntitled,
} from "@/lib/plan/boosted-slot-picker";

beforeEach(() => {
  vi.clearAllMocks();
  createNotificationMock.mockResolvedValue({ ok: true, notificationId: "n1" });
});


describe("⛔ no new entitlement, no offer", () => {
  it("LITE is never offered anything", async () => {
    await offerBoostedSlotPickerIfNewlyEntitled("u1", "LITE", true);
    expect(createNotificationMock).not.toHaveBeenCalled();
  });

  it("FREE is never offered anything", async () => {
    await offerBoostedSlotPickerIfNewlyEntitled("u1", "FREE", true);
    expect(createNotificationMock).not.toHaveBeenCalled();
  });

  it("ADMIN is never offered anything (it never buys partner campaigns)", async () => {
    await offerBoostedSlotPickerIfNewlyEntitled("u1", "ADMIN", true);
    expect(createNotificationMock).not.toHaveBeenCalled();
  });
});

describe("⛳⛳ idempotent — a repeat call for the SAME entitlement level is a no-op by construction", () => {
  it("the dedupeKey is identical across repeat calls at the same count", async () => {
    await offerBoostedSlotPickerIfNewlyEntitled("u1", "PRO", true);
    await offerBoostedSlotPickerIfNewlyEntitled("u1", "PRO", true);

    const keys = createNotificationMock.mock.calls.map((c) => c[0].dedupeKey);
    expect(keys[0]).toBe(keys[1]);
    // The actual "does not repeat" guarantee is the unique constraint on
    // Notification.dedupeKey (see createInAppNotification's P2002 catch,
    // lib/notification-service.ts) — this module writes the SAME key every
    // time the count is unchanged, which is what makes that guarantee apply.
  });

});

describe("⛔ never throws — a notification hiccup must not break plan status", () => {
  it("swallows a createNotification failure", async () => {
    createNotificationMock.mockRejectedValue(new Error("db down"));

    await expect(
      offerBoostedSlotPickerIfNewlyEntitled("u1", "PRO", true),
    ).resolves.toBeUndefined();
  });
});
