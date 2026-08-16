/**
 * lib/editor/__tests__/payout-failed-recovery.test.ts — D-3.
 *
 * ═══ `FAILED` WAS A BLACK HOLE ═════════════════════════════════════════════
 * `lib/editor/payout.ts` is the ONLY module allowed to write `EditorEarning`'s
 * paid states (`payout-write-ownership.test.ts`), and it only ever moved a row
 * ONE way: `RECORDED → FAILED`, when a provider DEFINITIVELY rejected the send.
 * Nothing anywhere wrote `RECORDED` back.
 *
 * A `FAILED` row was then invisible from both sides:
 *   · `GET /api/admin/editor-earnings` filtered `status: "RECORDED"`, so the
 *     admin who has to act never saw it;
 *   · `getEditorWithdrawalSummary` sums `status: "RECORDED"`, so the editor's
 *     withdrawable balance silently fell by the amount.
 *
 * The editor did the work, the money is owed, and the only route back was raw
 * SQL against production. This is a WEEK-ONE certainty once payouts turn on: a
 * mistyped PayPal address or an unsupported Wise corridor produces it.
 *
 * ⚠️ THE RECOVERY LIVES IN payout.ts AND NOWHERE ELSE, for the same reason
 * every other paid-state write does: the write-ownership guard reserves this
 * table, and a "quick fix" route elsewhere would be a second writer that skips
 * every gate. It is a BOOKKEEPING correction, not a send — it moves no money
 * and contacts no provider, so it is deliberately NOT behind
 * `EDITOR_PAYOUT_ENABLED`. Gating it there would mean the record of what Ripple
 * owes could only be repaired while the money rail is armed, which is exactly
 * backwards.
 *
 * ⚠️ NO PROVIDER IS EVER CONTACTED IN THIS FILE.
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

vi.mock("@/lib/payout/platform-credentials", () => ({
  getPlatformWiseCredentials: vi.fn(),
  getPlatformPayPalCredentials: vi.fn(),
  getPlatformWiseEffectiveMode: vi.fn(),
}));

import { reinstateFailedEditorEarning } from "../payout";

const FAILED_EARNING = {
  id: "earn-1",
  editorUserId: "ed-1",
  amountCents: 350,
  currency: "USD",
  status: "FAILED",
  payoutProviderId: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  db.editorEarning.findUnique.mockResolvedValue(FAILED_EARNING);
  db.editorEarning.updateMany.mockResolvedValue({ count: 1 });
});

describe("D-3 — a FAILED earning can be put back in play without raw SQL", () => {
  it("moves FAILED → RECORDED and reports the amount that came back", async () => {
    const result = await reinstateFailedEditorEarning("earn-1");

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("unreachable");
    expect(result.amountCents).toBe(350);

    // The write is a CAS on FAILED, so a concurrent second click cannot
    // "reinstate" a row somebody already reinstated and paid.
    expect(db.editorEarning.updateMany).toHaveBeenCalledTimes(1);
    const call = db.editorEarning.updateMany.mock.calls[0][0] as {
      where: Record<string, unknown>;
      data: Record<string, unknown>;
    };
    expect(call.where).toMatchObject({ id: "earn-1", status: "FAILED" });
    expect(call.data).toMatchObject({ status: "RECORDED" });
  });

  it("clears nothing that would fake provenance — it only moves the status", async () => {
    await reinstateFailedEditorEarning("earn-1");

    const { data } = db.editorEarning.updateMany.mock.calls[0][0] as {
      data: Record<string, unknown>;
    };
    // A FAILED row never carried provider columns (the DB CHECK keeps them NULL
    // off PAID), so this must not invent or clear a provider reference.
    expect(data).not.toHaveProperty("payoutProviderId");
    expect(data).not.toHaveProperty("payoutRail");
    expect(data).not.toHaveProperty("paidAt");
  });

  it("contacts no provider — this is bookkeeping, not a send", async () => {
    await reinstateFailedEditorEarning("earn-1");

    expect(rails.wise).not.toHaveBeenCalled();
    expect(rails.paypal).not.toHaveBeenCalled();
  });

  it("works while EDITOR_PAYOUT_ENABLED is OFF — repairing the record is not moving money", async () => {
    // No env is threaded in at all: there is no flag gate on this path, by
    // design. If somebody adds one, this goes red.
    const result = await reinstateFailedEditorEarning("earn-1");
    expect(result.ok).toBe(true);
  });
});

describe("D-3 — reinstate refuses everything that is not a FAILED row", () => {
  it("404s a row that does not exist", async () => {
    db.editorEarning.findUnique.mockResolvedValueOnce(null);

    const result = await reinstateFailedEditorEarning("nope");

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.refusal).toBe("EARNING_NOT_FOUND");
    expect(db.editorEarning.updateMany).not.toHaveBeenCalled();
  });

  it("⛔ REFUSES a PAID row — un-paying a real send would re-arm a double payment", async () => {
    db.editorEarning.findUnique.mockResolvedValueOnce({
      ...FAILED_EARNING,
      status: "PAID",
      payoutProviderId: "tr_987",
    });

    const result = await reinstateFailedEditorEarning("earn-1");

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.refusal).toBe("NOT_REINSTATABLE");
    expect(db.editorEarning.updateMany).not.toHaveBeenCalled();
  });

  it("refuses a row that is already RECORDED (nothing to recover)", async () => {
    db.editorEarning.findUnique.mockResolvedValueOnce({
      ...FAILED_EARNING,
      status: "RECORDED",
    });

    const result = await reinstateFailedEditorEarning("earn-1");

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.refusal).toBe("NOT_REINSTATABLE");
    expect(db.editorEarning.updateMany).not.toHaveBeenCalled();
  });

  it("⛔ REFUSES a FORFEITED row — the editor lost that money by design", async () => {
    // Owner 2026-08-15: "the first editor LOSES the payment in every
    // non-delivery case." Reinstating one would mint pay nobody is owed.
    db.editorEarning.findUnique.mockResolvedValueOnce({
      ...FAILED_EARNING,
      status: "FORFEITED",
    });

    const result = await reinstateFailedEditorEarning("earn-1");

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.refusal).toBe("NOT_REINSTATABLE");
    expect(db.editorEarning.updateMany).not.toHaveBeenCalled();
  });

  it("reports the lost CAS honestly rather than claiming a recovery it did not make", async () => {
    // Row read as FAILED, but a concurrent caller reinstated it first.
    db.editorEarning.updateMany.mockResolvedValueOnce({ count: 0 });

    const result = await reinstateFailedEditorEarning("earn-1");

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.refusal).toBe("NOT_REINSTATABLE");
  });
});
