/**
 * ⛳ MONEY: UNDOING A LINK APPROVAL MUST GIVE THE CREDITS BACK.
 *
 * ═══ THE BUG THIS PINS ═════════════════════════════════════════════════════
 * An approval that arrives through the anonymous public review link DEBITS the
 * creator (`lib/messaging/index.ts` → `recordScheduledPostPublishable`). The
 * 30-minute hold (`LINK_APPROVAL_PUBLISH_BUFFER_MS`) then lets the brand or the
 * creator UNDO that approval — and until this file, nothing on the undo path
 * compensated. So: an anonymous holder clicks approve, credits are spent, the
 * decision is pulled back inside the window, the post returns to
 * PENDING_APPROVAL and never publishes — and the money stays gone. Nobody was
 * charged by a party we can even identify.
 *
 * ═══ WHAT "CORRECT" MEANS HERE, PRECISELY ═════════════════════════════════
 *   · REFUNDABLE is exactly the state the CAS reclaims: SCHEDULED, with the
 *     publishJobId we read. Nothing published, so nothing was delivered.
 *   · NOT REFUNDABLE once it published (PUBLISHING / PUBLISHED /
 *     PARTIALLY_PUBLISHED / FAILED all report TOO_LATE). The work is done; a
 *     give-back there would be a free post.
 *   · EXACTLY ONCE. Two independent guards, neither of which is this file's
 *     invention: the CAS itself (a second undo finds PENDING_APPROVAL and
 *     never reaches the money), and `refundCredits`' per-reference bound
 *     (Σ REFUND ≤ Σ DEBIT for the `(SCHEDULED_POST, postId)` pair).
 *   · ONE LOGICAL OPERATION. The reversal and the refund share a transaction,
 *     so a failed refund cannot leave the worst state of all — unapproved AND
 *     charged. It rolls the reclaim back and reports a failure instead.
 *
 * ═══ WHY THE TX CLIENT IS A DISTINCT DOUBLE ════════════════════════════════
 * `tx` below is deliberately NOT the same object as the `prisma` double. That is
 * what makes "the CAS and the refund are in the same transaction" a STRUCTURAL
 * assertion rather than a hopeful one: if the reclaim ever moves back onto the
 * global client, `prisma.scheduledPost.updateMany` starts receiving calls and
 * these tests fail.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  prisma: {
    $transaction: vi.fn(),
    scheduledPost: { findUnique: vi.fn(), updateMany: vi.fn() },
    postTarget: { updateMany: vi.fn() },
  },
  tx: {
    scheduledPost: { updateMany: vi.fn() },
  },
  getJob: vi.fn(),
  jobRemove: vi.fn(),
  premiumPostChargeState: vi.fn(),
  refundCreditsInTx: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/queue", () => ({ postQueue: { getJob: mocks.getJob } }));
vi.mock("@/lib/scheduling/hooks", () => ({
  SCHEDULED_POST_REF_TYPE: "SCHEDULED_POST",
  premiumPostChargeState: mocks.premiumPostChargeState,
}));
vi.mock("@/lib/credits/refund", () => ({
  refundCreditsInTx: mocks.refundCreditsInTx,
}));
const notify = vi.hoisted(() => ({ createNotification: vi.fn(async () => ({ ok: true })) }));
vi.mock("@/lib/notification-service", () => notify);

import { cancelLinkApproval } from "@/lib/review-link/cancel";

const JOB_ID = "post-p1-1753363200000";
/** What `premiumPostChargeState` derives for a post charged exactly once. */
const CHARGE_KEY = "scheduled-post:p1:POST";

function scheduledLinkPost(overrides: Record<string, unknown> = {}) {
  return {
    publishTransport: null,
    id: "p1",
    userId: "u1",
    status: "SCHEDULED",
    publishJobId: JOB_ID,
    reviewDecidedVia: "PUBLIC_LINK",
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.prisma.$transaction.mockImplementation(
    async (fn: (tx: unknown) => unknown) => fn(mocks.tx),
  );
  mocks.tx.scheduledPost.updateMany.mockResolvedValue({ count: 1 });
  mocks.prisma.postTarget.updateMany.mockResolvedValue({ count: 1 });
  mocks.getJob.mockResolvedValue({ remove: mocks.jobRemove });
  mocks.jobRemove.mockResolvedValue(undefined);
  mocks.premiumPostChargeState.mockResolvedValue({
    paid: true,
    idempotencyKey: CHARGE_KEY,
  });
  mocks.refundCreditsInTx.mockResolvedValue({
    ok: true,
    duplicate: false,
    refundedCredits: 1.5,
    balanceCredits: 88.5,
    entryId: "e1",
  });
});

describe("cancelLinkApproval — the undo refunds the approval's charge", () => {
  it("refunds the post's charge exactly once when it reclaims the row", async () => {
    mocks.prisma.scheduledPost.findUnique.mockResolvedValue(scheduledLinkPost());

    const result = await cancelLinkApproval("p1");

    expect(result).toEqual({ ok: true, outcome: "CANCELLED" });
    expect(mocks.refundCreditsInTx).toHaveBeenCalledTimes(1);

    const [txArg, input] = mocks.refundCreditsInTx.mock.calls[0];
    // Same transaction client the reclaim ran on — see the header.
    expect(txArg).toBe(mocks.tx);
    expect(input).toMatchObject({
      userId: "u1",
      refType: "SCHEDULED_POST",
      refId: "p1",
    });
    expect(notify.createNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "u1",
        type: "CREDITS_REFUNDED",
      }),
    );
  });

  it("keys the refund off the LEDGER-derived charge key, not an invented one", async () => {
    mocks.prisma.scheduledPost.findUnique.mockResolvedValue(scheduledLinkPost());

    await cancelLinkApproval("p1");

    // The house convention: `${premiumPostChargeState().idempotencyKey}:<suffix>`
    // — the same shape `refundUnplaceableScheduledPost` (`:unplaceable-refund`)
    // and the tutorial janitor (`:tutorial-cleanup-refund`) use. It is a pure
    // function of the ledger, so a retry collapses to one refund while a
    // genuinely NEW charge cycle gets a genuinely new give-back.
    const { idempotencyKey } = mocks.refundCreditsInTx.mock.calls[0][1];
    expect(idempotencyKey.startsWith(`${CHARGE_KEY}:`)).toBe(true);
    expect(idempotencyKey).not.toBe(CHARGE_KEY);

    // And it is read in the SAME transaction as the reclaim, so "what was
    // charged" and "what is being given back" are one snapshot.
    expect(mocks.premiumPostChargeState).toHaveBeenCalledWith(
      "u1",
      "p1",
      mocks.tx,
    );
  });

  it("moves a NEW charge cycle's refund to a NEW key", async () => {
    // A post charged → refunded → re-approved is charged under
    // `${key}@r${refunded}` (lib/scheduling/hooks.ts). The give-back has to
    // follow, or the second undo replay-acks as a duplicate of the first and
    // the creator keeps paying for a post that never published.
    mocks.premiumPostChargeState.mockResolvedValue({
      paid: true,
      idempotencyKey: `${CHARGE_KEY}@r1.5`,
    });
    mocks.prisma.scheduledPost.findUnique.mockResolvedValue(scheduledLinkPost());

    await cancelLinkApproval("p1");

    expect(mocks.refundCreditsInTx.mock.calls[0][1].idempotencyKey).toContain(
      "@r1.5",
    );
  });

  it("does not refund a post that never net-paid", async () => {
    // A free-rail post, or a trial-funded creator the credit system does not
    // meter. Refunding there would mint credits from nothing.
    mocks.premiumPostChargeState.mockResolvedValue({
      paid: false,
      idempotencyKey: CHARGE_KEY,
    });
    mocks.prisma.scheduledPost.findUnique.mockResolvedValue(scheduledLinkPost());

    expect(await cancelLinkApproval("p1")).toEqual({
      ok: true,
      outcome: "CANCELLED",
    });
    expect(mocks.refundCreditsInTx).not.toHaveBeenCalled();
  });
});

describe("cancelLinkApproval — refunds EXACTLY once", () => {
  it("a second undo refunds nothing: it never reaches the money", async () => {
    mocks.prisma.scheduledPost.findUnique.mockResolvedValue(scheduledLinkPost());
    await cancelLinkApproval("p1");
    expect(mocks.refundCreditsInTx).toHaveBeenCalledTimes(1);

    // The row is back at PENDING_APPROVAL now — the CAS is the first guard.
    mocks.prisma.scheduledPost.findUnique.mockResolvedValue(
      scheduledLinkPost({ status: "PENDING_APPROVAL", publishJobId: null }),
    );

    expect(await cancelLinkApproval("p1")).toEqual({
      ok: false,
      outcome: "ALREADY_CANCELLED",
    });
    expect(mocks.refundCreditsInTx).toHaveBeenCalledTimes(1);
  });

  it("an undo that LOSES the CAS race refunds nothing", async () => {
    // The winner of the race owns the give-back. A loser that refunded anyway
    // would double-refund with the winner.
    mocks.prisma.scheduledPost.findUnique
      .mockResolvedValueOnce(scheduledLinkPost())
      .mockResolvedValueOnce({ status: "PENDING_APPROVAL" });
    mocks.tx.scheduledPost.updateMany.mockResolvedValue({ count: 0 });

    expect(await cancelLinkApproval("p1")).toEqual({
      ok: false,
      outcome: "ALREADY_CANCELLED",
    });
    expect(mocks.refundCreditsInTx).not.toHaveBeenCalled();
  });
});

describe("cancelLinkApproval — the published boundary", () => {
  it("SCHEDULED is the refundable state", async () => {
    mocks.prisma.scheduledPost.findUnique.mockResolvedValue(
      scheduledLinkPost({ status: "SCHEDULED" }),
    );
    await cancelLinkApproval("p1");
    expect(mocks.refundCreditsInTx).toHaveBeenCalledTimes(1);
  });

  it.each(["PUBLISHING", "PUBLISHED", "PARTIALLY_PUBLISHED", "FAILED"])(
    "%s is past the boundary — the work is done, so no refund",
    async (status) => {
      mocks.prisma.scheduledPost.findUnique.mockResolvedValue(
        scheduledLinkPost({ status }),
      );

      expect(await cancelLinkApproval("p1")).toEqual({
        ok: false,
        outcome: "TOO_LATE",
      });
      expect(mocks.refundCreditsInTx).not.toHaveBeenCalled();
    },
  );

  it("a post whose job already went to the worker refunds nothing", async () => {
    // SCHEDULED but publishJobId null: the worker has it. TOO_LATE, no money.
    mocks.prisma.scheduledPost.findUnique.mockResolvedValue(
      scheduledLinkPost({ publishJobId: null }),
    );

    expect(await cancelLinkApproval("p1")).toEqual({
      ok: false,
      outcome: "TOO_LATE",
    });
    expect(mocks.refundCreditsInTx).not.toHaveBeenCalled();
  });

  it("an AUTHENTICATED approval is still refused before any money moves", async () => {
    mocks.prisma.scheduledPost.findUnique.mockResolvedValue(
      scheduledLinkPost({ reviewDecidedVia: null }),
    );

    expect(await cancelLinkApproval("p1")).toEqual({
      ok: false,
      outcome: "NOT_LINK_APPROVED",
    });
    expect(mocks.refundCreditsInTx).not.toHaveBeenCalled();
  });
});

describe("cancelLinkApproval — a failed refund is never reported as success", () => {
  it("reports REFUND_FAILED rather than CANCELLED when the give-back throws", async () => {
    mocks.prisma.scheduledPost.findUnique.mockResolvedValue(scheduledLinkPost());
    mocks.refundCreditsInTx.mockRejectedValue(new Error("ledger write timed out"));

    const result = await cancelLinkApproval("p1");

    expect(result).toEqual({ ok: false, outcome: "REFUND_FAILED" });
  });

  it("unwinds the reclaim with it — never 'unapproved AND charged'", async () => {
    mocks.prisma.scheduledPost.findUnique.mockResolvedValue(scheduledLinkPost());
    mocks.refundCreditsInTx.mockRejectedValue(new Error("ledger write timed out"));

    await cancelLinkApproval("p1");

    // Structural proof the two are one operation: the reclaim ran on the
    // TRANSACTION client (so the throw rolls it back), never on the global one.
    expect(mocks.tx.scheduledPost.updateMany).toHaveBeenCalledTimes(1);
    expect(mocks.prisma.scheduledPost.updateMany).not.toHaveBeenCalled();

    // And nothing downstream of the commit ran: the post is still SCHEDULED
    // with a live job, so its targets must not be walked back and the job must
    // not be pulled out of the queue.
    expect(mocks.prisma.postTarget.updateMany).not.toHaveBeenCalled();
    expect(mocks.getJob).not.toHaveBeenCalled();
  });

  it("also fails closed when refundCredits REFUSES rather than throws", async () => {
    // `refundCreditsInTx` returns `ok: false` for a bound violation it declines
    // to make an exception of. NOTHING_TO_REFUND is the one benign refusal —
    // it means the ledger says there is nothing owed — and it must NOT be
    // treated as a failure.
    mocks.prisma.scheduledPost.findUnique.mockResolvedValue(scheduledLinkPost());
    mocks.refundCreditsInTx.mockResolvedValue({
      ok: false,
      reason: "NOTHING_TO_REFUND",
      chargedCredits: 0,
      alreadyRefundedCredits: 0,
      balanceCredits: 0,
      message: "nothing was ever charged",
    });

    expect(await cancelLinkApproval("p1")).toEqual({
      ok: true,
      outcome: "CANCELLED",
    });
  });
});
