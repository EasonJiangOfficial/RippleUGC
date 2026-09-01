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

describe("⛳ the three trigger cases, one predicate", () => {
  it("a legacy user who UPGRADES to PRO is offered 1", async () => {
    await offerBoostedSlotPickerIfNewlyEntitled("u1", "PRO", true);

    expect(createNotificationMock).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "u1",
        dedupeKey: boostedSlotPickerDedupeKey("u1", 1),
        linkUrl: "/campaigns/boosted-picker",
      }),
    );
  });

  it("a legacy user who UPGRADES to MAX is offered its THREE included slots", async () => {
    // ⬅️ 2026-08-31: MAX's inclusion stopped being `Infinity` and became a
    // plain 3 (owner: *"3 boosted ugc deals are included in the
    // subscription"*). Only its CEILING is unbounded, and the picker offers
    // FREE slots, so it counts the inclusion.
    await offerBoostedSlotPickerIfNewlyEntitled("u1", "MAX", true);

    expect(createNotificationMock).toHaveBeenCalledWith(
      expect.objectContaining({ dedupeKey: boostedSlotPickerDedupeKey("u1", 3) }),
    );
    const call = createNotificationMock.mock.calls[0][0];
    expect(call.title).toContain("3");
    // The `Infinity`-never-reaches-copy rule still holds on every tier.
    expect(`${call.title}${call.body}`).not.toContain("Infinity");
  });

  it("a legacy user moved onto TRIAL (creditMetered: false) is offered exactly 1, never MAX's unlimited", async () => {
    await offerBoostedSlotPickerIfNewlyEntitled("u1", "MAX", false);

    expect(createNotificationMock).toHaveBeenCalledWith(
      expect.objectContaining({ dedupeKey: boostedSlotPickerDedupeKey("u1", 1) }),
    );
    expect(createNotificationMock.mock.calls[0][0].title).toContain("1");
  });

  it("a brand-new user starting TRIAL is offered exactly 1, the same as a legacy trial grant", async () => {
    await offerBoostedSlotPickerIfNewlyEntitled("new-user", "MAX", false);

    expect(createNotificationMock).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "new-user", dedupeKey: boostedSlotPickerDedupeKey("new-user", 1) }),
    );
  });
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

  it("a LATER entitlement increase (PRO's 1 -> MAX's 3) is a DIFFERENT key, so it IS offered again", async () => {
    await offerBoostedSlotPickerIfNewlyEntitled("u1", "PRO", true);
    await offerBoostedSlotPickerIfNewlyEntitled("u1", "MAX", true);

    const keys = createNotificationMock.mock.calls.map((c) => c[0].dedupeKey);
    expect(keys[0]).not.toBe(keys[1]);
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
