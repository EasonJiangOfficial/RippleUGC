/**
 * lib/editor/__tests__/payout-settled-withdrawal-overpay.test.ts — D-2.
 *
 * ═══ TWO RAILS PAY THE SAME EDITOR AND NEITHER CAN SEE THE OTHER ═══════════
 * Ripple can hand an editor money two completely separate ways:
 *
 *   1. `lib/editor/withdrawal.ts` — the editor asks, the OWNER PayPals it BY
 *      HAND and marks the request SETTLED. No `EditorEarning` row is touched
 *      (it structurally cannot be: `payout-write-ownership.test.ts` reserves
 *      that table to the accrual path and the payout rail, and the
 *      `EditorEarning_paid_requires_provenance` CHECK + the UNIQUE partial
 *      index on `payoutProviderId` mean one hand-made PayPal reference could
 *      not legally stamp the N earnings a single withdrawal covers anyway).
 *   2. `lib/editor/payout.ts` — the flag-gated provider rail, driven from
 *      `POST /api/admin/editor-earnings`.
 *
 * Rail 1 leaves every underlying earning on `RECORDED`. Rail 2's whole notion
 * of "already paid" is that row's own `status`/`payoutProviderId`. So work the
 * owner has ALREADY PAID FOR BY HAND stays on the admin "unpaid / sendable"
 * list forever, and rail 2 will cheerfully send it a SECOND time.
 *
 * ⚠️ THE FIX IS NOT "MAKE SETTLE WRITE THE EARNING ROW". That is forbidden by
 * the write-ownership guard AND impossible under the provenance CHECK without a
 * migration. The fix is a GUARD IN THE ONE FUNCTION THAT MOVES MONEY, stated as
 * a per-editor conservation law:
 *
 *     Σ(already parted with)  =  Σ(PAID earnings) + Σ(committed withdrawals)
 *     a send of `a` is allowed ONLY IF  Σ(parted with) + a  ≤  Σ(earned)
 *
 * "Committed" is REQUESTED|SETTLED, the SAME pair the withdrawal lane itself
 * subtracts (`EDITOR_WITHDRAWAL_COMMITTED_STATUSES`) — an open request is money
 * already spoken for, and paying it out on the rail while the owner may still
 * settle it by hand is the same double payment one step earlier.
 *
 * FORFEITED earnings are excluded from "earned": the editor lost that money by
 * design (owner 2026-08-15), so it is not a claim the rail may pay against.
 *
 * ⚠️ NO PROVIDER IS EVER CONTACTED IN THIS FILE — both rails are module-mocked.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const db = vi.hoisted(() => ({
  editorEarning: {
    findUnique: vi.fn(),
    updateMany: vi.fn(),
    aggregate: vi.fn(),
  },
  editorWithdrawalRequest: { aggregate: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));

const rails = vi.hoisted(() => ({ wise: vi.fn(), paypal: vi.fn() }));
vi.mock("@/lib/payout/wise-payouts", () => ({
  sendWisePayoutWithCredentials: rails.wise,
}));
vi.mock("@/lib/payout/paypal-payouts", () => ({
  sendPayPalPayoutWithCredentials: rails.paypal,
}));

const creds = vi.hoisted(() => ({
  wise: vi.fn(),
  paypal: vi.fn(),
  wiseMode: vi.fn(),
}));
vi.mock("@/lib/payout/platform-credentials", () => ({
  getPlatformWiseCredentials: creds.wise,
  getPlatformPayPalCredentials: creds.paypal,
  getPlatformWiseEffectiveMode: creds.wiseMode,
}));

import { sendEditorPayout } from "../payout";

const ENABLED = { EDITOR_PAYOUT_ENABLED: "true" };
const DESTINATION = {
  rail: "WISE" as const,
  email: "editor@example.com",
  name: "Ed Itor",
};

/** The row the admin is about to send: $2.00, RECORDED, never paid. */
const EARNING = {
  id: "earn-1",
  editorUserId: "ed-1",
  amountCents: 200,
  currency: "USD",
  status: "RECORDED",
  payoutProviderId: null,
};

/**
 * Drive the three sums the guard has to consult. Keyed off the `where` actually
 * sent to Prisma so the test states the LEDGER, not the call order.
 */
function ledger(opts: {
  earnedCents: number;
  paidCents: number;
  committedWithdrawalCents: number;
}) {
  db.editorEarning.aggregate.mockImplementation(
    async (args: { where?: { status?: unknown } }) => {
      const status = args?.where?.status;
      if (status === "PAID") return { _sum: { amountCents: opts.paidCents } };
      // Anything else is the "everything this editor ever earned" bucket.
      return { _sum: { amountCents: opts.earnedCents } };
    },
  );
  db.editorWithdrawalRequest.aggregate.mockResolvedValue({
    _sum: { amountCents: opts.committedWithdrawalCents },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  db.editorEarning.findUnique.mockResolvedValue(EARNING);
  db.editorEarning.updateMany.mockResolvedValue({ count: 1 });
  creds.wise.mockReturnValue({
    configured: true,
    value: { apiToken: "tok", profileId: 42 },
  });
  creds.wiseMode.mockReturnValue({
    requestedMode: "live",
    effectiveMode: "sandbox",
    gated: true,
  });
  creds.paypal.mockReturnValue({
    configured: true,
    value: { clientId: "cid", clientSecret: "sec", mode: "sandbox" },
  });
  rails.wise.mockResolvedValue({ ok: true, transferId: 987654 });
  rails.paypal.mockResolvedValue({ ok: true, payoutBatchId: "BATCH-1" });
  // Default: a clean editor with exactly this one earning and no withdrawals.
  ledger({ earnedCents: 200, paidCents: 0, committedWithdrawalCents: 0 });
});

describe("D-2 — an earning already settled by hand is never re-paid on the rail", () => {
  it("REFUSES the send when a SETTLED withdrawal already covers this editor's earnings", async () => {
    // The owner PayPal'd the whole $2.00 by hand and marked the request SETTLED.
    // Every earning underneath it is still RECORDED — that is the defect.
    ledger({ earnedCents: 200, paidCents: 0, committedWithdrawalCents: 200 });

    const result = await sendEditorPayout("earn-1", DESTINATION, ENABLED);

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.refusal).toBe("WOULD_OVERPAY_EDITOR");

    // ⛔ THE POINT OF THE WHOLE FILE: no second payment left the building.
    expect(rails.wise).not.toHaveBeenCalled();
    expect(rails.paypal).not.toHaveBeenCalled();
    expect(db.editorEarning.updateMany).not.toHaveBeenCalled();
  });

  it("an OPEN (REQUESTED) withdrawal blocks the rail too — same money, one step earlier", async () => {
    // Not yet paid by hand, but committed: the withdrawal lane has already
    // subtracted it from the editor's available balance, and the owner may
    // settle it at any moment. Paying the rail now sets up the same double.
    ledger({ earnedCents: 200, paidCents: 0, committedWithdrawalCents: 200 });

    const result = await sendEditorPayout("earn-1", DESTINATION, ENABLED);

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.refusal).toBe("WOULD_OVERPAY_EDITOR");
    expect(rails.wise).not.toHaveBeenCalled();
  });

  it("names both numbers, so the admin can act instead of guessing", async () => {
    ledger({ earnedCents: 200, paidCents: 0, committedWithdrawalCents: 200 });

    const result = await sendEditorPayout("earn-1", DESTINATION, ENABLED);

    if (result.ok) throw new Error("unreachable");
    // The refusal has to say what is already gone and what was earned, and
    // point at the release valve (cancelling the withdrawal request).
    expect(result.error).toMatch(/200/);
    expect(result.error).toMatch(/withdraw/i);
  });
});

describe("D-2 — the guard does not block legitimate sends", () => {
  it("pays normally when the editor has no withdrawal activity at all", async () => {
    ledger({ earnedCents: 200, paidCents: 0, committedWithdrawalCents: 0 });

    const result = await sendEditorPayout("earn-1", DESTINATION, ENABLED);

    expect(result.ok).toBe(true);
    expect(rails.wise).toHaveBeenCalledTimes(1);
  });

  it("pays the UNCOVERED half when a settled withdrawal covered only part", async () => {
    // Earned $4.00 across two jobs; $2.00 was settled by hand. Exactly $2.00 of
    // room remains, and this $2.00 earning fits it precisely.
    ledger({ earnedCents: 400, paidCents: 0, committedWithdrawalCents: 200 });

    const result = await sendEditorPayout("earn-1", DESTINATION, ENABLED);

    expect(result.ok).toBe(true);
    expect(rails.wise).toHaveBeenCalledTimes(1);
  });

  it("refuses the NEXT send once the rail itself has used up the remaining room", async () => {
    // Same editor as above, one job later: $4.00 earned, $2.00 settled by hand,
    // $2.00 now PAID on the rail. There is nothing left to pay.
    ledger({ earnedCents: 400, paidCents: 200, committedWithdrawalCents: 200 });

    const result = await sendEditorPayout("earn-1", DESTINATION, ENABLED);

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.refusal).toBe("WOULD_OVERPAY_EDITOR");
    expect(rails.wise).not.toHaveBeenCalled();
  });
});

describe("D-2 — the guard reads the right rows", () => {
  it("scopes every sum to THIS editor, and excludes FORFEITED from what was earned", async () => {
    await sendEditorPayout("earn-1", DESTINATION, ENABLED);

    // Earnings: both buckets scoped to the editor who owns the row being paid.
    for (const call of db.editorEarning.aggregate.mock.calls) {
      const where = (call[0] as { where: Record<string, unknown> }).where;
      expect(where.editorUserId).toBe("ed-1");
    }
    // The "everything earned" bucket must NOT count forfeited work — the editor
    // lost that money by design, so it is not a claim the rail may pay against.
    const earnedCall = db.editorEarning.aggregate.mock.calls.find(
      (c) =>
        (c[0] as { where: { status?: unknown } }).where.status !== "PAID",
    );
    expect(earnedCall).toBeDefined();
    expect(
      (earnedCall![0] as { where: { status?: unknown } }).where.status,
    ).toEqual({ not: "FORFEITED" });

    // Withdrawals: this editor's committed rows only.
    const wCall = db.editorWithdrawalRequest.aggregate.mock.calls[0][0] as {
      where: { editorUserId: string; status: { in: string[] } };
    };
    expect(wCall.where.editorUserId).toBe("ed-1");
    expect([...wCall.where.status.in].sort()).toEqual(["REQUESTED", "SETTLED"]);
  });

  it("runs AFTER the flag gate — a disabled deployment reads nothing at all", async () => {
    const result = await sendEditorPayout("earn-1", DESTINATION, {});

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.refusal).toBe("PAYOUTS_DISABLED");
    expect(db.editorEarning.aggregate).not.toHaveBeenCalled();
    expect(db.editorWithdrawalRequest.aggregate).not.toHaveBeenCalled();
  });
});
