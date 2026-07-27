/**
 * Fix #24: two concurrent regenerate calls could both pass the pre-tx
 * `status === PENDING/GENERATING` read guard (a plain findUnique OUTSIDE any
 * lock, and `limitRegenerate` is a sliding window, not a mutex) and both flip
 * the portfolio to GENERATING + enqueue a job. The fix turns the flip itself
 * into a compare-and-set (`updateMany` re-checking the SAME status
 * precondition atomically): `count === 0` means another call already won,
 * and the loser must 409 WITHOUT creating a job or enqueueing.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const portfolioFindUniqueMock = vi.hoisted(() => vi.fn());
const topLevelJobCreateMock = vi.hoisted(() => vi.fn());
const jobUpdateMock = vi.hoisted(() => vi.fn());
const txUpdateManyMock = vi.hoisted(() => vi.fn());
const txJobCreateMock = vi.hoisted(() => vi.fn());
const txMock = vi.hoisted(() => ({
  portfolio: { updateMany: (...a: unknown[]) => txUpdateManyMock(...a) },
  portfolioJob: { create: (...a: unknown[]) => txJobCreateMock(...a) },
}));
const transactionMock = vi.hoisted(() =>
  vi.fn(async (fn: (tx: typeof txMock) => Promise<unknown>) => fn(txMock)),
);

vi.mock("@/lib/prisma", () => ({
  prisma: {
    portfolio: {
      findUnique: (...a: unknown[]) => portfolioFindUniqueMock(...a),
    },
    portfolioJob: {
      create: (...a: unknown[]) => topLevelJobCreateMock(...a),
      update: (...a: unknown[]) => jobUpdateMock(...a),
    },
    $transaction: (fn: (tx: typeof txMock) => Promise<unknown>) =>
      transactionMock(fn),
  },
}));

vi.mock("@/lib/rate-limit", () => ({ getClientIp: () => "127.0.0.1" }));

const verifyManageLinkMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/portfolio/magic-link", () => ({
  verifyManageLink: (...a: unknown[]) => verifyManageLinkMock(...a),
}));

const limitRegenerateMock = vi.hoisted(() => vi.fn());
const limitTokenVerifyMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/portfolio/rate-limit", () => ({
  limitRegenerate: (...a: unknown[]) => limitRegenerateMock(...a),
  limitTokenVerify: (...a: unknown[]) => limitTokenVerifyMock(...a),
}));

const enqueuePortfolioJobMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/portfolio/queue", () => ({
  enqueuePortfolioJob: (...a: unknown[]) => enqueuePortfolioJobMock(...a),
}));

import { POST } from "@/app/api/portfolio/[id]/regenerate/route";

function makeReq(body: unknown, token = "tok"): NextRequest {
  return new NextRequest(
    `https://rippleugc.com/api/portfolio/p1/regenerate?token=${token}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
  );
}
const params = (id = "p1") => ({ params: Promise.resolve({ id }) });

beforeEach(() => {
  vi.clearAllMocks();
  limitTokenVerifyMock.mockResolvedValue({ allowed: true });
  limitRegenerateMock.mockResolvedValue({ allowed: true });
  verifyManageLinkMock.mockResolvedValue({ portfolioId: "p1" });
  portfolioFindUniqueMock.mockResolvedValue({
    id: "p1",
    status: "READY",
    regenerationCount: 0,
    regenLimit: 5,
  });
  txUpdateManyMock.mockResolvedValue({ count: 1 });
  txJobCreateMock.mockResolvedValue({ id: "job1" });
  enqueuePortfolioJobMock.mockResolvedValue("bull-1");
  jobUpdateMock.mockResolvedValue({});
});

describe("POST /api/portfolio/[id]/regenerate — CAS race (fix #24)", () => {
  it("happy path (sole caller): flips via a CAS updateMany re-checking the status precondition, then enqueues exactly once", async () => {
    const res = await POST(
      makeReq({ feedback: "make it punchier" }),
      params(),
    );

    expect(res.status).toBe(200);
    expect(txUpdateManyMock).toHaveBeenCalledWith({
      where: { id: "p1", status: { notIn: ["PENDING", "GENERATING"] } },
      data: expect.objectContaining({ status: "GENERATING" }),
    });
    expect(txJobCreateMock).toHaveBeenCalledTimes(1);
    expect(enqueuePortfolioJobMock).toHaveBeenCalledTimes(1);
  });

  it("the LOSER of a concurrent race (CAS matches 0 rows because a winner already flipped it) gets a 409 and creates NO job / enqueues NOTHING", async () => {
    // Both racers pass the pre-tx read (status still READY in this snapshot),
    // but by the time this call's CAS runs, the winner has already flipped
    // the row — simulated directly by the CAS matching zero rows.
    txUpdateManyMock.mockResolvedValue({ count: 0 });

    const res = await POST(
      makeReq({ feedback: "make it punchier" }),
      params(),
    );

    expect(res.status).toBe(409);
    const body = await res.json();
    expect(typeof body.error).toBe("string");
    expect(txJobCreateMock).not.toHaveBeenCalled();
    expect(enqueuePortfolioJobMock).not.toHaveBeenCalled();
    expect(jobUpdateMock).not.toHaveBeenCalled();
  });

  it("still 409s via the pre-tx read guard when the snapshot already shows GENERATING (existing behavior, unrelated to the CAS) — never reaches the transaction", async () => {
    portfolioFindUniqueMock.mockResolvedValue({
      id: "p1",
      status: "GENERATING",
      regenerationCount: 0,
      regenLimit: 5,
    });

    const res = await POST(
      makeReq({ feedback: "make it punchier" }),
      params(),
    );

    expect(res.status).toBe(409);
    expect(transactionMock).not.toHaveBeenCalled();
  });
});
