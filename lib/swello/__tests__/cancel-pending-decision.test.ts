/**
 * The stranded-row cancel + refund DECISION, pinned without a database.
 *
 * Owner ruling 2026-09-10: stranded `SWELLO_PENDING` posts are CANCELLED AND
 * REFUNDED. The properties tested here are the ones whose failure either loses
 * a creator's content silently or MINTS MONEY:
 *
 *   1. The rules the interactive route enforces and the rules the sweep's dry
 *      run predicts are ONE function. If they could diverge, the dry run would
 *      be a guess, and the whole "read it and believe it" contract is gone.
 *   2. THE REFUND IS DERIVED FROM THE LEDGER, NEVER FROM A PRICE. The stranded
 *      population is a MIXTURE — `createScheduledPostRow` defers the creation
 *      debit for a consenting Swello row and charges everyone else — so a row
 *      that was never charged must produce NO refund.
 *   3. The idempotency key is a pure function of the post id, byte-identical to
 *      the one the live cancellation path has always posted under. That key is
 *      the entire crash-resume story: a re-derived key that differs by one
 *      character would post a SECOND refund.
 */
import { describe, it, expect, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({ prisma: {} }));

import {
  decidePendingSwelloCancellation,
  pendingSwelloCancelRefundKey,
  previewStrandedRefund,
  explainStrandedRow,
  SCHEDULED_POST_REFUND_REF_TYPE,
  STRANDED_SWELLO_PENDING_WHERE,
  type PendingCancellationSnapshot,
} from "@/lib/swello/cancel-pending";
import { SWELLO_PENDING_TRANSPORT } from "@/lib/swello/transport-selection";
import { SCHEDULED_POST_REF_TYPE } from "@/lib/scheduling/hooks";
import type { PrismaTx } from "@/lib/credits/tx";

const USER = "user_1";

function snapshot(over: Partial<PendingCancellationSnapshot["post"]> = {}, rest: Partial<PendingCancellationSnapshot> = {}): PendingCancellationSnapshot {
  return {
    post: {
      id: "post_1",
      userId: USER,
      status: "SCHEDULED",
      publishTransport: SWELLO_PENDING_TRANSPORT,
      publishJobId: null,
      publishHandoff: null,
      videoId: "vid_1",
      editedVideoId: null,
      creativePhase: "NOT_STARTED",
      editClaimDueAt: null,
      editDeliveryDueAt: null,
      ...over,
    },
    editAssetCount: 0,
    operationCount: 0,
    targets: [{ status: "SCHEDULED", providerPostId: null, platformPostId: null, publishedAt: null }],
    editRequests: [],
    ...rest,
  };
}

const decide = (s: PendingCancellationSnapshot, o: { userId?: string; emptyOnly?: boolean } = {}) =>
  decidePendingSwelloCancellation(s, { userId: o.userId ?? USER, emptyOnly: o.emptyOnly });

describe("decidePendingSwelloCancellation — the one ruling both readers use", () => {
  it("cancels a stranded row and reports every target it will take with it", () => {
    expect(
      decide(
        snapshot({}, {
          targets: [
            { status: "SCHEDULED", providerPostId: null, platformPostId: null, publishedAt: null },
            { status: "SCHEDULED", providerPostId: null, platformPostId: null, publishedAt: null },
          ],
        }),
      ),
    ).toEqual({ action: "CANCEL", targetsToCancel: 2 });
  });

  it("does NOT require the row to be empty — the sweep never passes emptyOnly", () => {
    // A stranded row WITH footage is the creator who loses the most. Refusing
    // it would leave them stranded and out of pocket.
    const withFootage = snapshot({ videoId: "vid_1" }, { editAssetCount: 3 });
    expect(decide(withFootage).action).toBe("CANCEL");
    // The interactive route's empty-only cancellation still refuses it.
    expect(decide(withFootage, { emptyOnly: true })).toEqual({ action: "BLOCKED", reason: "HAS_FOOTAGE" });
  });

  it("refuses a row that is no longer on the pending marker, or that has a job or a hand-off", () => {
    expect(decide(snapshot({ publishTransport: null }))).toEqual({ action: "BLOCKED", reason: "NOT_PENDING" });
    expect(decide(snapshot({ publishTransport: "SWELLO" }))).toEqual({ action: "BLOCKED", reason: "NOT_PENDING" });
    expect(decide(snapshot({ publishJobId: "job_1" }))).toEqual({ action: "BLOCKED", reason: "NOT_PENDING" });
    expect(decide(snapshot({ publishHandoff: "SHEET_WRITTEN" }))).toEqual({ action: "BLOCKED", reason: "NOT_PENDING" });
  });

  it("⛔ refuses a row that has a Swello operation — it may have reached the provider", () => {
    // This outranks the CANCELLED short-circuit on purpose: a row that reached
    // Swello must be cancelled THERE, and must never be reported as "done".
    expect(decide(snapshot({}, { operationCount: 1 }))).toEqual({ action: "BLOCKED", reason: "OPERATIONS_EXIST" });
    expect(decide(snapshot({ status: "CANCELLED" }, { operationCount: 1 }))).toEqual({
      action: "BLOCKED",
      reason: "OPERATIONS_EXIST",
    });
  });

  it("reports an already-cancelled row as a no-op rather than as work", () => {
    expect(decide(snapshot({ status: "CANCELLED" }))).toEqual({ action: "ALREADY_CANCELLED" });
  });

  it("refuses anything that moved past SCHEDULED, on the post or on any target", () => {
    for (const status of ["PUBLISHING", "PUBLISHED", "PARTIALLY_PUBLISHED", "FAILED", "PENDING_APPROVAL", "REJECTED"]) {
      expect(decide(snapshot({ status }))).toEqual({ action: "BLOCKED", reason: "STATE_CHANGED" });
    }
    for (const target of [
      { status: "PUBLISHED", providerPostId: null, platformPostId: null, publishedAt: null },
      { status: "SCHEDULED", providerPostId: "p_1", platformPostId: null, publishedAt: null },
      { status: "SCHEDULED", providerPostId: null, platformPostId: "pp_1", publishedAt: null },
      { status: "SCHEDULED", providerPostId: null, platformPostId: null, publishedAt: new Date() },
    ]) {
      expect(decide(snapshot({}, { targets: [target] }))).toEqual({ action: "BLOCKED", reason: "STATE_CHANGED" });
    }
  });

  it("refuses a row an editor is holding", () => {
    expect(decide(snapshot({ editClaimDueAt: new Date() }))).toEqual({ action: "BLOCKED", reason: "EDITOR_ACTIVE" });
    expect(decide(snapshot({ editDeliveryDueAt: new Date() }))).toEqual({ action: "BLOCKED", reason: "EDITOR_ACTIVE" });
    expect(decide(snapshot({ creativePhase: "EDITING" }))).toEqual({ action: "BLOCKED", reason: "EDITOR_ACTIVE" });
  });

  it("refuses a post read for the wrong creator", () => {
    expect(decide(snapshot(), { userId: "someone_else" })).toEqual({ action: "BLOCKED", reason: "NOT_FOUND" });
  });
});

describe("the refund lineage", () => {
  it("spells the idempotency key exactly as the live cancellation always has", () => {
    // Byte-identical to the literal that lived inside the transaction. Change
    // this and a re-run posts a SECOND refund for every already-swept post.
    expect(pendingSwelloCancelRefundKey("post_1")).toBe("swello:pending-cancel:post_1");
  });

  it("uses the same refType the rest of the credit system posts scheduled-post charges against", () => {
    expect(SCHEDULED_POST_REFUND_REF_TYPE).toBe(SCHEDULED_POST_REF_TYPE);
  });

  it("defines the stranded population as exactly the pending marker", () => {
    expect(STRANDED_SWELLO_PENDING_WHERE).toEqual({ publishTransport: SWELLO_PENDING_TRANSPORT });
  });
});

/** A ledger double. `refundableCredits` reads two aggregates; guard 1 reads the
 *  key. Decimal columns answer with `.toNumber()`, exactly as Prisma's do. */
function ledger(opts: {
  account?: { id: string } | null;
  debited?: number;
  refunded?: number;
  keyed?: { creditAccountId: string; amountCredits: number } | null;
}) {
  const account = opts.account === undefined ? { id: "acct_1" } : opts.account;
  const dec = (n: number) => ({ toNumber: () => n });
  return {
    creditAccount: { findUnique: vi.fn(async () => account) },
    creditLedgerEntry: {
      aggregate: vi.fn(async (args: { where: { type: string } }) => ({
        _sum: {
          amountCredits:
            args.where.type === "DEBIT"
              ? opts.debited
                ? dec(-opts.debited)
                : null
              : opts.refunded
                ? dec(opts.refunded)
                : null,
        },
      })),
      findUnique: vi.fn(async () =>
        opts.keyed ? { creditAccountId: opts.keyed.creditAccountId, amountCredits: dec(opts.keyed.amountCredits) } : null,
      ),
    },
  } as unknown as PrismaTx;
}

describe("previewStrandedRefund — the money, read off the ledger and never from a price", () => {
  it("⛔ a row that was never charged is owed NOTHING", async () => {
    // The deferred-charge population (lib/scheduling/create.ts). Emitting a
    // refund here would be inventing money.
    expect(await previewStrandedRefund(ledger({ debited: 0 }), USER, "post_1")).toEqual({
      kind: "NEVER_CHARGED",
      chargedCredits: 0,
      alreadyRefundedCredits: 0,
    });
  });

  it("⛔ a creator with no credit account at all is owed NOTHING", async () => {
    // A plan the credit system does not meter. Same conclusion
    // `refundCreditsInTx` reaches, without touching the ledger.
    expect(await previewStrandedRefund(ledger({ account: null }), USER, "post_1")).toEqual({
      kind: "NEVER_CHARGED",
      chargedCredits: 0,
      alreadyRefundedCredits: 0,
    });
  });

  it("a charged row is owed exactly the un-refunded remainder", async () => {
    expect(await previewStrandedRefund(ledger({ debited: 1.5 }), USER, "post_1")).toEqual({
      kind: "REFUND",
      credits: 1.5,
      chargedCredits: 1.5,
      alreadyRefundedCredits: 0,
    });
    // Half-credit partials are real since per-platform pricing (2026-08-12).
    expect(await previewStrandedRefund(ledger({ debited: 1.5, refunded: 0.5 }), USER, "post_1")).toEqual({
      kind: "REFUND",
      credits: 1,
      chargedCredits: 1.5,
      alreadyRefundedCredits: 0.5,
    });
  });

  it("a row already fully refunded by another path is owed nothing more", async () => {
    expect(await previewStrandedRefund(ledger({ debited: 2, refunded: 2 }), USER, "post_1")).toEqual({
      kind: "FULLY_REFUNDED_ELSEWHERE",
      chargedCredits: 2,
      alreadyRefundedCredits: 2,
    });
  });

  it("⛳ a row this tool already refunded reads as ALREADY_REFUNDED — the crash-resume case", async () => {
    // Guard 1 in `refundCreditsInTx` acks a claimed key BEFORE the per-reference
    // bound, so the preview asks in the same order. A half-finished run must
    // never be told it still owes this creator money.
    expect(
      await previewStrandedRefund(
        ledger({ debited: 2, refunded: 2, keyed: { creditAccountId: "acct_1", amountCredits: 2 } }),
        USER,
        "post_1",
      ),
    ).toEqual({ kind: "ALREADY_REFUNDED", credits: 2, chargedCredits: 2, alreadyRefundedCredits: 2 });
  });

  it("ignores a key that belongs to a different credit account", async () => {
    // Guard 1 only acks an entry on THIS account; the preview must match, or it
    // would report a stranger's refund as this creator's.
    expect(
      await previewStrandedRefund(
        ledger({ debited: 2, keyed: { creditAccountId: "acct_OTHER", amountCredits: 2 } }),
        USER,
        "post_1",
      ),
    ).toMatchObject({ kind: "REFUND", credits: 2 });
  });
});

describe("explainStrandedRow — the sentence a support person reads", () => {
  it("names the money and the reason in every combination", () => {
    expect(
      explainStrandedRow({ action: "CANCEL", targetsToCancel: 2 }, { kind: "REFUND", credits: 1, chargedCredits: 1, alreadyRefundedCredits: 0 }),
    ).toBe("cancel the post and its 2 target(s); refund 1 credit(s) of the 1 charged");
    expect(
      explainStrandedRow({ action: "CANCEL", targetsToCancel: 1 }, { kind: "NEVER_CHARGED", chargedCredits: 0, alreadyRefundedCredits: 0 }),
    ).toContain("never charged");
    expect(
      explainStrandedRow({ action: "BLOCKED", reason: "OPERATIONS_EXIST" }, { kind: "NEVER_CHARGED", chargedCredits: 0, alreadyRefundedCredits: 0 }),
    ).toContain("cancel it there first");
    expect(
      explainStrandedRow({ action: "ALREADY_CANCELLED" }, { kind: "ALREADY_REFUNDED", credits: 1, chargedCredits: 1, alreadyRefundedCredits: 1 }),
    ).toBe("already cancelled AND refunded (1 credit(s)) — nothing left to do");
  });

  it("⛔ NEVER promises money the tool will not move", () => {
    // THE DEFECT THIS PINS, found by reading the tool's own dry run: the money
    // clause used to be written from the refund preview ALONE, so a row printed
    // under the heading "ALREADY CANCELLED ... NOT REFUNDED" still read
    // "refund 1 credit(s) of the 1 charged". A support person would have
    // promised a creator a refund this tool never posts.
    const outstanding = explainStrandedRow(
      { action: "ALREADY_CANCELLED" },
      { kind: "REFUND", credits: 1, chargedCredits: 1, alreadyRefundedCredits: 0 },
    );
    expect(outstanding).toContain("WILL NOT REFUND THEM");
    expect(outstanding).toContain("Owner decision needed");
    expect(outstanding).not.toMatch(/^cancel |; refund \d/);

    // Same for a blocked row: it is owed money and none of it moves.
    const held = explainStrandedRow(
      { action: "BLOCKED", reason: "EDITOR_ACTIVE" },
      { kind: "REFUND", credits: 2, chargedCredits: 2, alreadyRefundedCredits: 0 },
    );
    expect(held).toContain("NO MONEY MOVES");
    expect(held).toContain("2 credit(s) stay charged");
  });
});
