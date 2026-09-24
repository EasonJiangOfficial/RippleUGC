/**
 * UNLIMITED FREE REVISIONS — the remake loop.
 *
 * Owner, 2026-08-14: *"revisions dont cost money for editors so yes unlimited
 * free revisions"*.
 *
 * Three properties are worth testing here and the rest is plumbing:
 *
 *   1. UNLIMITED MEANS UNLIMITED. Nothing refuses round 20. This is asserted by
 *      actually running twenty rounds, not by grepping for the absence of a cap
 *      — an absent constant proves nothing about an emergent limit.
 *   2. IT COSTS NOTHING. The function touches no credit and no earnings path.
 *      Both modules are mocked to THROW if called, so a future "just refund the
 *      difference" line fails this suite instead of shipping.
 *   3. A REJECTED CUT SURVIVES. `supersededAssetPath` captures the delivered
 *      path before the flip clears it, so round N's video is still addressable
 *      after round N+1 is asked for.
 *
 * The fake models the two constraints the concurrency argument rests on: the
 * compare-and-set on `status: DELIVERED`, and the
 * `@@unique([editRequestId, revisionNumber])` index.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";

interface RequestRow {
  id: string;
  creatorUserId: string;
  status: string;
  editorUserId: string | null;
  scheduledPostId?: string | null;
  deliveredAssetPath: string | null;
  deliveredAt: Date | null;
  deliveryNote: string | null;
  deliveryDeadlineAt: Date | null;
}

interface RevisionRow {
  id: string;
  editRequestId: string;
  revisionNumber: number;
  note: string;
  requestedByUserId: string;
  supersededAssetPath: string | null;
  createdAt: Date;
}

const requests = new Map<string, RequestRow>();
const revisions: RevisionRow[] = [];
const deliverySlots = new Map<string, Array<{ index: number; assetPath: string }>>();
let ids = 0;

/**
 * ⚠️ CREDIT AND EARNINGS PATHS ARE BOOBY-TRAPPED, NOT STUBBED.
 *
 * "A revision is free" is not a comment, it is the absence of a call. A silent
 * no-op mock would let someone add `refundCredits(...)` or
 * `recordEditorEarningInTx(...)` to this path and keep the suite green, which
 * is exactly the regression the owner's ruling forbids. Throwing makes the
 * money guarantee testable.
 */
vi.mock("@/lib/credits", () => ({
  debitCreditsInTx: vi.fn(() => {
    throw new Error("a revision must never touch credits");
  }),
  refundCredits: vi.fn(() => {
    throw new Error("a revision must never touch credits");
  }),
  CREDIT_TX_OPTIONS: {},
}));

vi.mock("@/lib/editor/earnings", () => ({
  recordEditorEarningInTx: vi.fn(() => {
    throw new Error("a revision must never accrue a second earning");
  }),
}));

/** Serialises `$transaction` calls — see the docblock on the fake below. */
let txChain: Promise<void> = Promise.resolve();

vi.mock("@/lib/prisma", () => {
  const client = {
    editRequestDelivery: {
      async findMany({ where }: { where: { editRequestId: string } }) {
        return deliverySlots.get(where.editRequestId) ?? [];
      },
    },
    editRequest: {
      async findMany({ where }: { where: { editorUserId: string; status: string } }) {
        return [...requests.values()].filter((r) => r.editorUserId === where.editorUserId && r.status === where.status);
      },
      async findFirst({ where }: { where: Record<string, unknown> }) {
        const row = requests.get(where.id as string);
        if (!row) return null;
        if (where.creatorUserId && row.creatorUserId !== where.creatorUserId) {
          return null;
        }
        return { ...row };
      },
      async updateMany({
        where,
        data,
      }: {
        where: Record<string, unknown>;
        data: Record<string, unknown>;
      }) {
        const row = requests.get(where.id as string);
        if (!row) return { count: 0 };
        // THE COMPARE-AND-SET. Every term in the `where` must hold.
        if (where.creatorUserId && row.creatorUserId !== where.creatorUserId) {
          return { count: 0 };
        }
        if (where.status && row.status !== where.status) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      },
    },
    scheduledPost: {
      async findMany() { return []; },
      async findUnique() { return { userId: "creator_me", publishTransport: null, status: "SCHEDULED" }; },
    },
    async $queryRaw() { return []; },
    editTask: { async findMany() { return []; } },
    editRequestRevision: {
      async count({ where }: { where: { editRequestId: string } }) {
        return revisions.filter((r) => r.editRequestId === where.editRequestId)
          .length;
      },
      async create({ data }: { data: Omit<RevisionRow, "id" | "createdAt"> }) {
        // THE UNIQUE INDEX, modelled rather than assumed.
        const clash = revisions.some(
          (r) =>
            r.editRequestId === data.editRequestId &&
            r.revisionNumber === data.revisionNumber,
        );
        if (clash) {
          throw new Prisma.PrismaClientKnownRequestError(
            "Unique constraint failed",
            {
              code: "P2002",
              clientVersion: "test",
              meta: { target: ["editRequestId", "revisionNumber"] },
            },
          );
        }
        const row: RevisionRow = {
          id: `rev_${++ids}`,
          createdAt: new Date(),
          ...data,
        };
        revisions.push(row);
        return { ...row };
      },
    },
    /**
     * ⚠️ SERIALIZED, AND THAT IS NOT A SHORTCUT.
     *
     * A first version let two `$transaction` calls interleave over one shared
     * store, and the loser's rollback then wiped the WINNER's committed row —
     * a fake artefact with no counterpart in Postgres, where each transaction
     * sees its own snapshot and the row-level lock on the compare-and-set
     * serialises exactly this pair. Chaining them models that; the isolation
     * the assertions depend on is real, not assumed.
     *
     * The rollback-on-throw is what makes "no orphan revision row" meaningful:
     * without it, a `return` inside the transaction (the bug this suite caught)
     * would look identical to a throw.
     */
    async $transaction<T>(fn: (tx: unknown) => Promise<T>): Promise<T> {
      const previous = txChain;
      let release!: () => void;
      txChain = new Promise<void>((r) => {
        release = r;
      });
      await previous;
      const requestSnapshot = new Map(
        Array.from(requests.entries()).map(([k, v]) => [k, { ...v }]),
      );
      const revisionSnapshot = revisions.map((r) => ({ ...r }));
      try {
        return await fn(client);
      } catch (err) {
        requests.clear();
        for (const [k, v] of requestSnapshot) requests.set(k, v);
        revisions.length = 0;
        revisions.push(...revisionSnapshot);
        throw err;
      } finally {
        release();
      }
    },
  };
  return { prisma: client };
});

import {
  EDIT_REVISION_NOTE_MAX,
  requestEditRevision,
} from "@/lib/editor/requests";

function seedDelivered(over: Partial<RequestRow> = {}): RequestRow {
  const row: RequestRow = {
    id: "req_1",
    creatorUserId: "creator_me",
    status: "DELIVERED",
    editorUserId: "editor_1",
    deliveredAssetPath: "edit-deliveries/req_1/cut-1.mp4",
    deliveredAt: new Date("2026-08-10T00:00:00Z"),
    deliveryNote: "First pass.",
    deliveryDeadlineAt: null,
    ...over,
  };
  requests.set(row.id, row);
  return row;
}

beforeEach(() => {
  requests.clear();
  revisions.length = 0;
  deliverySlots.clear();
  ids = 0;
  txChain = Promise.resolve();
  vi.clearAllMocks();
});

// ═══════════════════════════════════════════════════════════════════════════

describe("requestEditRevision", () => {
  it("keeps a delivered cut intact at the editor's six-job limit", async () => {
    seedDelivered();
    for (let i = 0; i < 6; i += 1) {
      requests.set(`busy_${i}`, { ...requests.get("req_1")!, id: `busy_${i}`, status: "CLAIMED" });
    }
    const result = await requestEditRevision("req_1", "creator_me", "Please revise.");
    expect(result).toMatchObject({ ok: false, status: 409 });
    if (!result.ok) expect(result.message).toMatch(/6-job limit.*finish an active job/i);
    expect(requests.get("req_1")?.status).toBe("DELIVERED");
    expect(revisions).toHaveLength(0);
  });

  it("allows a revision while the editor holds five other jobs", async () => {
    seedDelivered();
    for (let i = 0; i < 5; i += 1) {
      requests.set(`busy_${i}`, { ...requests.get("req_1")!, id: `busy_${i}`, status: "CLAIMED" });
    }
    expect((await requestEditRevision("req_1", "creator_me", "Please revise.")).ok).toBe(true);
  });

  it("allows revision when the editor's only active work is the same linked post", async () => {
    seedDelivered({ scheduledPostId: "post_same", deliveredAssetPath: null });
    const client = (await import("@/lib/prisma")).prisma;
    vi.spyOn(client.scheduledPost, "findMany").mockResolvedValueOnce([{ id: "post_same" }] as never);
    const result = await requestEditRevision("req_1", "creator_me", "Please revise.");
    expect(result.ok).toBe(true);
  });

  it("sends the cut back to the SAME editor, not to the pool", async () => {
    seedDelivered();
    const res = await requestEditRevision("req_1", "creator_me", "Tighten the intro.");

    expect(res.ok).toBe(true);
    const row = requests.get("req_1")!;
    expect(row.status).toBe("CLAIMED");
    // The editor keeps the job: round two must not go to someone who never saw
    // round one.
    expect(row.editorUserId).toBe("editor_1");
    // And the Q14 sweep governs the remake exactly as it governs a first
    // delivery, so a ghosted round two is still reclaimable.
    expect(row.deliveryDeadlineAt).toBeInstanceOf(Date);
  });

  it("preserves the rejected cut instead of destroying it", async () => {
    seedDelivered({ deliveredAssetPath: "edit-deliveries/req_1/cut-1.mp4" });
    await requestEditRevision("req_1", "creator_me", "Wrong music.");

    // The pointer is cleared on the request (so the page stops offering a
    // download of a rejected video)...
    expect(requests.get("req_1")!.deliveredAssetPath).toBeNull();
    // ...but it is NOT lost.
    expect(revisions[0]!.supersededAssetPath).toBe(
      "edit-deliveries/req_1/cut-1.mp4",
    );
  });

  it("records the creator's words verbatim, with the round number", async () => {
    seedDelivered();
    await requestEditRevision("req_1", "creator_me", "  Cut the last 3 seconds.  ");
    expect(revisions[0]!.note).toBe("Cut the last 3 seconds.");
    expect(revisions[0]!.revisionNumber).toBe(1);
    expect(revisions[0]!.requestedByUserId).toBe("creator_me");
  });

  // ── THE OWNER'S RULING ───────────────────────────────────────────────────

  it("has NO CAP: twenty rounds all succeed and are numbered 1..20", async () => {
    seedDelivered();
    for (let round = 1; round <= 20; round++) {
      // The editor re-delivers between rounds, which is what puts the request
      // back into DELIVERED for the next rejection.
      const row = requests.get("req_1")!;
      row.status = "DELIVERED";
      row.deliveredAssetPath = `edit-deliveries/req_1/cut-${round}.mp4`;

      const res = await requestEditRevision("req_1", "creator_me", `Round ${round}`);
      expect(res.ok).toBe(true);
      if (res.ok) expect(res.revisionNumber).toBe(round);
    }
    expect(revisions).toHaveLength(20);
    expect(revisions.map((r) => r.revisionNumber)).toEqual(
      Array.from({ length: 20 }, (_, i) => i + 1),
    );
    // Every round kept its own superseded cut.
    expect(revisions[19]!.supersededAssetPath).toBe(
      "edit-deliveries/req_1/cut-20.mp4",
    );
  });

  it("costs nothing: the credit and earnings paths are never called", async () => {
    seedDelivered();
    const credits = await import("@/lib/credits");
    const earnings = await import("@/lib/editor/earnings");

    // The mocks THROW if called, so a green result is itself the proof; the
    // explicit assertions make the intent legible in a failure report.
    const res = await requestEditRevision("req_1", "creator_me", "Again please.");
    expect(res.ok).toBe(true);
    expect(credits.refundCredits).not.toHaveBeenCalled();
    expect(credits.debitCreditsInTx).not.toHaveBeenCalled();
    expect(earnings.recordEditorEarningInTx).not.toHaveBeenCalled();
  });

  // ── REFUSALS ─────────────────────────────────────────────────────────────

  it("refuses a blank note: an editor told to guess is worse than no request", async () => {
    seedDelivered();
    const res = await requestEditRevision("req_1", "creator_me", "   ");
    expect(res).toMatchObject({ ok: false, status: 400 });
    expect(revisions).toHaveLength(0);
    expect(requests.get("req_1")!.status).toBe("DELIVERED");
  });

  it("refuses an over-long note", async () => {
    seedDelivered();
    const res = await requestEditRevision(
      "req_1",
      "creator_me",
      "x".repeat(EDIT_REVISION_NOTE_MAX + 1),
    );
    expect(res).toMatchObject({ ok: false, status: 400 });
    expect(revisions).toHaveLength(0);
  });

  it("refuses a job that has no delivered cut to reject", async () => {
    seedDelivered({ status: "CLAIMED" });
    const res = await requestEditRevision("req_1", "creator_me", "Change it.");
    expect(res).toMatchObject({ ok: false, status: 409 });
    expect(revisions).toHaveLength(0);
  });

  it("never lets one creator reject another creator's delivery", async () => {
    seedDelivered({ creatorUserId: "creator_other" });
    const res = await requestEditRevision("req_1", "creator_me", "Mine now.");
    // 404, not 403: naming someone else's request id must not confirm it exists.
    expect(res).toMatchObject({ ok: false, status: 404 });
    expect(revisions).toHaveLength(0);
    expect(requests.get("req_1")!.status).toBe("DELIVERED");
  });

  it("is a no-op on a request that does not exist", async () => {
    const res = await requestEditRevision("nope", "creator_me", "Hello?");
    expect(res).toMatchObject({ ok: false, status: 404 });
  });

  // ── CONCURRENCY ──────────────────────────────────────────────────────────

  it("a double-click produces ONE round, not two", async () => {
    seedDelivered();
    const [a, b] = await Promise.all([
      requestEditRevision("req_1", "creator_me", "Faster cuts."),
      requestEditRevision("req_1", "creator_me", "Faster cuts."),
    ]);

    const okCount = [a, b].filter((r) => r.ok).length;
    expect(okCount).toBe(1);
    // The loser is a 409 (a legitimate concurrent-use outcome), never a 500.
    const loser = [a, b].find((r) => !r.ok)!;
    expect(loser).toMatchObject({ ok: false, status: 409 });
    // And exactly one row exists, so the history stays readable.
    expect(revisions).toHaveLength(1);
    expect(revisions[0]!.revisionNumber).toBe(1);
  });

  it("reports the unique-index collision as a 409, not a 500", async () => {
    // The second guard, exercised directly: the status compare-and-set is what
    // normally stops a double-click (above), but if two callers ever agreed on
    // the same round number the @@unique index is what catches it. Seeded so
    // `count` returns 0 while round 1 already exists.
    seedDelivered();
    revisions.push({
      id: "rev_seed",
      editRequestId: "other_request",
      revisionNumber: 1,
      note: "seed",
      requestedByUserId: "creator_me",
      supersededAssetPath: null,
      createdAt: new Date(),
    });
    // Force the collision by making the count disagree with reality.
    const { prisma } = (await import("@/lib/prisma")) as unknown as {
      prisma: { editRequestRevision: { count: (a: unknown) => Promise<number> } };
    };
    const realCount = prisma.editRequestRevision.count;
    revisions.push({
      id: "rev_clash",
      editRequestId: "req_1",
      revisionNumber: 1,
      note: "already there",
      requestedByUserId: "creator_me",
      supersededAssetPath: null,
      createdAt: new Date(),
    });
    prisma.editRequestRevision.count = async () => 0;

    const res = await requestEditRevision("req_1", "creator_me", "Round two.");
    prisma.editRequestRevision.count = realCount;

    expect(res).toMatchObject({ ok: false, status: 409 });
    // The rollback means no partial write survived.
    expect(revisions.filter((r) => r.editRequestId === "req_1")).toHaveLength(1);
    expect(requests.get("req_1")!.status).toBe("DELIVERED");
  });

  it("leaves no orphan revision row when the flip loses the race", async () => {
    seedDelivered();
    // Simulate the request moving between the read and the compare-and-set.
    const original = requests.get("req_1")!;
    let reads = 0;
    const spy = vi.spyOn(requests, "get").mockImplementation((key: string) => {
      reads += 1;
      // After the domain function's first read, the row moves on.
      if (reads > 1) return { ...original, status: "CANCELLED" };
      return original;
    });

    const res = await requestEditRevision("req_1", "creator_me", "Too late.");
    spy.mockRestore();

    expect(res.ok).toBe(false);
    // The transaction rolled back, so the feedback row did not survive alone.
    expect(revisions).toHaveLength(0);
  });
});
