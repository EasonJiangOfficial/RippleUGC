/**
 * lib/__tests__/user-delete-editor-earnings.test.ts — D-5.
 *
 * ═══ DELETING AN EDITOR SILENTLY DESTROYED THE RECORD OF MONEY OWED ════════
 * `prisma/schema.prisma`:
 *
 *     EditorEarning.editor            → onDelete: Cascade
 *     EditorWithdrawalRequest.editor  → onDelete: Cascade
 *
 * (`EditorEarning.request` is `onDelete: Restrict` precisely so an accrual
 * survives its EditRequest being tidied up — "deleting a request that owes an
 * editor money should FAIL LOUDLY, not silently erase the debt." The EDITOR
 * side had no such protection.)
 *
 * `assertNoInFlightPayouts` counted `payoutTransfer`, `payCycleFunding` and the
 * escrow buckets. The string `Earning` did not appear in `lib/user-delete.ts`
 * at all. So one click in Settings — the ordinary self-serve account delete —
 * cascaded away every unpaid `EditorEarning` and every open withdrawal request,
 * with no error, no alert and no audit trail. The editor's money simply
 * stopped existing.
 *
 * ═══ WHY REFUSING BEATS CHANGING THE CASCADE ═══════════════════════════════
 * Flipping the FK to `Restrict` needs a migration, and it would turn this into
 * a raw Postgres constraint violation surfacing as a 500 — the same failure
 * mode `EscrowFundsInFlightError` exists to convert into a clean typed 409.
 * Refusing in the SHARED guard is the smaller, safer change: both the route
 * pre-check (`assertUserDeletable`) and the AUTHORITATIVE in-transaction check
 * inside `deleteUserPreservingFinancials` route through that one function, so
 * one guard covers every caller — `app/api/user/delete`, `app/api/brand/delete`,
 * `app/api/admin/users` and `app/api/admin/brands` — with no edit to any of them.
 *
 * The new error SUBCLASSES `InFlightPayoutError` for exactly that reason: every
 * one of those routes already narrows its catch on `instanceof
 * InFlightPayoutError` → 409, so they surface this message unchanged.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  payoutTransferCount: vi.fn(),
  payCycleFundingCount: vi.fn(),
  escrowAccountFindUnique: vi.fn(),
  escrowReservationCount: vi.fn(),
  editorEarningCount: vi.fn(),
  /**
   * The CREATOR-side arm added by RUGC-B-P1-03, which counts EditorEarnings
   * hanging off the user's OWN EditRequests. It shares the `editorEarning.count`
   * delegate with the editor-side arm above, so the fake DISPATCHES ON `where`:
   * a mock that answered one number for every shape could not tell a query
   * scoped to `editorUserId` from one scoped to `request`, and every assertion
   * about the editor-side predicate below would be satisfiable by the wrong
   * query.
   */
  creatorRequestEarningCount: vi.fn(),
  /** RUGC-B-P1-03 — the creator-side OUTSTANDING-editing-job guard. Present on
   *  the fake because `assertNoInFlightPayouts` genuinely calls it; a fake that
   *  omits a delegate the production code uses is not a lighter fake, it is a
   *  fake that cannot run the code. */
  editRequestCount: vi.fn(),
  editorWithdrawalRequestCount: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    payoutTransfer: { count: (...a: unknown[]) => h.payoutTransferCount(...a) },
    payCycleFunding: { count: (...a: unknown[]) => h.payCycleFundingCount(...a) },
    escrowAccount: {
      findUnique: (...a: unknown[]) => h.escrowAccountFindUnique(...a),
    },
    escrowReservation: {
      count: (...a: unknown[]) => h.escrowReservationCount(...a),
    },
    editorEarning: {
      count: (args: { where: Record<string, unknown> }) =>
        "request" in args.where
          ? h.creatorRequestEarningCount(args)
          : h.editorEarningCount(args),
    },
    editRequest: { count: (...a: unknown[]) => h.editRequestCount(...a) },
    editorWithdrawalRequest: {
      count: (...a: unknown[]) => h.editorWithdrawalRequestCount(...a),
    },
  },
}));

vi.mock("@/lib/alerts/record", () => ({ recordAlert: vi.fn() }));

import {
  assertUserDeletable,
  InFlightPayoutError,
  EditorEarningsUnpaidError,
} from "@/lib/user-delete";

const EDITOR_ID = "editor-1";

beforeEach(() => {
  vi.clearAllMocks();
  // A clean slate everywhere else, so any refusal below is unambiguously the
  // editor-money guard and not a leftover from the pre-existing checks.
  h.payoutTransferCount.mockResolvedValue(0);
  h.payCycleFundingCount.mockResolvedValue(0);
  h.escrowAccountFindUnique.mockResolvedValue(null);
  h.escrowReservationCount.mockResolvedValue(0);
  h.editorEarningCount.mockResolvedValue(0);
  h.creatorRequestEarningCount.mockResolvedValue(0);
  h.editRequestCount.mockResolvedValue(0);
  h.editorWithdrawalRequestCount.mockResolvedValue(0);
});

describe("D-5 — an editor who is owed money cannot be deleted", () => {
  it("REFUSES while an unpaid EditorEarning exists", async () => {
    h.editorEarningCount.mockResolvedValue(3);

    await expect(assertUserDeletable(EDITOR_ID)).rejects.toBeInstanceOf(
      EditorEarningsUnpaidError,
    );
  });

  it("REFUSES while an OPEN withdrawal request exists", async () => {
    h.editorWithdrawalRequestCount.mockResolvedValue(1);

    await expect(assertUserDeletable(EDITOR_ID)).rejects.toBeInstanceOf(
      EditorEarningsUnpaidError,
    );
  });

  it("the refusal is an InFlightPayoutError, so all four delete routes 409 unchanged", async () => {
    h.editorEarningCount.mockResolvedValue(1);

    // Every caller narrows on the BASE class; subclassing is what makes this
    // new failure mode correct in routes this change never touched.
    await expect(assertUserDeletable(EDITOR_ID)).rejects.toBeInstanceOf(
      InFlightPayoutError,
    );
  });

  it("says what is owed and what to do about it", async () => {
    h.editorEarningCount.mockResolvedValue(2);
    h.editorWithdrawalRequestCount.mockResolvedValue(1);

    const err = await assertUserDeletable(EDITOR_ID).catch((e: Error) => e);

    expect(err).toBeInstanceOf(EditorEarningsUnpaidError);
    // The counts, so the owner knows the size of what they are about to lose...
    expect((err as Error).message).toMatch(/2/);
    expect((err as Error).message).toMatch(/1/);
    // ...and the way out, rather than a dead end.
    expect((err as Error).message).toMatch(/editor/i);
  });
});

describe("D-5 — the guard counts the right rows", () => {
  it("counts only THIS editor's RECORDED/FAILED earnings — never PAID, never FORFEITED", async () => {
    await assertUserDeletable(EDITOR_ID);

    expect(h.editorEarningCount).toHaveBeenCalledTimes(1);
    const where = (
      h.editorEarningCount.mock.calls[0][0] as {
        where: { editorUserId: string; status: { in: string[] } };
      }
    ).where;
    expect(where.editorUserId).toBe(EDITOR_ID);
    // PAID is money that already left — deleting the account does not un-send
    // it. FORFEITED is money the editor lost by design. Neither blocks a
    // delete; only what is still OWED does. FAILED is owed: the send was
    // definitively rejected, so Ripple still has to pay it.
    expect([...where.status.in].sort()).toEqual(["FAILED", "RECORDED"]);
  });

  it("counts only OPEN (REQUESTED) withdrawal requests for this editor", async () => {
    await assertUserDeletable(EDITOR_ID);

    expect(h.editorWithdrawalRequestCount).toHaveBeenCalledTimes(1);
    const where = (
      h.editorWithdrawalRequestCount.mock.calls[0][0] as {
        where: { editorUserId: string; status: string };
      }
    ).where;
    expect(where.editorUserId).toBe(EDITOR_ID);
    // SETTLED/CANCELLED are terminal history; they must not wedge an account
    // shut forever.
    expect(where.status).toBe("REQUESTED");
  });
});

describe("D-5 — an editor with nothing owed still deletes cleanly", () => {
  it("allows the delete when every bucket is empty", async () => {
    await expect(assertUserDeletable(EDITOR_ID)).resolves.toBeUndefined();
  });

  it("allows the delete when the only earnings are PAID or FORFEITED", async () => {
    // The scoped count returns 0 because those statuses are outside the filter
    // — proven by the predicate assertion above.
    h.editorEarningCount.mockResolvedValue(0);
    h.editorWithdrawalRequestCount.mockResolvedValue(0);

    await expect(assertUserDeletable(EDITOR_ID)).resolves.toBeUndefined();
  });
});
