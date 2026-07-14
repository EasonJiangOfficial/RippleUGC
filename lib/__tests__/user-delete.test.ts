/**
 * Tests for lib/user-delete.ts — deleteUserPreservingFinancials + assertUserDeletable.
 *
 * This is the money-safety core of fix/delete-preserves-payments: deleting a
 * financially-active user/brand must SUCCEED without hard-deleting any Payment
 * (accounting/audit) row. The helper must, in ONE transaction:
 *   - snapshot the deleted party's identity onto the payments it anchors BEFORE
 *     the FK is nulled (so a detached Payment stays meaningful),
 *   - hard-delete only the user's OWN pay cycles (brand-owned container),
 *   - delete the account, letting ON DELETE SET NULL detach surviving payments,
 * and NEVER call payment.delete/deleteMany. It must refuse (InFlightPayoutError)
 * while money is moving, and be idempotent under a concurrent double-delete.
 *
 * prisma is MOCKED, so these prove the helper's LOGIC (which operations it runs,
 * in what order, scoped to which ids, and its error mapping). They do NOT prove
 * the Postgres ON DELETE SET NULL / cascade behaviour — that lives in the
 * migration (20260714000000_delete_preserves_payments) and is only exercised
 * against a real database. See the CONCERNS in the delivery report.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { Prisma } from "@prisma/client";
import {
  deleteUserPreservingFinancials,
  assertUserDeletable,
  InFlightPayoutError,
  UserNotFoundError,
} from "@/lib/user-delete";

// ─── Prisma mock ──────────────────────────────────────────────────────────────
// Top-level: the two money-safety counts + $transaction. Inside the tx callback
// we hand back a client whose spies we can assert on (order, args, scoping).
const h = vi.hoisted(() => ({
  payoutTransferCount: vi.fn(),
  payCycleFundingCount: vi.fn(),
  transaction: vi.fn(),
  txUserFindUnique: vi.fn(),
  txUserDelete: vi.fn(),
  txPaymentUpdateMany: vi.fn(),
  txPaymentDeleteMany: vi.fn(), // present ONLY so an accidental hard-delete is observable
  txPayCycleDeleteMany: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    payoutTransfer: { count: (...a: unknown[]) => h.payoutTransferCount(...a) },
    payCycleFunding: { count: (...a: unknown[]) => h.payCycleFundingCount(...a) },
    $transaction: (...a: unknown[]) => h.transaction(...a),
  },
}));

const USER_ID = "user-1";
const OTHER_ID = "user-2"; // cross-tenant guard: must never be touched

function txClient() {
  return {
    user: {
      findUnique: (...a: unknown[]) => h.txUserFindUnique(...a),
      delete: (...a: unknown[]) => h.txUserDelete(...a),
    },
    payment: {
      updateMany: (...a: unknown[]) => h.txPaymentUpdateMany(...a),
      deleteMany: (...a: unknown[]) => h.txPaymentDeleteMany(...a),
    },
    payCycle: { deleteMany: (...a: unknown[]) => h.txPayCycleDeleteMany(...a) },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  // Default: nothing in flight, user exists as a brand+creator, empty ledgers.
  h.payoutTransferCount.mockResolvedValue(0);
  h.payCycleFundingCount.mockResolvedValue(0);
  h.txUserFindUnique.mockResolvedValue({
    id: USER_ID,
    email: "brand@acme.test",
    name: "Ada Owner",
    brandName: "Acme Inc",
  });
  h.txPaymentUpdateMany.mockResolvedValue({ count: 0 });
  h.txPayCycleDeleteMany.mockResolvedValue({ count: 0 });
  h.txUserDelete.mockResolvedValue({ id: USER_ID });
  h.txPaymentDeleteMany.mockResolvedValue({ count: 0 });
  h.transaction.mockImplementation(async (cb: (tx: unknown) => unknown) =>
    cb(txClient()),
  );
});

// ─── Happy path ───────────────────────────────────────────────────────────────
describe("deleteUserPreservingFinancials — happy path", () => {
  it("brand with payments to creators: snapshots + detaches, deletes cycles, deletes user, returns counts", async () => {
    h.txPaymentUpdateMany
      .mockResolvedValueOnce({ count: 5 }) // as brand
      .mockResolvedValueOnce({ count: 0 }); // as creator
    h.txPayCycleDeleteMany.mockResolvedValue({ count: 2 });

    const result = await deleteUserPreservingFinancials(USER_ID);

    expect(result).toEqual({
      paymentsDetachedAsBrand: 5,
      paymentsDetachedAsCreator: 0,
      payCyclesDeleted: 2,
    });

    // Brand-side snapshot: EXACT where + data (brandName preferred for display).
    expect(h.txPaymentUpdateMany).toHaveBeenNthCalledWith(1, {
      where: { brandId: USER_ID },
      data: { deletedBrandEmail: "brand@acme.test", deletedBrandName: "Acme Inc" },
    });
    // Creator-side snapshot.
    expect(h.txPaymentUpdateMany).toHaveBeenNthCalledWith(2, {
      where: { creatorId: USER_ID },
      data: { deletedCreatorEmail: "brand@acme.test", deletedCreatorName: "Ada Owner" },
    });
    // Pay cycles hard-deleted, scoped to the brand only.
    expect(h.txPayCycleDeleteMany).toHaveBeenCalledWith({ where: { brandId: USER_ID } });
    // Account deleted.
    expect(h.txUserDelete).toHaveBeenCalledWith({ where: { id: USER_ID } });
    // MONEY-SAFETY INVARIANT: payments are NEVER hard-deleted.
    expect(h.txPaymentDeleteMany).not.toHaveBeenCalled();
  });

  it("user with zero financials: still deletes the account, returns all-zero counts", async () => {
    const result = await deleteUserPreservingFinancials(USER_ID);
    expect(result).toEqual({
      paymentsDetachedAsBrand: 0,
      paymentsDetachedAsCreator: 0,
      payCyclesDeleted: 0,
    });
    expect(h.txUserDelete).toHaveBeenCalledWith({ where: { id: USER_ID } });
    expect(h.txPaymentDeleteMany).not.toHaveBeenCalled();
  });
});

// ─── Ordering (snapshot BEFORE cycle-delete BEFORE user-delete) ────────────────
describe("deleteUserPreservingFinancials — ordering", () => {
  it("snapshots both sides, THEN deletes pay cycles, THEN deletes the user", async () => {
    await deleteUserPreservingFinancials(USER_ID);

    const brandSnapAt = h.txPaymentUpdateMany.mock.invocationCallOrder[0];
    const creatorSnapAt = h.txPaymentUpdateMany.mock.invocationCallOrder[1];
    const cycleAt = h.txPayCycleDeleteMany.mock.invocationCallOrder[0];
    const userAt = h.txUserDelete.mock.invocationCallOrder[0];

    // Both snapshots must precede the cycle delete, which must precede the user
    // delete — otherwise the FK would be nulled before the identity is captured.
    expect(brandSnapAt).toBeLessThan(cycleAt);
    expect(creatorSnapAt).toBeLessThan(cycleAt);
    expect(cycleAt).toBeLessThan(userAt);
  });

  it("runs entirely inside a single transaction", async () => {
    await deleteUserPreservingFinancials(USER_ID);
    expect(h.transaction).toHaveBeenCalledTimes(1);
  });
});

// ─── Snapshot identity fallbacks ───────────────────────────────────────────────
describe("deleteUserPreservingFinancials — identity snapshot fallbacks", () => {
  it("brand display name falls back to personal name when brandName is null", async () => {
    h.txUserFindUnique.mockResolvedValue({
      id: USER_ID,
      email: "c@creator.test",
      name: "Cody Creator",
      brandName: null,
    });
    await deleteUserPreservingFinancials(USER_ID);
    expect(h.txPaymentUpdateMany).toHaveBeenNthCalledWith(1, {
      where: { brandId: USER_ID },
      data: { deletedBrandEmail: "c@creator.test", deletedBrandName: "Cody Creator" },
    });
    expect(h.txPaymentUpdateMany).toHaveBeenNthCalledWith(2, {
      where: { creatorId: USER_ID },
      data: { deletedCreatorEmail: "c@creator.test", deletedCreatorName: "Cody Creator" },
    });
  });

  it("brand display name is null when both brandName and name are null", async () => {
    h.txUserFindUnique.mockResolvedValue({
      id: USER_ID,
      email: "nameless@x.test",
      name: null,
      brandName: null,
    });
    await deleteUserPreservingFinancials(USER_ID);
    expect(h.txPaymentUpdateMany).toHaveBeenNthCalledWith(1, {
      where: { brandId: USER_ID },
      data: { deletedBrandEmail: "nameless@x.test", deletedBrandName: null },
    });
    expect(h.txPaymentUpdateMany).toHaveBeenNthCalledWith(2, {
      where: { creatorId: USER_ID },
      data: { deletedCreatorEmail: "nameless@x.test", deletedCreatorName: null },
    });
  });
});

// ─── Cross-tenant scoping (user A's delete must never touch user B) ────────────
describe("deleteUserPreservingFinancials — cross-tenant scoping", () => {
  it("every mutation is scoped to the deleted user's id only, never another user's", async () => {
    await deleteUserPreservingFinancials(USER_ID);

    for (const call of h.txPaymentUpdateMany.mock.calls) {
      const where = (call[0] as { where: Record<string, unknown> }).where;
      // The only id referenced is USER_ID (as brandId or creatorId) — never OTHER_ID.
      expect(JSON.stringify(where)).toContain(USER_ID);
      expect(JSON.stringify(where)).not.toContain(OTHER_ID);
    }
    expect(h.txPayCycleDeleteMany).toHaveBeenCalledWith({ where: { brandId: USER_ID } });
    // Cross-side leakage guard: the pay-cycle delete must be brandId-scoped, not creatorId.
    const cycleWhere = h.txPayCycleDeleteMany.mock.calls[0][0] as {
      where: Record<string, unknown>;
    };
    expect(cycleWhere.where).not.toHaveProperty("creatorId");
  });
});

// ─── In-flight payout guard (money-safety refusal) ─────────────────────────────
describe("deleteUserPreservingFinancials — in-flight payout guard", () => {
  it("refuses (InFlightPayoutError) on a PROCESSING payout transfer and mutates NOTHING", async () => {
    h.payoutTransferCount.mockResolvedValue(1);

    await expect(deleteUserPreservingFinancials(USER_ID)).rejects.toBeInstanceOf(
      InFlightPayoutError,
    );

    // No transaction, no snapshot, no cycle delete, no user delete.
    expect(h.transaction).not.toHaveBeenCalled();
    expect(h.txPaymentUpdateMany).not.toHaveBeenCalled();
    expect(h.txPayCycleDeleteMany).not.toHaveBeenCalled();
    expect(h.txUserDelete).not.toHaveBeenCalled();
    // Guard queried the RIGHT thing: this user's cycles, PROCESSING transfers.
    expect(h.payoutTransferCount).toHaveBeenCalledWith({
      where: { payCycle: { brandId: USER_ID }, transferStatus: "PROCESSING" },
    });
  });

  it("refuses when brand funding is PAYMENT_PROCESSING / FUNDS_AVAILABLE and mutates NOTHING", async () => {
    h.payCycleFundingCount.mockResolvedValue(1);

    await expect(deleteUserPreservingFinancials(USER_ID)).rejects.toBeInstanceOf(
      InFlightPayoutError,
    );
    expect(h.transaction).not.toHaveBeenCalled();
    expect(h.txUserDelete).not.toHaveBeenCalled();
    expect(h.payCycleFundingCount).toHaveBeenCalledWith({
      where: {
        brandId: USER_ID,
        status: { in: ["PAYMENT_PROCESSING", "FUNDS_AVAILABLE"] },
      },
    });
  });

  it("proceeds when both in-flight counts are zero", async () => {
    await deleteUserPreservingFinancials(USER_ID);
    expect(h.txUserDelete).toHaveBeenCalledWith({ where: { id: USER_ID } });
  });
});

// ─── Idempotency / concurrency ─────────────────────────────────────────────────
describe("deleteUserPreservingFinancials — idempotency & concurrency", () => {
  it("throws UserNotFoundError (no mutation) when the user no longer exists (double-submit)", async () => {
    h.txUserFindUnique.mockResolvedValue(null);

    await expect(deleteUserPreservingFinancials(USER_ID)).rejects.toBeInstanceOf(
      UserNotFoundError,
    );
    // Guard ran, but nothing was mutated once we saw the user was gone.
    expect(h.txPaymentUpdateMany).not.toHaveBeenCalled();
    expect(h.txPayCycleDeleteMany).not.toHaveBeenCalled();
    expect(h.txUserDelete).not.toHaveBeenCalled();
  });

  it("maps a P2025 (record vanished mid-transaction) to UserNotFoundError", async () => {
    h.txUserDelete.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("Record to delete does not exist.", {
        code: "P2025",
        clientVersion: "6.19.3",
      }),
    );

    await expect(deleteUserPreservingFinancials(USER_ID)).rejects.toBeInstanceOf(
      UserNotFoundError,
    );
  });

  it("does NOT swallow an unrelated DB error as UserNotFoundError", async () => {
    const boom = new Prisma.PrismaClientKnownRequestError("deadlock detected", {
      code: "P2034",
      clientVersion: "6.19.3",
    });
    h.txUserDelete.mockRejectedValue(boom);

    await expect(deleteUserPreservingFinancials(USER_ID)).rejects.toBe(boom);
  });
});

// ─── assertUserDeletable (standalone guard) ────────────────────────────────────
describe("assertUserDeletable", () => {
  it("resolves when nothing is in flight", async () => {
    await expect(assertUserDeletable(USER_ID)).resolves.toBeUndefined();
  });

  it("throws InFlightPayoutError when a payout transfer is PROCESSING", async () => {
    h.payoutTransferCount.mockResolvedValue(2);
    await expect(assertUserDeletable(USER_ID)).rejects.toBeInstanceOf(InFlightPayoutError);
  });

  it("throws InFlightPayoutError when brand funding is in flight", async () => {
    h.payCycleFundingCount.mockResolvedValue(3);
    await expect(assertUserDeletable(USER_ID)).rejects.toBeInstanceOf(InFlightPayoutError);
  });
});
