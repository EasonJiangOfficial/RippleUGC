/**
 * remainingMonthlyEdits runs inside createEditRequest's interactive
 * transaction, under the creator's advisory lock. Every read must go through
 * the client it is handed: a read on the module prisma takes a second pool
 * connection while the tx connection is held, and a burst of sends can drain
 * the pool (5s/10s CREDIT_TX_OPTIONS timeouts -> 500s).
 */
import { describe, expect, it, vi } from "vitest";

const { globalSettingsRead } = vi.hoisted(() => ({ globalSettingsRead: vi.fn() }));
vi.mock("@/lib/prisma", () => ({
  prisma: { siteSettings: { findUnique: globalSettingsRead, findFirst: globalSettingsRead } },
}));

import { remainingMonthlyEdits } from "@/lib/editor/monthly-edit-budget";

function txClient(row: { proMonthlyEditLimit: number | null; maxMonthlyEditLimit: number | null } | null) {
  return {
    siteSettings: { findUnique: vi.fn(async () => row) },
    editRequest: { findMany: vi.fn(async () => [{ videoCount: 2 }]) },
  };
}

const user = { id: "u1", createdAt: new Date("2026-01-01T00:00:00Z"), adminRole: null };

describe("remainingMonthlyEdits reads only through the client it is given", () => {
  it("reads the limits on the tx client, never on the module prisma", async () => {
    const tx = txClient({ proMonthlyEditLimit: 7, maxMonthlyEditLimit: 11 });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(await remainingMonthlyEdits(tx as any, user, "PRO")).toBe(5);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(await remainingMonthlyEdits(tx as any, user, "MAX")).toBe(9);
    expect(tx.siteSettings.findUnique).toHaveBeenCalledTimes(2);
    expect(globalSettingsRead).not.toHaveBeenCalled();
  });

  it("an absent row falls back to the schema defaults (7 / 11)", async () => {
    const tx = txClient(null);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(await remainingMonthlyEdits(tx as any, user, "PRO")).toBe(5);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(await remainingMonthlyEdits(tx as any, user, "MAX")).toBe(9);
  });

  it("a null limit is unlimited", async () => {
    const tx = txClient({ proMonthlyEditLimit: null, maxMonthlyEditLimit: 3 });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(await remainingMonthlyEdits(tx as any, user, "PRO")).toBeNull();
  });

  // billing-F3 / ui-F2: the ruling is "null = unlimited, 0 = editing paused".
  it("a 0 limit is PAUSED, not zero included edits", async () => {
    const tx = txClient({ proMonthlyEditLimit: 0, maxMonthlyEditLimit: 11 });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(await remainingMonthlyEdits(tx as any, user, "PRO")).toBe("PAUSED");
    expect(tx.editRequest.findMany).not.toHaveBeenCalled();
  });
});
