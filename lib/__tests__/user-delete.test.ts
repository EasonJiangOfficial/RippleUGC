/**
 * Tests for lib/user-delete.ts — deleteUserPreservingFinancials + assertUserDeletable.
 *
 * This is the money-safety core of fix/delete-preserves-payments: deleting a
 * financially-active user/brand must SUCCEED without hard-deleting any Payment
 * (accounting/audit) row. The helper must, in ONE transaction:
 *   - run the AUTHORITATIVE in-flight-money guard FIRST, inside the tx (step 0),
 *   - snapshot the deleted party's identity onto the payments it anchors BEFORE
 *     the FK is nulled (so a detached Payment stays meaningful),
 *   - hard-delete only the user's OWN pay cycles (brand-owned container),
 *   - delete the account, letting ON DELETE SET NULL detach surviving payments,
 * and NEVER call payment.delete/deleteMany. It must refuse (InFlightPayoutError)
 * while money is moving — as the BRAND that owns a cycle/funding OR as the
 * CREATOR (payee) whose PayoutTransfer would cascade on user.delete — and be
 * idempotent under a concurrent double-delete.
 *
 * prisma is MOCKED, so these prove the helper's LOGIC (which operations it runs,
 * in what order, scoped to which ids, which statuses it treats as in-flight, and
 * its error mapping). They do NOT prove the Postgres ON DELETE SET NULL / cascade
 * behaviour, nor that a real concurrent worker commit is caught — that lives in
 * the migration (20260714000000_delete_preserves_payments) and is only exercised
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

// The authoritative in-flight statuses the guard MUST use. Pinned here so a
// silent narrowing of the source arrays (e.g. dropping PAYMENT_SUCCEEDED or the
// creator-payee arm) fails a test instead of shipping.
const EXPECTED_TRANSFER_STATUSES = ["PENDING", "PROCESSING"];
const EXPECTED_FUNDING_STATUSES = [
  "PAYMENT_PROCESSING",
  "PAYMENT_SUCCEEDED",
  "FUNDS_AVAILABLE",
  "DISPUTED",
];

// ─── Prisma mock ──────────────────────────────────────────────────────────────
// The guard now runs INSIDE the transaction against the tx client, so both the
// top-level client (used by the standalone assertUserDeletable pre-check) and the
// tx client route their count() calls to the SAME hoisted spies. The tx callback
// hands back a client whose spies we assert on (order, args, scoping, statuses).
const h = vi.hoisted(() => ({
  payoutTransferCount: vi.fn(),
  payCycleFundingCount: vi.fn(),
  transaction: vi.fn(),
  txUserFindUnique: vi.fn(),
  txUserDelete: vi.fn(),
  txPaymentUpdateMany: vi.fn(),
  txPaymentDeleteMany: vi.fn(), // present ONLY so an accidental hard-delete is observable
  txPayCycleDeleteMany: vi.fn(),
  txConnectedPayoutAccountFindUnique: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    payoutTransfer: { count: (...a: unknown[]) => h.payoutTransferCount(...a) },
    payCycleFunding: { count: (...a: unknown[]) => h.payCycleFundingCount(...a) },
    $transaction: (...a: unknown[]) => h.transaction(...a),
  },
}));

const mockRecordAlert = vi.hoisted(() => vi.fn());
vi.mock("@/lib/alerts/record", () => ({
  recordAlert: (...a: unknown[]) => mockRecordAlert(...a),
}));

const USER_ID = "user-1";
const OTHER_ID = "user-2"; // cross-tenant guard: must never be touched

function txClient() {
  return {
    // The in-tx guard counts against these — same spies as the top-level client.
    payoutTransfer: { count: (...a: unknown[]) => h.payoutTransferCount(...a) },
    payCycleFunding: { count: (...a: unknown[]) => h.payCycleFundingCount(...a) },
    user: {
      findUnique: (...a: unknown[]) => h.txUserFindUnique(...a),
      delete: (...a: unknown[]) => h.txUserDelete(...a),
    },
    payment: {
      updateMany: (...a: unknown[]) => h.txPaymentUpdateMany(...a),
      deleteMany: (...a: unknown[]) => h.txPaymentDeleteMany(...a),
    },
    payCycle: { deleteMany: (...a: unknown[]) => h.txPayCycleDeleteMany(...a) },
    connectedPayoutAccount: {
      findUnique: (...a: unknown[]) =>
        h.txConnectedPayoutAccountFindUnique(...a),
    },
  };
}

/**
 * The two PayoutTransfer count() arms are distinguished by their `where`:
 *   • brand-cycle arm → where.payCycle.brandId
 *   • payee/creator arm → where.userId (no payCycle)
 */
function isPayeeArm(args: { where: Record<string, unknown> }): boolean {
  return "userId" in args.where && !("payCycle" in args.where);
}
function isBrandCycleArm(args: { where: Record<string, unknown> }): boolean {
  return "payCycle" in args.where;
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
  h.txConnectedPayoutAccountFindUnique.mockResolvedValue(null);
  mockRecordAlert.mockResolvedValue(undefined);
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

  it("runs the whole delete in ONE interactive transaction with an extended timeout", async () => {
    await deleteUserPreservingFinancials(USER_ID);
    expect(h.transaction).toHaveBeenCalledTimes(1);
    // Explicit timeout/maxWait — a content-heavy delete must not hit Prisma's 5s
    // default and roll back with P2028 (the exact 500 this task removes).
    expect(h.transaction).toHaveBeenCalledWith(expect.any(Function), {
      timeout: 60_000,
      maxWait: 10_000,
    });
  });
});

// ─── Ordering (guard → snapshot → cycle-delete → user-delete) ──────────────────
describe("deleteUserPreservingFinancials — ordering", () => {
  it("guards FIRST, then snapshots both sides, THEN deletes pay cycles, THEN deletes the user", async () => {
    await deleteUserPreservingFinancials(USER_ID);

    // The guard count runs before any mutation (it is step 0 inside the tx).
    const firstGuardAt = h.payoutTransferCount.mock.invocationCallOrder[0];
    const brandSnapAt = h.txPaymentUpdateMany.mock.invocationCallOrder[0];
    const creatorSnapAt = h.txPaymentUpdateMany.mock.invocationCallOrder[1];
    const cycleAt = h.txPayCycleDeleteMany.mock.invocationCallOrder[0];
    const userAt = h.txUserDelete.mock.invocationCallOrder[0];

    expect(firstGuardAt).toBeLessThan(brandSnapAt);
    // Both snapshots must precede the cycle delete, which must precede the user
    // delete — otherwise the FK would be nulled before the identity is captured.
    expect(brandSnapAt).toBeLessThan(cycleAt);
    expect(creatorSnapAt).toBeLessThan(cycleAt);
    expect(cycleAt).toBeLessThan(userAt);
  });

  it("runs the authoritative guard INSIDE the transaction (not as a pre-check)", async () => {
    // Prove the guard fires from within the tx callback: make the tx a no-op that
    // never invokes its callback → the guard's count() must NOT run.
    h.transaction.mockImplementation(async () => ({
      paymentsDetachedAsBrand: 0,
      paymentsDetachedAsCreator: 0,
      payCyclesDeleted: 0,
    }));
    await deleteUserPreservingFinancials(USER_ID);
    expect(h.payoutTransferCount).not.toHaveBeenCalled();
    expect(h.payCycleFundingCount).not.toHaveBeenCalled();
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

// ─── In-flight guard: the exact statuses / scoping it queries ──────────────────
describe("deleteUserPreservingFinancials — guard query shape (in-tx)", () => {
  it("queries BOTH transfer arms (brand-cycle + creator-payee) with the in-flight statuses", async () => {
    await deleteUserPreservingFinancials(USER_ID);

    const calls = h.payoutTransferCount.mock.calls.map(
      (c) => c[0] as { where: Record<string, unknown> },
    );
    const brandArm = calls.find(isBrandCycleArm);
    const payeeArm = calls.find(isPayeeArm);

    // Brand-cycle arm: transfers on cycles this brand OWNS (cascade on step 2).
    expect(brandArm).toEqual({
      where: {
        payCycle: { brandId: USER_ID },
        transferStatus: { in: EXPECTED_TRANSFER_STATUSES },
      },
    });
    // Creator-payee arm: transfers TO this user (PayoutTransfer.user ON DELETE
    // Cascade → cascade on step 3 user.delete). Removing this arm is smoke (a).
    expect(payeeArm).toEqual({
      where: {
        userId: USER_ID,
        transferStatus: { in: EXPECTED_TRANSFER_STATUSES },
      },
    });
  });

  it("queries brand funding with PAYMENT_SUCCEEDED + DISPUTED in the in-flight set", async () => {
    await deleteUserPreservingFinancials(USER_ID);
    // Removing PAYMENT_SUCCEEDED (or DISPUTED) from the source array is smoke (b).
    expect(h.payCycleFundingCount).toHaveBeenCalledWith({
      where: {
        brandId: USER_ID,
        status: { in: EXPECTED_FUNDING_STATUSES },
      },
    });
  });
});

// ─── In-flight payout guard: behavioural refusal (money-safety) ────────────────
describe("deleteUserPreservingFinancials — in-flight payout guard", () => {
  it("refuses (InFlightPayoutError) on a brand-cycle PROCESSING transfer and mutates NOTHING", async () => {
    h.payoutTransferCount.mockImplementation(async (args: {
      where: Record<string, unknown>;
    }) => (isBrandCycleArm(args) ? 1 : 0));

    await expect(deleteUserPreservingFinancials(USER_ID)).rejects.toBeInstanceOf(
      InFlightPayoutError,
    );

    // Guard throws at step 0 inside the tx: the tx opened, but NOTHING mutated.
    expect(h.transaction).toHaveBeenCalledTimes(1);
    expect(h.txPaymentUpdateMany).not.toHaveBeenCalled();
    expect(h.txPayCycleDeleteMany).not.toHaveBeenCalled();
    expect(h.txUserDelete).not.toHaveBeenCalled();
    expect(h.txPaymentDeleteMany).not.toHaveBeenCalled();
  });

  it("refuses on a CREATOR-PAYEE in-flight transfer (userId arm only) and mutates NOTHING", async () => {
    // ONLY the payee arm is in-flight; brand-cycle + funding are clean. If the
    // source drops the payee arm, the guard misses this and the delete proceeds.
    h.payoutTransferCount.mockImplementation(async (args: {
      where: Record<string, unknown>;
    }) => (isPayeeArm(args) ? 1 : 0));

    await expect(deleteUserPreservingFinancials(USER_ID)).rejects.toBeInstanceOf(
      InFlightPayoutError,
    );
    expect(h.txUserDelete).not.toHaveBeenCalled();
    expect(h.txPayCycleDeleteMany).not.toHaveBeenCalled();
    expect(h.txPaymentUpdateMany).not.toHaveBeenCalled();
  });

  it("refuses when brand funding is in flight and mutates NOTHING", async () => {
    h.payCycleFundingCount.mockResolvedValue(1);

    await expect(deleteUserPreservingFinancials(USER_ID)).rejects.toBeInstanceOf(
      InFlightPayoutError,
    );
    expect(h.txUserDelete).not.toHaveBeenCalled();
    expect(h.txPaymentUpdateMany).not.toHaveBeenCalled();
  });

  it("proceeds when all three in-flight counts are zero", async () => {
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
    // Guard + existence check ran, but nothing was mutated once we saw it was gone.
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

// ─── assertUserDeletable (standalone route pre-check, top-level client) ────────
describe("assertUserDeletable", () => {
  it("resolves when nothing is in flight", async () => {
    await expect(assertUserDeletable(USER_ID)).resolves.toBeUndefined();
  });

  it("throws InFlightPayoutError when a brand-cycle payout transfer is in flight", async () => {
    h.payoutTransferCount.mockImplementation(async (args: {
      where: Record<string, unknown>;
    }) => (isBrandCycleArm(args) ? 2 : 0));
    await expect(assertUserDeletable(USER_ID)).rejects.toBeInstanceOf(InFlightPayoutError);
  });

  it("throws InFlightPayoutError when a creator-payee transfer is in flight", async () => {
    h.payoutTransferCount.mockImplementation(async (args: {
      where: Record<string, unknown>;
    }) => (isPayeeArm(args) ? 2 : 0));
    await expect(assertUserDeletable(USER_ID)).rejects.toBeInstanceOf(InFlightPayoutError);
  });

  it("throws InFlightPayoutError when brand funding is in flight", async () => {
    h.payCycleFundingCount.mockResolvedValue(3);
    await expect(assertUserDeletable(USER_ID)).rejects.toBeInstanceOf(InFlightPayoutError);
  });

  it("queries the same two transfer arms + funding statuses as the in-tx guard", async () => {
    await assertUserDeletable(USER_ID);
    const calls = h.payoutTransferCount.mock.calls.map(
      (c) => c[0] as { where: Record<string, unknown> },
    );
    expect(calls.some(isBrandCycleArm)).toBe(true);
    expect(calls.some(isPayeeArm)).toBe(true);
    expect(h.payCycleFundingCount).toHaveBeenCalledWith({
      where: { brandId: USER_ID, status: { in: EXPECTED_FUNDING_STATUSES } },
    });
  });
});

// ─── F3: orphaned Stripe Connect account on delete ────────────────────────────
describe("deleteUserPreservingFinancials — Stripe Connect orphan alert (F3)", () => {
  it("alerts operators when the deleted user had a connected payout account (no silent orphan)", async () => {
    h.txConnectedPayoutAccountFindUnique.mockResolvedValue({
      stripeAccountId: "acct_ca_1",
      country: "CA",
    });

    const result = await deleteUserPreservingFinancials(USER_ID);

    // Deletion still succeeds — #830 must not be regressed.
    expect(result).toEqual({
      paymentsDetachedAsBrand: 0,
      paymentsDetachedAsCreator: 0,
      payCyclesDeleted: 0,
    });
    expect(h.txUserDelete).toHaveBeenCalledWith({ where: { id: USER_ID } });
    // The account snapshot is read INSIDE the tx (before the cascade removes it).
    expect(h.txConnectedPayoutAccountFindUnique).toHaveBeenCalledWith({
      where: { userId: USER_ID },
      select: { stripeAccountId: true, country: true },
    });
    // Exactly one alert, carrying the id + immutable country for the operator.
    expect(mockRecordAlert).toHaveBeenCalledTimes(1);
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        code: "STRIPE_CONNECT_ACCOUNT_ORPHANED_ON_DELETE",
        context: expect.objectContaining({
          userId: USER_ID,
          stripeAccountId: "acct_ca_1",
          country: "CA",
        }),
      }),
    );
  });

  it("fires NO alert when the deleted user had no connected payout account", async () => {
    h.txConnectedPayoutAccountFindUnique.mockResolvedValue(null);

    await deleteUserPreservingFinancials(USER_ID);

    expect(mockRecordAlert).not.toHaveBeenCalled();
  });

  it("a failing alert does NOT fail an already-committed deletion (best-effort)", async () => {
    h.txConnectedPayoutAccountFindUnique.mockResolvedValue({
      stripeAccountId: "acct_ca_1",
      country: "CA",
    });
    mockRecordAlert.mockRejectedValue(new Error("alert store down"));

    const result = await deleteUserPreservingFinancials(USER_ID);

    expect(result).toEqual({
      paymentsDetachedAsBrand: 0,
      paymentsDetachedAsCreator: 0,
      payCyclesDeleted: 0,
    });
    expect(h.txUserDelete).toHaveBeenCalledWith({ where: { id: USER_ID } });
  });
});
