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
  EscrowFundsInFlightError,
  RecordsMustBeKeptError,
  UserNotFoundError,
} from "@/lib/user-delete";
import { creatorLifecycleLockKey } from "@/lib/creator-lifecycle-lock";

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
  // Escrow epic (U3 round 2) — the escrow guard's two reads, on both the
  // top-level client (pre-check) and the tx client (authoritative check).
  escrowAccountFindUnique: vi.fn(),
  escrowReservationCount: vi.fn(),
  // D-5 — the editor-money guard's two reads. Both tables cascade on the
  // editor, so the guard refuses a delete while anything is still owed. Same
  // spies on the top-level client (pre-check) and the tx client (authoritative).
  editorEarningCount: vi.fn(),
  /** RUGC-B-P1-03 — the creator-side OUTSTANDING-editing-job guard. Present on
   *  the fake because `assertNoInFlightPayouts` genuinely calls it; a fake that
   *  omits a delegate the production code uses is not a lighter fake, it is a
   *  fake that cannot run the code. */
  editRequestCount: vi.fn(),
  editorWithdrawalRequestCount: vi.fn(),
  transaction: vi.fn(),
  txUserFindUnique: vi.fn(),
  txUserDelete: vi.fn(),
  txPaymentUpdateMany: vi.fn(),
  txPaymentDeleteMany: vi.fn(), // present ONLY so an accidental hard-delete is observable
  txPayCycleDeleteMany: vi.fn(),
  txConnectedPayoutAccountFindUnique: vi.fn(),
  // Community Opportunities slot-release surface (J2-2 #2): the account delete
  // force-declines the departing creator's open apps under the canonical locks.
  txCommunityAppFindMany: vi.fn(),
  txCommunityAppFindUnique: vi.fn(),
  txCommunityAppUpdate: vi.fn(),
  // Raw lock SELECTs (community FOR SHARE / membership + opportunity FOR UPDATE);
  // record table + mode + the first bound id so a test can assert THE ONE LOCK
  // ORDER and the sorted per-community processing.
  lockLog: [] as Array<{ table: string; mode: string; id: unknown }>,
  txQueryRaw: vi.fn(),
  // (J8-2) the creator-lifecycle advisory lock ($executeRaw pg_advisory_xact_lock)
  // — the FIRST statement of the delete tx, same key the reassign path takes.
  txExecuteRaw: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    payoutTransfer: { count: (...a: unknown[]) => h.payoutTransferCount(...a) },
    payCycleFunding: { count: (...a: unknown[]) => h.payCycleFundingCount(...a) },
    escrowAccount: { findUnique: (...a: unknown[]) => h.escrowAccountFindUnique(...a) },
    escrowReservation: { count: (...a: unknown[]) => h.escrowReservationCount(...a) },
    editorEarning: { count: (...a: unknown[]) => h.editorEarningCount(...a) },
    editRequest: { count: (...a: unknown[]) => h.editRequestCount(...a) },
    editorWithdrawalRequest: {
      count: (...a: unknown[]) => h.editorWithdrawalRequestCount(...a),
    },
    $transaction: (...a: unknown[]) => h.transaction(...a),
  },
}));

const mockRecordAlert = vi.hoisted(() => vi.fn());
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: (...a: unknown[]) => mockRecordAlert(...a),
  }),
);

const USER_ID = "user-1";
const OTHER_ID = "user-2"; // cross-tenant guard: must never be touched

function txClient() {
  return {
    // The in-tx guard counts against these — same spies as the top-level client.
    payoutTransfer: { count: (...a: unknown[]) => h.payoutTransferCount(...a) },
    payCycleFunding: { count: (...a: unknown[]) => h.payCycleFundingCount(...a) },
    escrowAccount: { findUnique: (...a: unknown[]) => h.escrowAccountFindUnique(...a) },
    escrowReservation: { count: (...a: unknown[]) => h.escrowReservationCount(...a) },
    editorEarning: { count: (...a: unknown[]) => h.editorEarningCount(...a) },
    editRequest: { count: (...a: unknown[]) => h.editRequestCount(...a) },
    editorWithdrawalRequest: {
      count: (...a: unknown[]) => h.editorWithdrawalRequestCount(...a),
    },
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
    communityOpportunityApplication: {
      findMany: (...a: unknown[]) => h.txCommunityAppFindMany(...a),
      findUnique: (...a: unknown[]) => h.txCommunityAppFindUnique(...a),
      update: (...a: unknown[]) => h.txCommunityAppUpdate(...a),
    },
    $queryRaw: (...a: unknown[]) => h.txQueryRaw(...a),
    $executeRaw: (...a: unknown[]) => h.txExecuteRaw(...a),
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
  // Escrow epic (U3 round 2) default: never escrow-enabled / no account row —
  // the guard trivially passes. Specific tests override.
  h.escrowAccountFindUnique.mockResolvedValue(null);
  h.escrowReservationCount.mockResolvedValue(0);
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
  // D-5 default: this user is not an editor who is owed anything, so the delete
  // paths under test proceed exactly as they did before the guard existed. The
  // guard's own behaviour is proven in ./user-delete-editor-earnings.test.ts.
  h.editorEarningCount.mockResolvedValue(0);
  h.editRequestCount.mockResolvedValue(0);
  h.editorWithdrawalRequestCount.mockResolvedValue(0);
  // Default: the departing creator has NO open community apps → the force-decline
  // is a no-op (no locks, no decline). Specific tests override.
  h.txCommunityAppFindMany.mockResolvedValue([]);
  h.txCommunityAppFindUnique.mockResolvedValue({ status: "ACCEPTED" });
  h.txCommunityAppUpdate.mockResolvedValue({ decisionVersion: 1 });
  h.lockLog = [];
  h.txQueryRaw.mockImplementation(
    async (strings: TemplateStringsArray, ...vals: unknown[]) => {
      const sql = strings.join("?");
      const mode = sql.includes("FOR SHARE")
        ? "FOR SHARE"
        : sql.includes("FOR UPDATE")
          ? "FOR UPDATE"
          : "none";
      const table = sql.includes('"BrandMembership"')
        ? "BrandMembership"
        : sql.includes('"CommunityOpportunity"')
          ? "CommunityOpportunity"
          : sql.includes('"User"')
            ? "User"
            : "other";
      h.lockLog.push({ table, mode, id: vals[0] });
      return [];
    },
  );
  mockRecordAlert.mockResolvedValue(undefined);
  h.txExecuteRaw.mockResolvedValue(1);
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

// ─── Escrow epic (U3 round 2) — escrow funds-in-flight guard ──────────────────
describe("deleteUserPreservingFinancials — escrow funds-in-flight guard", () => {
  it("a brand who was never escrow-enabled (no EscrowAccount row) passes trivially", async () => {
    h.escrowAccountFindUnique.mockResolvedValue(null);
    await deleteUserPreservingFinancials(USER_ID);
    expect(h.txUserDelete).toHaveBeenCalledWith({ where: { id: USER_ID } });
  });

  it("refuses (EscrowFundsInFlightError, an InFlightPayoutError) on nonzero availableCents and mutates NOTHING", async () => {
    h.escrowAccountFindUnique.mockResolvedValue({
      availableCents: 500,
      pendingCents: 0,
      reservedCents: 0,
    });

    const err = await deleteUserPreservingFinancials(USER_ID).catch((e) => e);
    expect(err).toBeInstanceOf(EscrowFundsInFlightError);
    expect(err).toBeInstanceOf(InFlightPayoutError);
    expect(err.message).toContain("available=500c");

    expect(h.txPaymentUpdateMany).not.toHaveBeenCalled();
    expect(h.txPayCycleDeleteMany).not.toHaveBeenCalled();
    expect(h.txUserDelete).not.toHaveBeenCalled();
  });

  it("refuses on nonzero pendingCents", async () => {
    h.escrowAccountFindUnique.mockResolvedValue({
      availableCents: 0,
      pendingCents: 250,
      reservedCents: 0,
    });
    await expect(deleteUserPreservingFinancials(USER_ID)).rejects.toBeInstanceOf(
      EscrowFundsInFlightError,
    );
    expect(h.txUserDelete).not.toHaveBeenCalled();
  });

  it("refuses on nonzero reservedCents even with zero available/pending", async () => {
    h.escrowAccountFindUnique.mockResolvedValue({
      availableCents: 0,
      pendingCents: 0,
      reservedCents: 4250,
    });
    await expect(deleteUserPreservingFinancials(USER_ID)).rejects.toBeInstanceOf(
      EscrowFundsInFlightError,
    );
    expect(h.txUserDelete).not.toHaveBeenCalled();
  });

  it("refuses on an OPEN reservation even when every bucket is zero", async () => {
    h.escrowAccountFindUnique.mockResolvedValue({
      availableCents: 0,
      pendingCents: 0,
      reservedCents: 0,
    });
    h.escrowReservationCount.mockResolvedValue(1);
    const err = await deleteUserPreservingFinancials(USER_ID).catch((e) => e);
    expect(err).toBeInstanceOf(EscrowFundsInFlightError);
    expect(err.message).toContain("1 OPEN reservation");
    expect(h.txUserDelete).not.toHaveBeenCalled();
  });

  it("proceeds when the account exists but every bucket AND reservation count is zero (clean slate)", async () => {
    h.escrowAccountFindUnique.mockResolvedValue({
      availableCents: 0,
      pendingCents: 0,
      reservedCents: 0,
    });
    h.escrowReservationCount.mockResolvedValue(0);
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

  it("does NOT swallow a FK RESTRICT (P2003) as UserNotFoundError, nor retry it — it maps to RecordsMustBeKeptError", async () => {
    // A genuine, NON-retryable failure (FK RESTRICT) must never be mistaken for
    // a vanished row (P2025) nor retried (P2034/40001). Uses P2003 (not P2034)
    // precisely so the withOpportunityTxRetry wrap does NOT re-run it.
    //
    // It used to propagate RAW. Since the creator self-delete route was removed
    // (owner, 2026-09-03) the P2003 → 409 mapping that route carried lives
    // HERE, as RecordsMustBeKeptError (an InFlightPayoutError, so every delete
    // route's existing 409 narrowing catches it). Still not P2025, still once.
    const boom = new Prisma.PrismaClientKnownRequestError("foreign key constraint", {
      code: "P2003",
      clientVersion: "6.19.3",
    });
    h.txUserDelete.mockRejectedValue(boom);

    const rejection = deleteUserPreservingFinancials(USER_ID);
    await expect(rejection).rejects.toBeInstanceOf(RecordsMustBeKeptError);
    await expect(rejection).rejects.not.toBeInstanceOf(UserNotFoundError);
    // Non-retryable → the tx ran exactly once (no retry storm).
    expect(h.transaction).toHaveBeenCalledTimes(1);
  });

  it("J8-2: a transient write-conflict (P2034) is RETRIED (withOpportunityTxRetry wrap), then the delete succeeds", async () => {
    // Models a deadlock LOST against a concurrent reassign of the same creator.
    // Pre-J8-2 this 500'd (the tx was NOT retry-wrapped); now it retries and wins.
    let attempts = 0;
    h.transaction.mockImplementation(async (cb: (tx: unknown) => unknown) => {
      attempts += 1;
      if (attempts === 1) throw { code: "40001" }; // raw serialization_failure
      return cb(txClient());
    });

    const result = await deleteUserPreservingFinancials(USER_ID);
    expect(attempts).toBe(2);
    expect(result).toEqual({
      paymentsDetachedAsBrand: 0,
      paymentsDetachedAsCreator: 0,
      payCyclesDeleted: 0,
    });
    // The committed (2nd) attempt still deleted the user.
    expect(h.txUserDelete).toHaveBeenCalledWith({ where: { id: USER_ID } });
  });

  it("J8-2: retries are bounded — a persistent conflict eventually throws (not an infinite loop)", async () => {
    h.transaction.mockImplementation(async () => {
      throw { code: "P2034" };
    });
    await expect(deleteUserPreservingFinancials(USER_ID)).rejects.toMatchObject({
      code: "P2034",
    });
    // withOpportunityTxRetry default maxAttempts = 3.
    expect(h.transaction).toHaveBeenCalledTimes(3);
  });
});

// ─── J8-2: creator-lifecycle advisory lock (reassign↔delete deadlock guard) ─────
describe("deleteUserPreservingFinancials — creator-lifecycle lock (J8-2)", () => {
  it("takes the lifecycle advisory lock as the FIRST tx statement, keyed on the user id, BEFORE the in-flight guard and existence read", async () => {
    await deleteUserPreservingFinancials(USER_ID);

    // Exactly one advisory lock, bound to the SAME creator-scoped key the ultra
    // brand-reassign tx takes first — so a reassign + delete of one creator
    // serialize instead of deadlocking on {membership ↔ User}.
    expect(h.txExecuteRaw).toHaveBeenCalledTimes(1);
    const sql = h.txExecuteRaw.mock.calls[0][0] as { values: unknown[] };
    expect(sql.values).toEqual([creatorLifecycleLockKey(USER_ID)]);

    // Position: the lock precedes the in-flight guard (payoutTransfer.count), the
    // existence read (user.findUnique), and the user.delete.
    const lockAt = h.txExecuteRaw.mock.invocationCallOrder[0];
    const guardAt = h.payoutTransferCount.mock.invocationCallOrder[0];
    const findAt = h.txUserFindUnique.mock.invocationCallOrder[0];
    const deleteAt = h.txUserDelete.mock.invocationCallOrder[0];
    expect(lockAt).toBeLessThan(guardAt);
    expect(lockAt).toBeLessThan(findAt);
    expect(lockAt).toBeLessThan(deleteAt);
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

// ─── J2-2 #2: community-opportunity slot release on account deletion ───────────
describe("deleteUserPreservingFinancials — community slot release (J2-2 #2)", () => {
  it("scans the departing creator's OPEN apps; with none, force-decline is a no-op (no locks, no decline)", async () => {
    await deleteUserPreservingFinancials(USER_ID);

    // The distinct-community scan runs, keyed on the departing creator + open
    // statuses only.
    expect(h.txCommunityAppFindMany).toHaveBeenCalledWith({
      where: { applicantId: USER_ID, status: { in: ["PENDING", "ACCEPTED"] } },
      select: { communityId: true },
      distinct: ["communityId"],
    });
    // No communities → NO community/membership/opportunity locks, NO decline.
    expect(h.lockLog).toHaveLength(0);
    expect(h.txCommunityAppUpdate).not.toHaveBeenCalled();
    // Deletion still proceeds.
    expect(h.txUserDelete).toHaveBeenCalledWith({ where: { id: USER_ID } });
  });

  it("force-declines an ACCEPTED app under THE ONE LOCK ORDER, BEFORE user.delete (frees the slot)", async () => {
    h.txCommunityAppFindMany.mockImplementation(
      async ({ select }: { select?: Record<string, unknown> }) =>
        select?.communityId
          ? [{ communityId: "comm-C" }] // distinct-community scan
          : [{ id: "app-1", opportunityId: "opp-1", opportunity: { title: "Gig" } }],
    );
    h.txCommunityAppFindUnique.mockResolvedValue({ status: "ACCEPTED" });
    h.txCommunityAppUpdate.mockResolvedValue({ decisionVersion: 4 });

    await deleteUserPreservingFinancials(USER_ID);

    // Locks acquired in THE ONE ORDER: community User FOR SHARE → applicant
    // BrandMembership FOR UPDATE → opportunity FOR UPDATE.
    expect(h.lockLog.map((l) => [l.table, l.mode])).toEqual([
      ["User", "FOR SHARE"],
      ["BrandMembership", "FOR UPDATE"],
      ["CommunityOpportunity", "FOR UPDATE"],
    ]);
    // The ACCEPTED app is force-DECLINED (frees the slot), remover null (system).
    expect(h.txCommunityAppUpdate).toHaveBeenCalledWith({
      where: { id: "app-1" },
      data: {
        status: "DECLINED",
        decidedAt: expect.any(Date),
        decidedByUserId: null,
        decisionVersion: { increment: 1 },
      },
      select: { decisionVersion: true },
    });
    // The decline runs BEFORE user.delete SET-NULLs applicantId (else it would
    // decline a tombstone and never free the slot).
    const declineAt = h.txCommunityAppUpdate.mock.invocationCallOrder[0];
    const userDeleteAt = h.txUserDelete.mock.invocationCallOrder[0];
    expect(declineAt).toBeLessThan(userDeleteAt);
  });

  it("processes MULTIPLE affected communities in sorted id order (deadlock-free lock graph)", async () => {
    h.txCommunityAppFindMany.mockImplementation(
      async ({ select, where }: { select?: Record<string, unknown>; where?: Record<string, unknown> }) => {
        if (select?.communityId) {
          // Returned UNSORTED — the code must sort before locking.
          return [{ communityId: "comm-zeta" }, { communityId: "comm-alpha" }];
        }
        const communityId = (where as { communityId: string }).communityId;
        return [{ id: `app-${communityId}`, opportunityId: `opp-${communityId}`, opportunity: { title: communityId } }];
      },
    );

    await deleteUserPreservingFinancials(USER_ID);

    // Community FOR SHARE locks were taken in SORTED id order.
    const communityLocks = h.lockLog
      .filter((l) => l.table === "User" && l.mode === "FOR SHARE")
      .map((l) => l.id);
    expect(communityLocks).toEqual(["comm-alpha", "comm-zeta"]);
    // Both communities' apps were declined.
    expect(h.txCommunityAppUpdate).toHaveBeenCalledTimes(2);
  });

  it("a concurrently-declined app (re-read no longer open) is skipped — the delete still commits", async () => {
    h.txCommunityAppFindMany.mockImplementation(
      async ({ select }: { select?: Record<string, unknown> }) =>
        select?.communityId
          ? [{ communityId: "comm-C" }]
          : [{ id: "app-1", opportunityId: "opp-1", opportunity: { title: "Gig" } }],
    );
    // A leader already declined it in the scan→lock window.
    h.txCommunityAppFindUnique.mockResolvedValue({ status: "DECLINED" });

    await deleteUserPreservingFinancials(USER_ID);

    expect(h.txCommunityAppUpdate).not.toHaveBeenCalled();
    expect(h.txUserDelete).toHaveBeenCalledWith({ where: { id: USER_ID } });
  });

  it("refuses (in-flight money) → NO community scan / lock / decline runs at all", async () => {
    h.payCycleFundingCount.mockResolvedValue(1);
    await expect(deleteUserPreservingFinancials(USER_ID)).rejects.toBeInstanceOf(
      InFlightPayoutError,
    );
    expect(h.txCommunityAppFindMany).not.toHaveBeenCalled();
    expect(h.txCommunityAppUpdate).not.toHaveBeenCalled();
    expect(h.lockLog).toHaveLength(0);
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
