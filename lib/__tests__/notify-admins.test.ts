/**
 * Tests for lib/notify-admins.ts — the in-app admin fan-out.
 *
 * The load-bearing fix (Inc 9, Codex MED): Notification.dedupeKey is GLOBALLY
 * @unique, so fanning ONE shared dedupeKey to N admins let only the FIRST
 * admin's row insert — every other admin collided on P2002 and was silently
 * dropped. The key must be scoped PER recipient so all admins are notified,
 * while a re-fire of the same event still no-ops per admin.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const findManyMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: { user: { findMany: (...a: unknown[]) => findManyMock(...a) } },
}));

const createNotificationMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/notification-service", () => ({
  createNotification: (...a: unknown[]) => createNotificationMock(...a),
}));

import { notifyAdminsInApp } from "@/lib/notify-admins";

beforeEach(() => {
  vi.clearAllMocks();
  findManyMock.mockResolvedValue([{ id: "admin-1" }, { id: "admin-2" }]);
  createNotificationMock.mockResolvedValue({ ok: true });
});

describe("notifyAdminsInApp — per-recipient dedupe fan-out", () => {
  it("notifies EVERY admin, scoping the dedupeKey to each admin id", async () => {
    await notifyAdminsInApp({
      type: "ULTRA_LEGACY_SUB_CANCEL_FAILED",
      title: "cancel failed",
      body: "manual cleanup needed",
      dedupeKey: "ultra-legacy-cancel-u-creator",
    });

    expect(createNotificationMock).toHaveBeenCalledTimes(2);
    const keys = createNotificationMock.mock.calls.map(
      (c) => (c[0] as { userId: string; dedupeKey?: string }),
    );
    // Both admins get a row, each with a DISTINCT per-recipient key.
    expect(keys).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          userId: "admin-1",
          dedupeKey: "ultra-legacy-cancel-u-creator:admin-1",
        }),
        expect.objectContaining({
          userId: "admin-2",
          dedupeKey: "ultra-legacy-cancel-u-creator:admin-2",
        }),
      ]),
    );
    // The two keys must differ — that is the whole point of the fix.
    expect(keys[0].dedupeKey).not.toBe(keys[1].dedupeKey);
  });

  it("two DIFFERENT users' cancel failures produce non-colliding keys for the same admin", async () => {
    findManyMock.mockResolvedValue([{ id: "admin-1" }]);

    await notifyAdminsInApp({
      type: "ULTRA_LEGACY_SUB_CANCEL_FAILED",
      title: "t",
      body: "b",
      dedupeKey: "ultra-legacy-cancel-userA",
    });
    await notifyAdminsInApp({
      type: "ULTRA_LEGACY_SUB_CANCEL_FAILED",
      title: "t",
      body: "b",
      dedupeKey: "ultra-legacy-cancel-userB",
    });

    const keys = createNotificationMock.mock.calls.map(
      (c) => (c[0] as { dedupeKey?: string }).dedupeKey,
    );
    expect(keys).toEqual([
      "ultra-legacy-cancel-userA:admin-1",
      "ultra-legacy-cancel-userB:admin-1",
    ]);
    // Distinct users → distinct keys → admin-1 gets BOTH notifications (neither
    // is dropped as a dedupe collision).
    expect(new Set(keys).size).toBe(2);
  });

  it("passes undefined dedupeKey through unchanged when the caller supplies none", async () => {
    await notifyAdminsInApp({ type: "VA_SHIFT_CHANGE_REQUEST", title: "t", body: "b" });

    expect(createNotificationMock).toHaveBeenCalledTimes(2);
    for (const call of createNotificationMock.mock.calls) {
      expect((call[0] as { dedupeKey?: string }).dedupeKey).toBeUndefined();
    }
  });

  it("is best-effort: one recipient's failure does not throw or block the others", async () => {
    createNotificationMock
      .mockRejectedValueOnce(new Error("db hiccup"))
      .mockResolvedValueOnce({ ok: true });

    await expect(
      notifyAdminsInApp({ type: "T", title: "t", body: "b", dedupeKey: "k" }),
    ).resolves.toBeUndefined();
    // Both were still attempted despite the first rejecting.
    expect(createNotificationMock).toHaveBeenCalledTimes(2);
  });

  it("gives up quietly (never throws) when the admin lookup itself fails", async () => {
    findManyMock.mockRejectedValueOnce(new Error("cannot resolve recipients"));
    await expect(
      notifyAdminsInApp({ type: "T", title: "t", body: "b", dedupeKey: "k" }),
    ).resolves.toBeUndefined();
    expect(createNotificationMock).not.toHaveBeenCalled();
  });
});
