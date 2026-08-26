/**
 * `grantFreePortfolio` — the single write that makes a portfolio permanent.
 *
 * The load-bearing invariant, pinned here: a GRANT NEVER WRITES `paidAt`.
 * `paidAt` means "money changed hands". Historical rows that really were
 * charged keep theirs, and that is the only thing separating a real payment
 * from a free grant for the refund/dispute alerting in the Stripe webhook.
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

/** Every `data` payload this module ever sent to prisma. */
function allWrittenData(): Record<string, unknown>[] {
  return [...updateManyMock.mock.calls, ...jobCreateMock.mock.calls, ...jobUpdateMock.mock.calls]
    .map((c) => (c[0] as { data?: Record<string, unknown> })?.data)
    .filter((d): d is Record<string, unknown> => Boolean(d));
}

beforeEach(() => {
  findUniqueMock.mockReset();
  updateManyMock.mockReset();
  jobCreateMock.mockReset();
  jobUpdateMock.mockReset();
  enqueueMock.mockReset();
});

describe("grantFreePortfolio — paidAt is never written", () => {
  it("grants a LIVE_TRIAL portfolio without touching paidAt", async () => {
    findUniqueMock.mockResolvedValue({ id: "pf-1", status: "LIVE_TRIAL" });
    updateManyMock.mockResolvedValue({ count: 1 });

    const out = await grantFreePortfolio("pf-1");

    expect(out).toEqual({ granted: true, alreadyPermanent: false, restored: false });
    expect(updateManyMock).toHaveBeenCalledTimes(1);
    const data = updateManyMock.mock.calls[0][0].data as Record<string, unknown>;
    expect(data.status).toBe("PAID");
    expect(data.takenDownAt).toBeNull();
    expect(data.purgeAfter).toBeNull();
    // The whole point.
    expect(data).not.toHaveProperty("paidAt");
    expect(data).not.toHaveProperty("stripePaymentIntentId");
    expect(data).not.toHaveProperty("stripeCheckoutSessionId");
  });

  it("writes no paidAt on ANY path, including the taken-down restore", async () => {
    findUniqueMock.mockResolvedValue({ id: "pf-2", status: "TAKEN_DOWN" });
    updateManyMock.mockResolvedValue({ count: 1 });
    jobCreateMock.mockResolvedValue({ id: "job-1" });
    enqueueMock.mockResolvedValue("bull-1");
    jobUpdateMock.mockResolvedValue({});

    const out = await grantFreePortfolio("pf-2");

    expect(out).toEqual({ granted: true, alreadyPermanent: false, restored: true });
    expect(enqueueMock).toHaveBeenCalledWith({
      portfolioId: "pf-2",
      jobId: "job-1",
      type: "REGENERATION",
    });
    for (const data of allWrittenData()) {
      expect(data).not.toHaveProperty("paidAt");
    }
  });

  it("leaves an already-permanent row completely alone — a paid row keeps its paidAt", async () => {
    // A row that really was charged is PAID with a non-null paidAt. A re-press
    // must not write anything at all, so paidAt survives untouched.
    findUniqueMock.mockResolvedValue({ id: "pf-3", status: "PAID" });

    const out = await grantFreePortfolio("pf-3");

    expect(out).toEqual({ granted: true, alreadyPermanent: true, restored: false });
    expect(updateManyMock).not.toHaveBeenCalled();
  });
});

describe("grantFreePortfolio — refusals and races", () => {
  it("refuses a portfolio that has not built yet", async () => {
    for (const status of ["PENDING", "GENERATING", "GENERATION_FAILED"]) {
      findUniqueMock.mockResolvedValue({ id: "pf-x", status });
      await expect(grantFreePortfolio("pf-x")).resolves.toEqual({
        granted: false,
        reason: "not-ready",
      });
    }
    expect(updateManyMock).not.toHaveBeenCalled();
  });

  it("refuses a missing or DELETED portfolio", async () => {
    findUniqueMock.mockResolvedValue(null);
    await expect(grantFreePortfolio("pf-gone")).resolves.toEqual({
      granted: false,
      reason: "not-found",
    });
    findUniqueMock.mockResolvedValue({ id: "pf-d", status: "DELETED" });
    await expect(grantFreePortfolio("pf-d")).resolves.toEqual({
      granted: false,
      reason: "not-found",
    });
  });

  it("does not enqueue a second redeploy when it loses the compare-and-set race", async () => {
    findUniqueMock
      .mockResolvedValueOnce({ id: "pf-4", status: "TAKEN_DOWN" })
      .mockResolvedValueOnce({ status: "PAID" });
    updateManyMock.mockResolvedValue({ count: 0 });

    const out = await grantFreePortfolio("pf-4");

    expect(out).toEqual({ granted: true, alreadyPermanent: true, restored: false });
    expect(enqueueMock).not.toHaveBeenCalled();
  });

  it("still grants when the restore redeploy cannot be enqueued", async () => {
    findUniqueMock.mockResolvedValue({ id: "pf-5", status: "TAKEN_DOWN" });
    updateManyMock.mockResolvedValue({ count: 1 });
    jobCreateMock.mockResolvedValue({ id: "job-2" });
    enqueueMock.mockRejectedValue(new Error("redis down"));
    vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(grantFreePortfolio("pf-5")).resolves.toEqual({
      granted: true,
      alreadyPermanent: false,
      restored: false,
    });
  });
});
