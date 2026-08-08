/**
 * lib/portfolio/grant-free — the single write that makes a portfolio permanent.
 *
 * There is no paid variant of this any more (owner, 2026-08-08: "For the free
 * portfolio just include that in the plans. It shouldn't cost anything. Remove
 * the $50 or payment thing."), so the things worth pinning are:
 *   - it is FREE and touches no Stripe surface,
 *   - it never writes `paidAt` — that column means "money changed hands" and is
 *     what tells an ALREADY-PAID row apart from a granted one,
 *   - it restores a TAKEN_DOWN site instead of leaving it stranded (that site's
 *     only previous way back was paying $50),
 *   - it refuses to mark a not-yet-built portfolio permanent,
 *   - it is idempotent and race-safe.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const findUniqueMock = vi.fn();
const updateManyMock = vi.fn();
const jobCreateMock = vi.fn();
const jobUpdateMock = vi.fn();
const enqueueMock = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    portfolio: {
      findUnique: (a: unknown) => findUniqueMock(a),
      updateMany: (a: unknown) => updateManyMock(a),
    },
    portfolioJob: {
      create: (a: unknown) => jobCreateMock(a),
      update: (a: unknown) => jobUpdateMock(a),
    },
  },
}));

vi.mock("@/lib/portfolio/queue", () => ({
  enqueuePortfolioJob: (a: unknown) => enqueueMock(a),
}));

import { grantFreePortfolio } from "@/lib/portfolio/grant-free";

const ID = "pf_1";

describe("grantFreePortfolio", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    updateManyMock.mockResolvedValue({ count: 1 });
    jobCreateMock.mockResolvedValue({ id: "job_1" });
    enqueueMock.mockResolvedValue("bull_1");
    jobUpdateMock.mockResolvedValue({});
  });

  it("grants a LIVE_TRIAL portfolio permanently and never writes paidAt", async () => {
    findUniqueMock.mockResolvedValue({ id: ID, status: "LIVE_TRIAL" });
    const out = await grantFreePortfolio(ID);
    expect(out).toEqual({
      granted: true,
      alreadyPermanent: false,
      restored: false,
    });

    const args = updateManyMock.mock.calls[0][0] as {
      data: Record<string, unknown>;
    };
    expect(args.data.status).toBe("PAID");
    expect(args.data.takenDownAt).toBeNull();
    expect(args.data.purgeAfter).toBeNull();
    // ⚠️ The load-bearing assertion. `paidAt` is the ONLY signal that separates
    // a customer who was really charged $50 from a free grant; stamping it here
    // would make every granted portfolio look like a refundable sale and would
    // silence the webhook's charge-reversal alerting.
    expect(args.data).not.toHaveProperty("paidAt");
    expect(args.data).not.toHaveProperty("stripePaymentIntentId");
    expect(args.data).not.toHaveProperty("stripeCheckoutSessionId");
  });

  it("restores a TAKEN_DOWN portfolio by enqueuing a redeploy", async () => {
    findUniqueMock.mockResolvedValue({ id: ID, status: "TAKEN_DOWN" });
    const out = await grantFreePortfolio(ID);
    expect(out).toEqual({
      granted: true,
      alreadyPermanent: false,
      restored: true,
    });
    expect(jobCreateMock).toHaveBeenCalledTimes(1);
    expect(enqueueMock).toHaveBeenCalledWith({
      portfolioId: ID,
      jobId: "job_1",
      type: "REGENERATION",
    });
  });

  it("does NOT enqueue a redeploy for a portfolio that was merely on trial", async () => {
    findUniqueMock.mockResolvedValue({ id: ID, status: "LIVE_TRIAL" });
    await grantFreePortfolio(ID);
    expect(enqueueMock).not.toHaveBeenCalled();
  });

  it("still reports granted when the restore queue is down", async () => {
    findUniqueMock.mockResolvedValue({ id: ID, status: "TAKEN_DOWN" });
    enqueueMock.mockRejectedValue(new Error("redis down"));
    const out = await grantFreePortfolio(ID);
    expect(out).toEqual({
      granted: true,
      alreadyPermanent: false,
      restored: false,
    });
  });

  it("is idempotent for an already-permanent portfolio and writes nothing", async () => {
    findUniqueMock.mockResolvedValue({ id: ID, status: "PAID" });
    const out = await grantFreePortfolio(ID);
    expect(out).toEqual({
      granted: true,
      alreadyPermanent: true,
      restored: false,
    });
    expect(updateManyMock).not.toHaveBeenCalled();
  });

  it("does not touch an already-PAID row that a real payment created", async () => {
    // The legacy-payer case: status PAID with paidAt set. The grant must leave
    // it exactly as it is — same permanent state, nothing orphaned, nothing
    // overwritten.
    findUniqueMock.mockResolvedValue({ id: ID, status: "PAID" });
    await grantFreePortfolio(ID);
    expect(updateManyMock).not.toHaveBeenCalled();
    expect(jobCreateMock).not.toHaveBeenCalled();
  });

  it.each(["PENDING", "GENERATING", "GENERATION_FAILED"] as const)(
    "refuses to mark a %s portfolio permanent",
    async (status) => {
      findUniqueMock.mockResolvedValue({ id: ID, status });
      const out = await grantFreePortfolio(ID);
      expect(out).toEqual({ granted: false, reason: "not-ready" });
      expect(updateManyMock).not.toHaveBeenCalled();
    },
  );

  it("reports not-found for a missing or DELETED portfolio", async () => {
    findUniqueMock.mockResolvedValue(null);
    await expect(grantFreePortfolio(ID)).resolves.toEqual({
      granted: false,
      reason: "not-found",
    });
    findUniqueMock.mockResolvedValue({ id: ID, status: "DELETED" });
    await expect(grantFreePortfolio(ID)).resolves.toEqual({
      granted: false,
      reason: "not-found",
    });
    expect(updateManyMock).not.toHaveBeenCalled();
  });

  it("loses a race safely — no second redeploy is enqueued", async () => {
    findUniqueMock
      .mockResolvedValueOnce({ id: ID, status: "TAKEN_DOWN" })
      .mockResolvedValueOnce({ status: "PAID" });
    updateManyMock.mockResolvedValue({ count: 0 });
    const out = await grantFreePortfolio(ID);
    expect(out).toEqual({
      granted: true,
      alreadyPermanent: true,
      restored: false,
    });
    expect(jobCreateMock).not.toHaveBeenCalled();
    expect(enqueueMock).not.toHaveBeenCalled();
  });

  it("only ever compare-and-sets from the keepable statuses", async () => {
    findUniqueMock.mockResolvedValue({ id: ID, status: "LIVE_TRIAL" });
    await grantFreePortfolio(ID);
    const where = (updateManyMock.mock.calls[0][0] as { where: { status: { in: string[] } } })
      .where;
    expect(where.status.in.sort()).toEqual(["LIVE_TRIAL", "TAKEN_DOWN"]);
  });
});
