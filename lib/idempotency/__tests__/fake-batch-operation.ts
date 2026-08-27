/**
 * A `prisma.batchOperation` delegate fake with a REAL unique constraint.
 *
 * NOT a test file (no `.test.` in the name) — a shared helper, mirroring
 * lib/editor/__tests__/fake-marketplace-prisma.ts.
 *
 * ═══ WHY THE CONSTRAINT MUST BE REAL HERE ══════════════════════════════════
 * The whole point of `BatchOperation` is that POSTGRES refuses the second
 * insert of the same logical item — not a code path that remembered to check.
 * A `vi.fn()` stub that always resolves would let the duplicate-replay tests
 * pass while asserting nothing at all, which is precisely the failure class
 * this table was added to close. So this fake throws a genuine P2002 on a
 * repeat of `(userId, flow, batchRunId, ref)`, and the route's real
 * `isDuplicateBatchOperation` has to recognise it.
 */
import { Prisma } from "@prisma/client";

export interface FakeBatchOperationRow {
  id: string;
  userId: string;
  flow: string;
  batchRunId: string;
  ref: string;
  postId: string;
  editRequestId: string | null;
  createdAt: Date;
}

interface UniqueWhere {
  userId_flow_batchRunId_ref: {
    userId: string;
    flow: string;
    batchRunId: string;
    ref: string;
  };
}

function keyOf(w: UniqueWhere["userId_flow_batchRunId_ref"]): string {
  // "\u0000" explicitly, never a literal control byte in the source: an
  // invisible NUL in a template string turns this file BINARY to git and is
  // unreadable in a diff. The separator has to be a character that cannot
  // appear inside a cuid, a flow name or a client-supplied ref, or two
  // different identities could join to the same string.
  return [w.userId, w.flow, w.batchRunId, w.ref].join("\u0000");
}

export interface FakeBatchOperationDelegate {
  /** Every row written, in insertion order — assert against this, not spies. */
  readonly rows: FakeBatchOperationRow[];
  create(args: { data: Record<string, unknown> }): Promise<FakeBatchOperationRow>;
  findUnique(args: {
    where: UniqueWhere;
    select?: Record<string, unknown>;
  }): Promise<FakeBatchOperationRow | null>;
  update(args: {
    where: UniqueWhere;
    data: Record<string, unknown>;
  }): Promise<FakeBatchOperationRow>;
  /**
   * The route's already-claimed pre-pass: `(userId, flow, batchRunId)` plus
   * `ref: { in: [...] }`. Filters over the same rows `create` wrote, so a claim
   * this fake accepted is a claim this fake reports.
   */
  findMany(args: {
    where: {
      userId: string;
      flow: string;
      batchRunId: string;
      ref?: { in: string[] };
    };
    select?: Record<string, unknown>;
  }): Promise<FakeBatchOperationRow[]>;
  clear(): void;
}

export function createFakeBatchOperationDelegate(): FakeBatchOperationDelegate {
  const byKey = new Map<string, FakeBatchOperationRow>();
  const rows: FakeBatchOperationRow[] = [];
  let seq = 0;

  return {
    rows,
    async create({ data }) {
      const row: FakeBatchOperationRow = {
        id: `bop-${++seq}`,
        userId: data.userId as string,
        flow: data.flow as string,
        batchRunId: data.batchRunId as string,
        ref: data.ref as string,
        postId: data.postId as string,
        editRequestId: (data.editRequestId as string | undefined) ?? null,
        createdAt: new Date(),
      };
      const k = keyOf(row);
      // THE CONSTRAINT. Real P2002, real target, so the production error
      // predicate is genuinely exercised.
      if (byKey.has(k)) {
        throw new Prisma.PrismaClientKnownRequestError(
          "Unique constraint failed on the fields: (`userId`,`flow`,`batchRunId`,`ref`)",
          {
            code: "P2002",
            clientVersion: "test",
            meta: {
              target: ["userId", "flow", "batchRunId", "ref"],
            },
          },
        );
      }
      byKey.set(k, row);
      rows.push(row);
      return { ...row };
    },
    async findUnique({ where }) {
      const row = byKey.get(keyOf(where.userId_flow_batchRunId_ref));
      return row ? { ...row } : null;
    },
    async findMany({ where }) {
      const wanted = where.ref?.in;
      return rows
        .filter(
          (r) =>
            r.userId === where.userId &&
            r.flow === where.flow &&
            r.batchRunId === where.batchRunId &&
            (wanted === undefined || wanted.includes(r.ref)),
        )
        .map((r) => ({ ...r }));
    },
    async update({ where, data }) {
      const row = byKey.get(keyOf(where.userId_flow_batchRunId_ref));
      if (!row) throw new Error("fake batchOperation.update: not found");
      Object.assign(row, data);
      return { ...row };
    },
    clear() {
      byKey.clear();
      rows.length = 0;
      seq = 0;
    },
  };
}
