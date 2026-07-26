/**
 * D7 — ATOMIC manual reorder of roadmap steps.
 *
 * The owner's words: "for the roadmap I want you to update it so I can drag the
 * roadmap items and rearrange them manually, like the order of them".
 *
 * The design constraint being tested is the CONCURRENCY one: a single request
 * carries the FULL new order and rewrites every row in one transaction, so two
 * racing reorders can only ever resolve to one of the two submitted orders. A
 * partial payload is rejected rather than merged, because merging is exactly how
 * interleaved writes produce an order neither client asked for.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    roadmap: { findUnique: vi.fn(), create: vi.fn() },
    roadmapStep: { findMany: vi.fn(), update: vi.fn() },
    roadmapStepProgress: { updateMany: vi.fn() },
    $transaction: vi.fn((ops: unknown[]) => Promise.all(ops)),
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/community/roadmap-completion", () => ({
  recordRoadmapCompletion: vi.fn(),
  RoadmapFieldValidationError: class extends Error {},
}));

import { reorderRoadmapSteps } from "@/lib/community/roadmap";

/** The roadmap's stored steps, in creation order. */
function primeSteps(steps: { id: string; week: number }[]) {
  prismaMock.roadmap.findUnique.mockResolvedValue({ id: "rm-1", brandId: "b1" });
  prismaMock.roadmapStep.findMany.mockResolvedValue(steps);
}
/** The (id → sortOrder) the transaction actually wrote. */
function writtenSortOrders(): Record<string, number> {
  const out: Record<string, number> = {};
  for (const call of prismaMock.roadmapStep.update.mock.calls) {
    const arg = call[0] as { where: { id: string }; data: { sortOrder: number } };
    out[arg.where.id] = arg.data.sortOrder;
  }
  return out;
}

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.roadmapStep.update.mockImplementation((a: unknown) => Promise.resolve(a));
  prismaMock.$transaction.mockImplementation((ops: unknown[]) => Promise.all(ops));
});

describe("reorderRoadmapSteps — a complete order produces a dense, gap-free numbering", () => {
  it("assigns 0..n-1 in the submitted order", async () => {
    primeSteps([
      { id: "a", week: 1 },
      { id: "b", week: 1 },
      { id: "c", week: 1 },
    ]);

    const res = await reorderRoadmapSteps("b1", [{ id: "c" }, { id: "a" }, { id: "b" }]);

    expect(res.ok).toBe(true);
    expect(writtenSortOrders()).toEqual({ c: 0, a: 1, b: 2 });
  });

  it("writes every row inside ONE transaction (not N racing per-item writes)", async () => {
    primeSteps([
      { id: "a", week: 1 },
      { id: "b", week: 1 },
    ]);

    await reorderRoadmapSteps("b1", [{ id: "b" }, { id: "a" }]);

    expect(prismaMock.$transaction).toHaveBeenCalledTimes(1);
    const ops = prismaMock.$transaction.mock.calls[0][0] as unknown[];
    expect(ops).toHaveLength(2);
  });

  // Two concurrent reorders both UPDATE all N rows. If they took row locks in
  // PAYLOAD order they could lock the same rows in opposite sequences and
  // deadlock; issuing them sorted by id makes that impossible.
  it("issues the row updates in a STABLE id order regardless of the payload order (deadlock-free)", async () => {
    primeSteps([
      { id: "a", week: 1 },
      { id: "b", week: 1 },
      { id: "c", week: 1 },
    ]);

    await reorderRoadmapSteps("b1", [{ id: "c" }, { id: "b" }, { id: "a" }]);

    const order = prismaMock.roadmapStep.update.mock.calls.map(
      (c) => (c[0] as { where: { id: string } }).where.id,
    );
    expect(order).toEqual(["a", "b", "c"]);
  });

  it("a reorder that changes nothing still renumbers densely (idempotent)", async () => {
    primeSteps([
      { id: "a", week: 1 },
      { id: "b", week: 1 },
    ]);

    await reorderRoadmapSteps("b1", [{ id: "a" }, { id: "b" }]);
    expect(writtenSortOrders()).toEqual({ a: 0, b: 1 });
  });
});

describe("reorderRoadmapSteps — CONCURRENT reorders resolve to one complete order, never an interleave", () => {
  it("the later of two full-order writes wins outright on every row", async () => {
    const steps = [
      { id: "a", week: 1 },
      { id: "b", week: 1 },
      { id: "c", week: 1 },
    ];

    // Client 1 drags C to the front.
    primeSteps(steps);
    await reorderRoadmapSteps("b1", [{ id: "c" }, { id: "a" }, { id: "b" }]);
    const first = writtenSortOrders();
    expect(first).toEqual({ c: 0, a: 1, b: 2 });

    // Client 2, working from the same stale view, drags B to the front. Because
    // it also submits the COMPLETE order, its transaction rewrites all three
    // rows — so the final state is entirely client 2's order, with no row left
    // carrying client 1's numbering.
    vi.clearAllMocks();
    prismaMock.roadmapStep.update.mockImplementation((a: unknown) => Promise.resolve(a));
    prismaMock.$transaction.mockImplementation((ops: unknown[]) => Promise.all(ops));
    primeSteps(steps);
    await reorderRoadmapSteps("b1", [{ id: "b" }, { id: "c" }, { id: "a" }]);
    const second = writtenSortOrders();

    expect(second).toEqual({ b: 0, c: 1, a: 2 });
    // Every step was reassigned — no survivor from the losing order.
    expect(Object.keys(second).sort()).toEqual(["a", "b", "c"]);
    // And the result is a valid total order: a permutation of 0..n-1.
    expect(Object.values(second).sort()).toEqual([0, 1, 2]);
  });

  it("REJECTS a partial order rather than merging it (the interleave hazard)", async () => {
    primeSteps([
      { id: "a", week: 1 },
      { id: "b", week: 1 },
      { id: "c", week: 1 },
    ]);

    const res = await reorderRoadmapSteps("b1", [{ id: "a" }, { id: "b" }]);

    expect(res).toEqual({
      ok: false,
      reason: "incomplete_order",
      expected: 3,
      received: 2,
    });
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
    expect(prismaMock.roadmapStep.update).not.toHaveBeenCalled();
  });

  it("REJECTS a duplicated id (would otherwise leave a gap in the numbering)", async () => {
    primeSteps([
      { id: "a", week: 1 },
      { id: "b", week: 1 },
    ]);

    const res = await reorderRoadmapSteps("b1", [{ id: "a" }, { id: "a" }]);

    expect(res.ok).toBe(false);
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });

  it("REJECTS an id that is not in this roadmap (cross-tenant id gets the same answer as a partial payload — no existence oracle)", async () => {
    primeSteps([
      { id: "a", week: 1 },
      { id: "b", week: 1 },
    ]);

    const res = await reorderRoadmapSteps("b1", [{ id: "a" }, { id: "other-orgs-step" }]);

    expect(res).toEqual({
      ok: false,
      reason: "incomplete_order",
      expected: 2,
      received: 2,
    });
    expect(prismaMock.roadmapStep.update).not.toHaveBeenCalled();
  });
});

describe("reorderRoadmapSteps — a step deleted mid-flight is a STALE order, not a crash", () => {
  it("maps Prisma's P2025 to a recoverable stale_order result instead of throwing", async () => {
    primeSteps([
      { id: "a", week: 1 },
      { id: "b", week: 1 },
    ]);
    // The step vanished between the findMany and the transaction, so one
    // `update` matches nothing. The whole transaction rolls back — nothing was
    // written — and the caller's remedy is to reload, not to see a 500.
    const notFound = Object.assign(new Error("Record to update not found."), {
      code: "P2025",
    });
    prismaMock.$transaction.mockRejectedValue(notFound);

    const res = await reorderRoadmapSteps("b1", [{ id: "b" }, { id: "a" }]);

    expect(res).toEqual({
      ok: false,
      reason: "stale_order",
      expected: 2,
      received: 2,
    });
  });

  it("does NOT swallow a genuine database error", async () => {
    primeSteps([{ id: "a", week: 1 }]);
    prismaMock.$transaction.mockRejectedValue(new Error("db connection lost"));

    await expect(reorderRoadmapSteps("b1", [{ id: "a" }])).rejects.toThrow(
      "db connection lost",
    );
  });
});

describe("reorderRoadmapSteps — cross-week drags", () => {
  it("applies a new week in the SAME atomic write", async () => {
    primeSteps([
      { id: "a", week: 1 },
      { id: "b", week: 1 },
    ]);

    await reorderRoadmapSteps("b1", [{ id: "a" }, { id: "b", week: 2 }]);

    const bUpdate = prismaMock.roadmapStep.update.mock.calls.find(
      (c) => (c[0] as { where: { id: string } }).where.id === "b",
    )![0] as { data: { week?: number; sortOrder: number } };
    expect(bUpdate.data.week).toBe(2);
    expect(bUpdate.data.sortOrder).toBe(1);
  });

  it("clears the reminder bookkeeping ONLY for steps whose week actually moved", async () => {
    primeSteps([
      { id: "a", week: 1 },
      { id: "b", week: 1 },
    ]);

    const res = await reorderRoadmapSteps("b1", [
      { id: "a", week: 1 }, // unchanged
      { id: "b", week: 3 }, // moved
    ]);

    expect(res).toEqual({ ok: true, movedWeekStepIds: ["b"] });
    expect(prismaMock.roadmapStepProgress.updateMany).toHaveBeenCalledWith({
      where: { stepId: { in: ["b"] } },
      data: { dueReminderSentAt: null, overdueSentAt: null },
    });
  });

  it("does not touch reminder bookkeeping on a pure within-week reorder", async () => {
    primeSteps([
      { id: "a", week: 1 },
      { id: "b", week: 1 },
    ]);

    const res = await reorderRoadmapSteps("b1", [{ id: "b" }, { id: "a" }]);

    expect(res).toEqual({ ok: true, movedWeekStepIds: [] });
    expect(prismaMock.roadmapStepProgress.updateMany).not.toHaveBeenCalled();
  });
});
