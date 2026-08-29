/**
 * THE STRANDED-REFUND RECLAIM PASS.
 *
 * Every cancel in this feature commits the CANCELLED row and THEN refunds, in
 * FOUR separate places. If the refund throws — a worker SIGTERM mid-deploy is
 * enough — the creator is out 4 credits on a row nothing revisits: the
 * unclaimed pass reads only AVAILABLE, the abandoned pass only CLAIMED, and
 * both HTTP paths are one-shot.
 *
 * This asserts the two properties that make the reclaim safe on a MONEY path:
 * it gives the credits back EXACTLY ONCE, and a second tick is a no-op — proved
 * at BOTH layers (the `refundedAt` cursor, and the ledger bound underneath it
 * if the cursor were ever wrong).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

interface Row {
  id: string;
  creatorUserId: string;
  status: string;
  creditsCharged: number;
  refundedAt: Date | null;
  cancelledAt: Date | null;
  cancelReason: string | null;
  editorUserId: string | null;
  claimDeadlineAt: Date | null;
  deliveryDeadlineAt: Date | null;
}

let rows: Row[] = [];

/** Matches only the fields this sweep actually filters on. */
function matches(row: Row, where: Record<string, unknown>): boolean {
  for (const [key, cond] of Object.entries(where)) {
    const value = (row as unknown as Record<string, unknown>)[key];
    if (cond === null) {
      if (value !== null) return false;
    } else if (cond instanceof Date) {
      if ((value as Date | null)?.getTime() !== cond.getTime()) return false;
    } else if (typeof cond === "object") {
      const c = cond as { gt?: number; lte?: Date };
      if (c.gt !== undefined && !((value as number) > c.gt)) return false;
      if (c.lte !== undefined) {
        const v = value as Date | null;
        if (!v || v.getTime() > c.lte.getTime()) return false;
      }
    } else if (value !== cond) {
      return false;
    }
  }
  return true;
}

const client = vi.hoisted(() => ({ editRequest: {} }) as never) as unknown as {
  editRequest: {
    findMany: ReturnType<typeof vi.fn>;
    updateMany: ReturnType<typeof vi.fn>;
  };
};
Object.assign(client, {
  editRequest: {
    findMany: vi.fn(async ({ where }: { where: Record<string, unknown> }) =>
      rows.filter((r) => matches(r, where)).map((r) => ({ ...r })),
    ),
    updateMany: vi.fn(async () => ({ count: 0 })),
  },
});

vi.mock("@/lib/prisma", () => ({
  get prisma() {
    return client as never;
  },
}));

/**
 * The ledger's PER-REFERENCE BOUND, in miniature: the first refund for a
 * reference gives back the charge, every later one gives back 0. This is the
 * layer that must hold even if the `refundedAt` cursor is wrong, so the sweep
 * is tested against it rather than against a mock that always succeeds.
 */
const refundedRefs = new Set<string>();
const refunds = vi.hoisted(() => ({ fn: vi.fn() }));
const refundEditRequestCredits = refunds.fn;
refunds.fn.mockImplementation(async (id: string) => {
  const row = rows.find((r) => r.id === id);
  if (!row || row.creditsCharged <= 0) return 0;
  if (refundedRefs.has(id)) {
    // Already fully refunded: settle the cursor, hand back nothing. This
    // mirrors the real function's NOTHING_TO_REFUND branch.
    row.refundedAt = new Date();
    return 0;
  }
  refundedRefs.add(id);
  row.refundedAt = new Date();
  return row.creditsCharged;
});

vi.mock("@/lib/editor/requests", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return { ...actual, refundEditRequestCredits: refunds.fn };
});

const notify = vi.hoisted(() => ({
  notifyCreatorRequestCancelled: vi.fn(async () => true),
  notifyEditorClaimReturned: vi.fn(async () => true),
}));
vi.mock("@/lib/editor/notifications", () => notify);
const notifyCreatorRequestCancelled = notify.notifyCreatorRequestCancelled;

import { sweepEditRequestTimeouts } from "@/lib/editor/request-sweep";
import { EDIT_REQUEST_CANCEL_REASON, EDIT_REQUEST_STATUS } from "@/lib/editor/requests";

const NOW = new Date("2026-08-28T12:00:00.000Z");
const LONG_AGO = new Date("2026-08-28T11:00:00.000Z");

function strandedRow(overrides: Partial<Row> = {}): Row {
  return {
    id: "er_stranded",
    creatorUserId: "u_creator",
    status: EDIT_REQUEST_STATUS.CANCELLED,
    creditsCharged: 4,
    refundedAt: null,
    cancelledAt: LONG_AGO,
    cancelReason: EDIT_REQUEST_CANCEL_REASON.CLAIM_TIMEOUT,
    editorUserId: null,
    claimDeadlineAt: null,
    deliveryDeadlineAt: null,
    ...overrides,
  };
}

describe("sweepEditRequestTimeouts — stranded refund reclaim", () => {
  beforeEach(() => {
    rows = [];
    refundedRefs.clear();
    refundEditRequestCredits.mockClear();
    notifyCreatorRequestCancelled.mockClear();
    client.editRequest.findMany.mockClear();
  });

  it("refunds a stranded CANCELLED row exactly once, and is a no-op on a second run", async () => {
    rows = [strandedRow()];

    const first = await sweepEditRequestTimeouts(NOW);
    expect(first.reclaimedRefunds).toBe(1);
    expect(first.refundedCredits).toBe(4);
    expect(refundEditRequestCredits).toHaveBeenCalledTimes(1);
    // The creator hears about it: the original path threw BEFORE its notify.
    expect(notifyCreatorRequestCancelled).toHaveBeenCalledTimes(1);
    // The cursor is settled, which is what drains the row from the pass.
    expect(rows[0].refundedAt).not.toBeNull();

    const second = await sweepEditRequestTimeouts(NOW);
    expect(second.reclaimedRefunds).toBe(0);
    expect(second.refundedCredits).toBe(0);
    // LAYER 1: the row is no longer even selected.
    expect(refundEditRequestCredits).toHaveBeenCalledTimes(1);
    // And the creator is not told twice.
    expect(notifyCreatorRequestCancelled).toHaveBeenCalledTimes(1);
  });

  it("cannot double-refund even if the refundedAt cursor is wrong", async () => {
    // The cursor lies: the money is already back but the stamp never landed.
    rows = [strandedRow()];
    refundedRefs.add("er_stranded");

    const summary = await sweepEditRequestTimeouts(NOW);

    // LAYER 2: the ledger bound returns 0, so nothing is reclaimed and — the
    // part that matters — the creator is NOT notified of a second refund.
    expect(refundEditRequestCredits).toHaveBeenCalledTimes(1);
    expect(summary.reclaimedRefunds).toBe(0);
    expect(summary.refundedCredits).toBe(0);
    expect(notifyCreatorRequestCancelled).not.toHaveBeenCalled();
  });

  it("never touches a creator who was never charged", async () => {
    // creditsCharged 0 = a non-metered plan. There is nothing to give back, and
    // `refundedAt` would never be stamped — so without this predicate the pass
    // would re-read the same rows on every tick, forever.
    rows = [strandedRow({ id: "er_free", creditsCharged: 0 })];

    const summary = await sweepEditRequestTimeouts(NOW);

    expect(refundEditRequestCredits).not.toHaveBeenCalled();
    expect(summary.reclaimedRefunds).toBe(0);
  });

  it("leaves a just-cancelled row alone so it cannot race the in-flight refund", async () => {
    rows = [strandedRow({ cancelledAt: NOW })];

    const summary = await sweepEditRequestTimeouts(NOW);

    expect(refundEditRequestCredits).not.toHaveBeenCalled();
    expect(summary.reclaimedRefunds).toBe(0);
  });

  it("ignores a CANCELLED row that already refunded", async () => {
    rows = [strandedRow({ refundedAt: LONG_AGO })];

    const summary = await sweepEditRequestTimeouts(NOW);

    expect(refundEditRequestCredits).not.toHaveBeenCalled();
    expect(summary.reclaimedRefunds).toBe(0);
  });
});
