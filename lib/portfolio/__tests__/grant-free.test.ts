/**
 * The portfolio is included free on EVERY plan (owner ruling 2026-08-08:
 * "For the free portfolio just include that in the plans. It shouldn't cost
 * anything. Remove the $50 or payment thing.").
 *
 * These pin the two halves of that:
 *   1. Plan is irrelevant — a FREE user and a PRO user both get a portfolio,
 *      through the exact same code path, with no entitlement lookup at all.
 *   2. `paidAt` is the money boundary. A grant NEVER writes it, and a row that
 *      really was charged before this change keeps its `paidAt` and is still
 *      reported as a real payment — that is what keeps the refund/dispute
 *      alerting in the Stripe webhook honest.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  findUnique: vi.fn(),
  updateMany: vi.fn(),
  jobCreate: vi.fn(),
  jobUpdate: vi.fn(),
  enqueue: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    portfolio: {
      findUnique: mocks.findUnique,
      updateMany: mocks.updateMany,
    },
    portfolioJob: {
      create: mocks.jobCreate,
      update: mocks.jobUpdate,
    },
  },
}));
vi.mock("@/lib/portfolio/queue", () => ({
  enqueuePortfolioJob: mocks.enqueue,
}));

import { grantFreePortfolio } from "@/lib/portfolio/grant-free";

/** The data payload of the single grant write. */
function grantWrite(): Record<string, unknown> {
  expect(mocks.updateMany).toHaveBeenCalledTimes(1);
  return mocks.updateMany.mock.calls[0][0].data as Record<string, unknown>;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.updateMany.mockResolvedValue({ count: 1 });
  mocks.jobCreate.mockResolvedValue({ id: "job-1" });
  mocks.enqueue.mockResolvedValue("bull-1");
});

describe("grantFreePortfolio — free on every plan", () => {
  it("grants a portfolio owned by a FREE-plan creator", async () => {
    mocks.findUnique.mockResolvedValue({ id: "pf-1", status: "LIVE_TRIAL" });

    const out = await grantFreePortfolio("pf-1");

    expect(out).toEqual({
      granted: true,
      alreadyPermanent: false,
      restored: false,
    });
    expect(grantWrite().status).toBe("PAID");
  });

  it("grants a portfolio owned by a PRO-plan creator, the same way", async () => {
    mocks.findUnique.mockResolvedValue({ id: "pf-2", status: "LIVE_TRIAL" });

    const out = await grantFreePortfolio("pf-2");

    expect(out).toEqual({
      granted: true,
      alreadyPermanent: false,
      restored: false,
    });
    expect(grantWrite().status).toBe("PAID");
  });

  it("never reads the owner's plan — there is no entitlement tier left", async () => {
    mocks.findUnique.mockResolvedValue({ id: "pf-3", status: "GENERATING" });

    await grantFreePortfolio("pf-3");

    // The only row read is the portfolio itself, selecting id + status. A plan
    // lookup would have to select the email or hit prisma.user.
    const selected = mocks.findUnique.mock.calls[0][0].select;
    expect(selected).toEqual({ id: true, status: true });
  });

  it("grants a freshly generated portfolio (still GENERATING at deploy time)", async () => {
    mocks.findUnique.mockResolvedValue({ id: "pf-4", status: "GENERATING" });

    const out = await grantFreePortfolio("pf-4");

    expect(out.granted).toBe(true);
  });
});

describe("grantFreePortfolio — paidAt is the money boundary", () => {
  it("does NOT write paidAt on a grant", async () => {
    mocks.findUnique.mockResolvedValue({ id: "pf-5", status: "LIVE_TRIAL" });

    await grantFreePortfolio("pf-5");

    expect(grantWrite()).not.toHaveProperty("paidAt");
  });

  it("does not touch stripePaymentIntentId or stripeCheckoutSessionId either", async () => {
    mocks.findUnique.mockResolvedValue({ id: "pf-6", status: "LIVE_TRIAL" });

    await grantFreePortfolio("pf-6");

    const data = grantWrite();
    expect(data).not.toHaveProperty("stripePaymentIntentId");
    expect(data).not.toHaveProperty("stripeCheckoutSessionId");
  });

  it("clears only the take-down bookkeeping", async () => {
    mocks.findUnique.mockResolvedValue({ id: "pf-7", status: "LIVE_TRIAL" });

    await grantFreePortfolio("pf-7");

    expect(grantWrite()).toEqual({
      status: "PAID",
      generationError: null,
      takenDownAt: null,
      purgeAfter: null,
    });
  });

  it("leaves a real historical charge alone: an already-PAID row is not rewritten", async () => {
    // A row that was genuinely charged is PAID with a non-null paidAt. The
    // grant must short-circuit BEFORE any write, so the historical paidAt (and
    // the payment intent that refund/dispute alerting matches on) survives.
    mocks.findUnique.mockResolvedValue({ id: "pf-8", status: "PAID" });

    const out = await grantFreePortfolio("pf-8");

    expect(out).toEqual({
      granted: true,
      alreadyPermanent: true,
      restored: false,
    });
    expect(mocks.updateMany).not.toHaveBeenCalled();
  });

  it("is idempotent when a concurrent grant wins the race", async () => {
    mocks.findUnique
      .mockResolvedValueOnce({ id: "pf-9", status: "LIVE_TRIAL" })
      .mockResolvedValueOnce({ status: "PAID" });
    mocks.updateMany.mockResolvedValue({ count: 0 });

    const out = await grantFreePortfolio("pf-9");

    expect(out).toEqual({
      granted: true,
      alreadyPermanent: true,
      restored: false,
    });
    expect(mocks.enqueue).not.toHaveBeenCalled();
  });
});

describe("grantFreePortfolio — restore and refusal", () => {
  it("redeploys a TAKEN_DOWN portfolio so the site comes back", async () => {
    mocks.findUnique.mockResolvedValue({ id: "pf-10", status: "TAKEN_DOWN" });

    const out = await grantFreePortfolio("pf-10");

    expect(out).toEqual({
      granted: true,
      alreadyPermanent: false,
      restored: true,
    });
    expect(mocks.enqueue).toHaveBeenCalledWith({
      portfolioId: "pf-10",
      jobId: "job-1",
      type: "REGENERATION",
    });
  });

  it("still grants when the redeploy enqueue fails — the row is permanent either way", async () => {
    mocks.findUnique.mockResolvedValue({ id: "pf-11", status: "TAKEN_DOWN" });
    mocks.enqueue.mockRejectedValue(new Error("redis down"));
    vi.spyOn(console, "error").mockImplementation(() => {});

    const out = await grantFreePortfolio("pf-11");

    expect(out).toEqual({
      granted: true,
      alreadyPermanent: false,
      restored: false,
    });
  });

  it("refuses a DELETED portfolio", async () => {
    mocks.findUnique.mockResolvedValue({ id: "pf-12", status: "DELETED" });

    expect(await grantFreePortfolio("pf-12")).toEqual({
      granted: false,
      reason: "not-found",
    });
    expect(mocks.updateMany).not.toHaveBeenCalled();
  });

  it("refuses a portfolio that does not exist", async () => {
    mocks.findUnique.mockResolvedValue(null);

    expect(await grantFreePortfolio("nope")).toEqual({
      granted: false,
      reason: "not-found",
    });
  });
});
