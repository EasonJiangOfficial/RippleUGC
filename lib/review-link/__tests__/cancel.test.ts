/**
 * The cancel path — the undo the 30-minute hold exists to enable.
 *
 * Proves it actually removes the BullMQ job, is idempotent, is safe when the
 * job already ran, and is scoped to LINK-sourced approvals only.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  prisma: {
    // The reclaim runs inside a transaction now — it shares one with the credit
    // refund (see cancel-refund.test.ts, which owns the money assertions and
    // uses a DISTINCT tx double to prove that). Here the same object stands in
    // for both, so every assertion below reads exactly as it always did.
    $transaction: vi.fn(),
    scheduledPost: { findUnique: vi.fn(), updateMany: vi.fn() },
    postTarget: { updateMany: vi.fn() },
  },
  getJob: vi.fn(),
  jobRemove: vi.fn(),
  premiumPostChargeState: vi.fn(),
  refundCreditsInTx: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/queue", () => ({
  postQueue: { getJob: mocks.getJob },
}));
vi.mock("@/lib/scheduling/hooks", () => ({
  SCHEDULED_POST_REF_TYPE: "SCHEDULED_POST",
  premiumPostChargeState: mocks.premiumPostChargeState,
}));
vi.mock("@/lib/credits/refund", () => ({
  refundCreditsInTx: mocks.refundCreditsInTx,
}));

import { cancelLinkApproval } from "@/lib/review-link/cancel";

const JOB_ID = "post-p1-1753363200000";

function scheduledLinkPost(overrides: Record<string, unknown> = {}) {
  return {
    publishTransport: null,
    id: "p1",
    status: "SCHEDULED",
    publishJobId: JOB_ID,
    reviewDecidedVia: "PUBLIC_LINK",
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.prisma.$transaction.mockImplementation(
    async (fn: (tx: unknown) => unknown) => fn(mocks.prisma),
  );
  mocks.prisma.scheduledPost.updateMany.mockResolvedValue({ count: 1 });
  mocks.prisma.postTarget.updateMany.mockResolvedValue({ count: 1 });
  mocks.getJob.mockResolvedValue({ remove: mocks.jobRemove });
  mocks.jobRemove.mockResolvedValue(undefined);
  // A really-charged post, refunded successfully — so these queue/CAS tests run
  // the money path rather than route around it.
  mocks.premiumPostChargeState.mockResolvedValue({
    paid: true,
    idempotencyKey: "scheduled-post:p1:POST",
  });
  mocks.refundCreditsInTx.mockResolvedValue({
    ok: true,
    duplicate: false,
    refundedCredits: 1.5,
    balanceCredits: 88.5,
    entryId: "e1",
  });
});

describe("cancelLinkApproval — the happy path", () => {
  it("reclaims the post to PENDING_APPROVAL and removes the publish job", async () => {
    mocks.prisma.scheduledPost.findUnique.mockResolvedValue(scheduledLinkPost());

    const result = await cancelLinkApproval("p1");

    expect(result).toEqual({ ok: true, outcome: "CANCELLED" });

    // DB-first: the atomic reclaim happens BEFORE Redis is touched, so we can
    // never end up with the job gone but the row still SCHEDULED.
    const cas = mocks.prisma.scheduledPost.updateMany.mock.calls[0][0];
    expect(cas.where).toEqual({
      id: "p1",
      publishTransport: null,
      status: "SCHEDULED",
      publishJobId: JOB_ID,
    });
    expect(cas.data.status).toBe("PENDING_APPROVAL");
    expect(cas.data.publishJobId).toBeNull();
    // Provenance is cleared — the decision was undone, so the post is
    // genuinely pending again rather than "approved via link".
    expect(cas.data.reviewDecidedVia).toBeNull();

    expect(mocks.getJob).toHaveBeenCalledWith(JOB_ID);
    expect(mocks.jobRemove).toHaveBeenCalledTimes(1);
    expect(
      mocks.prisma.scheduledPost.updateMany.mock.invocationCallOrder[0],
    ).toBeLessThan(mocks.getJob.mock.invocationCallOrder[0]);
  });

  it("returns the post's targets to PENDING_APPROVAL too", async () => {
    mocks.prisma.scheduledPost.findUnique.mockResolvedValue(scheduledLinkPost());
    await cancelLinkApproval("p1");
    expect(mocks.prisma.postTarget.updateMany).toHaveBeenCalledWith({
      where: { scheduledPostId: "p1", status: "SCHEDULED", scheduledPost: { publishTransport: null } },
      data: { status: "PENDING_APPROVAL" },
    });
  });

  it("guards the reclaim on the EXACT jobId so a concurrent re-approve is safe", async () => {
    mocks.prisma.scheduledPost.findUnique.mockResolvedValue(scheduledLinkPost());
    await cancelLinkApproval("p1");
    // A re-approve mints a NEW jobId; guarding on the one we read means this
    // cancel can never clobber it.
    expect(
      mocks.prisma.scheduledPost.updateMany.mock.calls[0][0].where.publishJobId,
    ).toBe(JOB_ID);
  });
});

describe("cancelLinkApproval — idempotency and safety", () => {
  it("reports ALREADY_CANCELLED for a post already back in review", async () => {
    mocks.prisma.scheduledPost.findUnique.mockResolvedValue(
      scheduledLinkPost({ status: "PENDING_APPROVAL", publishJobId: null }),
    );

    const result = await cancelLinkApproval("p1");

    expect(result).toEqual({ ok: false, outcome: "ALREADY_CANCELLED" });
    expect(mocks.prisma.scheduledPost.updateMany).not.toHaveBeenCalled();
    expect(mocks.getJob).not.toHaveBeenCalled();
  });

  it.each(["PUBLISHING", "PUBLISHED", "PARTIALLY_PUBLISHED", "FAILED"])(
    "reports TOO_LATE for a post already at %s — never tries to un-publish",
    async (status) => {
      mocks.prisma.scheduledPost.findUnique.mockResolvedValue(
        scheduledLinkPost({ status }),
      );

      const result = await cancelLinkApproval("p1");

      expect(result).toEqual({ ok: false, outcome: "TOO_LATE" });
      expect(mocks.prisma.scheduledPost.updateMany).not.toHaveBeenCalled();
    },
  );

  it("reports TOO_LATE when the CAS loses the race to the worker", async () => {
    mocks.prisma.scheduledPost.findUnique
      .mockResolvedValueOnce(scheduledLinkPost())
      .mockResolvedValueOnce({ status: "PUBLISHING" });
    mocks.prisma.scheduledPost.updateMany.mockResolvedValue({ count: 0 });

    const result = await cancelLinkApproval("p1");

    expect(result).toEqual({ ok: false, outcome: "TOO_LATE" });
    expect(mocks.getJob).not.toHaveBeenCalled();
  });

  it("reports ALREADY_CANCELLED when the CAS loses to a concurrent cancel", async () => {
    mocks.prisma.scheduledPost.findUnique
      .mockResolvedValueOnce(scheduledLinkPost())
      .mockResolvedValueOnce({ status: "PENDING_APPROVAL" });
    mocks.prisma.scheduledPost.updateMany.mockResolvedValue({ count: 0 });

    expect(await cancelLinkApproval("p1")).toEqual({
      ok: false,
      outcome: "ALREADY_CANCELLED",
    });
  });

  it("still succeeds when the job is already gone from Redis", async () => {
    mocks.prisma.scheduledPost.findUnique.mockResolvedValue(scheduledLinkPost());
    mocks.getJob.mockResolvedValue(null);

    expect(await cancelLinkApproval("p1")).toEqual({
      ok: true,
      outcome: "CANCELLED",
    });
  });

  it("still succeeds when job.remove() throws (job moved to active)", async () => {
    mocks.prisma.scheduledPost.findUnique.mockResolvedValue(scheduledLinkPost());
    mocks.jobRemove.mockRejectedValue(new Error("cannot remove active job"));

    // The row is already reclaimed and the worker re-checks status +
    // publishJobId before publishing, so a surviving job is a no-op.
    expect(await cancelLinkApproval("p1")).toEqual({
      ok: true,
      outcome: "CANCELLED",
    });
  });

  it("still succeeds when Redis itself is down", async () => {
    mocks.prisma.scheduledPost.findUnique.mockResolvedValue(scheduledLinkPost());
    mocks.getJob.mockRejectedValue(new Error("ECONNREFUSED"));

    expect(await cancelLinkApproval("p1")).toEqual({
      ok: true,
      outcome: "CANCELLED",
    });
  });
});

describe("cancelLinkApproval — scoped to link-sourced approvals", () => {
  it("refuses to unwind an AUTHENTICATED brand approval", async () => {
    // This path exists to compensate for anonymity; it must not become a
    // second, less-guarded way to undo a normal brand decision.
    mocks.prisma.scheduledPost.findUnique.mockResolvedValue(
      scheduledLinkPost({ reviewDecidedVia: null }),
    );

    const result = await cancelLinkApproval("p1");

    expect(result).toEqual({ ok: false, outcome: "NOT_LINK_APPROVED" });
    expect(mocks.prisma.scheduledPost.updateMany).not.toHaveBeenCalled();
  });

  it("404-equivalents a post that does not exist", async () => {
    mocks.prisma.scheduledPost.findUnique.mockResolvedValue(null);
    expect(await cancelLinkApproval("nope")).toEqual({
      ok: false,
      outcome: "NOT_LINK_APPROVED",
    });
  });
});
