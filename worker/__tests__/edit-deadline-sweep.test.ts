/**
 * worker/edit-deadline-sweep.ts — the tick that bounds the editor hold.
 *
 * Two things this file exists to prove:
 *   1. The sweep scans with the NULL-SAFE clause from lib/editor/deadlines.ts.
 *      A sweep written `WHERE NOT (col > now())` matches NOTHING (NULL fails
 *      both comparisons) and fails silently forever; asserting the sweep uses
 *      the shared builder puts it behind that module's shape pin.
 *   2. The sweep NEVER touches creativePhase, status or a video pointer. It is
 *      not a publish gate, and lib/posts/editor-hold.ts stays the single
 *      authority on the hold.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mockFindMany = vi.hoisted(() => vi.fn());
const mockUpdateMany = vi.hoisted(() => vi.fn());
const mockEscalationCreate = vi.hoisted(() => vi.fn());
const mockTransaction = vi.hoisted(() =>
  vi.fn(async (ops: unknown[]) => Promise.all(ops as Promise<unknown>[])),
);

/**
 * `updateMany` is modelled as a LAZY thenable, because that is what Prisma
 * actually returns: a PrismaPromise runs its query only when awaited or when
 * $transaction executes it. An eager mock would record a write for a
 * transaction that ROLLED BACK, which is exactly the case these tests measure.
 */
function lazy(run: () => unknown) {
  return {
    then: (
      onOk?: (v: unknown) => unknown,
      onErr?: (e: unknown) => unknown,
    ) => Promise.resolve().then(run).then(onOk, onErr),
  };
}

vi.mock("@/lib/prisma", () => ({
  prisma: {
    scheduledPost: {
      findMany: (...a: unknown[]) => mockFindMany(...a),
      updateMany: (...a: unknown[]) => lazy(() => mockUpdateMany(...a)),
    },
    editorEscalation: { create: (...a: unknown[]) => mockEscalationCreate(...a) },
    $transaction: (...a: unknown[]) => mockTransaction(...(a as [unknown[]])),
  },
}));

const mockCreateNotification = vi.hoisted(() => vi.fn());
vi.mock("@/lib/notification-service", () => ({
  createNotification: (...a: unknown[]) => mockCreateNotification(...a),
}));

import { runEditDeadlineSweep } from "@/worker/edit-deadline-sweep";
import { overdueDeadlineWhere } from "@/lib/editor/deadlines";

const NOW = new Date("2026-08-21T12:00:00.000Z");
const HOUR = 60 * 60 * 1000;

function overdueClaimPost(overrides: Record<string, unknown> = {}) {
  return {
    id: "post-1",
    userId: "creator-1",
    editClaimDueAt: new Date(NOW.getTime() - HOUR),
    editDeliveryDueAt: null,
    editRevisionCount: 0,
    description: "Coffee routine",
    script: null,
    campaign: { brandId: "brand-1" },
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockFindMany.mockResolvedValue([]);
  mockUpdateMany.mockResolvedValue({ count: 1 });
  mockEscalationCreate.mockReturnValue({ id: "esc-1" });
  mockTransaction.mockImplementation(async (ops: unknown[]) =>
    Promise.all(ops as Promise<unknown>[]),
  );
  mockCreateNotification.mockResolvedValue({ ok: true });
});

describe("runEditDeadlineSweep — the scan", () => {
  it("scans with the shared NULL-safe clause, so a NULL clock is never overdue", async () => {
    await runEditDeadlineSweep(NOW);
    expect(mockFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: overdueDeadlineWhere(NOW) }),
    );
    // Belt and braces: the actual clause the sweep sent, spelled out.
    const where = mockFindMany.mock.calls[0][0].where;
    expect(where.editDeadlineMissedAt).toBeNull();
    expect(where.OR).toEqual([
      { editClaimDueAt: { lt: NOW } },
      { editDeliveryDueAt: { lt: NOW } },
    ]);
  });

  it("is bounded and oldest-first so one backlog cannot monopolize the tick", async () => {
    await runEditDeadlineSweep(NOW);
    const args = mockFindMany.mock.calls[0][0];
    expect(args.take).toBeGreaterThan(0);
    expect(args.orderBy).toEqual({ createdAt: "asc" });
  });

  it("does nothing at all when nothing is overdue", async () => {
    const r = await runEditDeadlineSweep(NOW);
    expect(r).toEqual({ scanned: 0, escalated: 0, alreadyEscalated: 0 });
    expect(mockTransaction).not.toHaveBeenCalled();
    expect(mockCreateNotification).not.toHaveBeenCalled();
  });
});

describe("runEditDeadlineSweep — a blown claim clock", () => {
  it("raises ONE escalation, stamps the marker, and notifies the creator", async () => {
    mockFindMany.mockResolvedValue([overdueClaimPost()]);

    const r = await runEditDeadlineSweep(NOW);

    expect(r).toEqual({ scanned: 1, escalated: 1, alreadyEscalated: 0 });
    expect(mockEscalationCreate).toHaveBeenCalledTimes(1);
    expect(mockEscalationCreate.mock.calls[0][0].data).toMatchObject({
      scheduledPostId: "post-1",
      brandId: "brand-1",
      reason: "CLAIM_TIMEOUT",
      status: "OPEN",
      revisionNumber: 0,
      // NULL raiser = the sweep, not a human.
      raisedByUserId: null,
      dedupeKey: "claim-timeout:post-1:0",
    });
    expect(mockCreateNotification).toHaveBeenCalledTimes(1);
    expect(mockCreateNotification.mock.calls[0][0]).toMatchObject({
      userId: "creator-1",
      linkUrl: "/editing",
    });
  });

  it("labels a blown DELIVERY clock as DELIVERY_TIMEOUT on the round it is in", async () => {
    mockFindMany.mockResolvedValue([
      overdueClaimPost({
        editClaimDueAt: null,
        editDeliveryDueAt: new Date(NOW.getTime() - HOUR),
        editRevisionCount: 2,
      }),
    ]);

    await runEditDeadlineSweep(NOW);

    expect(mockEscalationCreate.mock.calls[0][0].data).toMatchObject({
      reason: "DELIVERY_TIMEOUT",
      revisionNumber: 2,
      dedupeKey: "delivery-timeout:post-1:2",
    });
  });

  it("routes an org-less post to the admin queue (brandId null), not to nowhere", async () => {
    mockFindMany.mockResolvedValue([overdueClaimPost({ campaign: null })]);
    await runEditDeadlineSweep(NOW);
    expect(mockEscalationCreate.mock.calls[0][0].data.brandId).toBeNull();
  });
});

describe("runEditDeadlineSweep — it is NOT a publish gate", () => {
  it("writes ONLY editDeadlineMissedAt on the post, and nothing else", async () => {
    mockFindMany.mockResolvedValue([overdueClaimPost()]);

    await runEditDeadlineSweep(NOW);

    expect(mockUpdateMany).toHaveBeenCalledTimes(1);
    const call = mockUpdateMany.mock.calls[0][0];
    expect(Object.keys(call.data)).toEqual(["editDeadlineMissedAt"]);
    expect(call.data.editDeadlineMissedAt).toEqual(NOW);
    // Guarded on the marker still being NULL — two concurrent ticks cannot both
    // count the same row as newly escalated.
    expect(call.where).toEqual({ id: "post-1", editDeadlineMissedAt: null });
  });
});

describe("runEditDeadlineSweep — idempotency", () => {
  it("a dedupeKey collision still stamps the marker, so the row stops being re-read forever", async () => {
    mockFindMany.mockResolvedValue([overdueClaimPost()]);
    mockTransaction.mockRejectedValueOnce(
      Object.assign(new Error("duplicate"), { code: "P2002" }),
    );

    const r = await runEditDeadlineSweep(NOW);

    expect(r).toEqual({ scanned: 1, escalated: 0, alreadyEscalated: 1 });
    // The transaction rolled back (so its own stamp never ran) and the marker
    // is stamped on its own — otherwise this row is re-read every tick forever.
    expect(mockUpdateMany).toHaveBeenCalledTimes(1);
    expect(mockUpdateMany.mock.calls[0][0].data).toEqual({
      editDeadlineMissedAt: NOW,
    });
    // Nobody is told twice about an escalation that was already open.
    expect(mockCreateNotification).not.toHaveBeenCalled();
  });

  it("isolates a non-P2002 failure — one bad row never stops the tick", async () => {
    mockFindMany.mockResolvedValue([
      overdueClaimPost({ id: "post-bad" }),
      overdueClaimPost({ id: "post-good" }),
    ]);
    mockTransaction.mockRejectedValueOnce(new Error("connection lost"));

    const r = await runEditDeadlineSweep(NOW);

    expect(r).toMatchObject({ scanned: 2, escalated: 1 });
    // The failed row keeps a NULL marker (its transaction rolled back), so the
    // next tick retries it; only the good row got stamped.
    expect(mockUpdateMany).toHaveBeenCalledTimes(1);
    expect(mockUpdateMany.mock.calls[0][0].where.id).toBe("post-good");
  });
});

/**
 * THE NON-NEGOTIABLE, pinned at the source: `lib/posts/editor-hold.ts` is the
 * SINGLE authority on whether a post is held at an editor, and the deadline
 * columns are not part of that answer. If a fourth hold reason is ever added
 * that reads one of these clocks, the hold gets restated in a second place —
 * which is the exact defect that module exists to prevent.
 */
describe("lib/posts/editor-hold.ts — the hold never reads a deadline column", () => {
  it("mentions none of the three deadline columns", async () => {
    const { readFileSync } = await import("node:fs");
    const path = await import("node:path");
    const src = readFileSync(
      path.resolve(__dirname, "..", "..", "lib", "posts", "editor-hold.ts"),
      "utf8",
    );
    for (const col of [
      "editClaimDueAt",
      "editDeliveryDueAt",
      "editDeadlineMissedAt",
    ]) {
      expect(src).not.toContain(col);
    }
  });
});
