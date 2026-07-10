/**
 * lib/ultra/__tests__/warmup-remint-reset.test.ts — W2.
 *
 * A re-dispatch/reschedule re-times the PRE/POST VaWarmupTask windows via an
 * upsert whose `update` DELIBERATELY never writes `status` (so a DONE/in-flight
 * warmup is never demoted). Reopening a task for the re-timed window is a SEPARATE
 * reset that — per the review-gate ruling — preserves ONLY DONE and, for every
 * other existing state whose NEW window is still in the FUTURE, sets status
 * PENDING and CLEARS `claimedAt`/`completedAt`.
 *
 * Two states the OLD (MISSED-only, status-only) reset left broken:
 *   • a MISSED task re-timed to a future window stayed MISSED forever (the sweep
 *     only advances PENDING → MISSED and the VA UI hides MISSED), and
 *   • a CLAIMED task — status PENDING but `claimedAt` stamped — kept the departed
 *     VA's claim on a slot that has since moved, so a status-only reset left it
 *     unclaimable.
 *
 * This suite drives mintWarmupTasks against a FAITHFUL in-memory VaWarmupTask model
 * (upsert applies the update path; updateMany applies the `status != DONE` filter +
 * the field writes) and asserts the ACTUAL final row state — not just call args.
 */
import { describe, it, expect } from "vitest";
import type { Prisma } from "@prisma/client";
import { mintWarmupTasks } from "@/lib/ultra/dispatch-effects";

const MS_PER_MIN = 60_000;
const PROFILE = { warmupPreMin: 10, warmupPostMin: 5 };

interface TaskRow {
  scheduledPostId: string;
  kind: string;
  vaUserId: string;
  windowStart: Date;
  windowEnd: Date;
  status: string;
  claimedAt: Date | null;
  completedAt: Date | null;
}

/**
 * A faithful in-memory VaWarmupTask delegate: upsert routes existing rows through
 * `update`; updateMany matches (scheduledPostId, kind, status) — honoring a
 * `{ not: "DONE" }` status filter — and applies `data`.
 */
function fakeClient(seed: TaskRow[]) {
  const rows = seed.map((r) => ({ ...r }));

  const matchStatus = (rowStatus: string, filter: unknown): boolean => {
    if (filter === undefined) return true;
    if (typeof filter === "string") return rowStatus === filter;
    if (filter && typeof filter === "object" && "not" in filter) {
      return rowStatus !== (filter as { not: string }).not;
    }
    return false;
  };

  const client = {
    vaWarmupTask: {
      upsert: async ({
        where,
        create,
        update,
      }: {
        where: { scheduledPostId_kind: { scheduledPostId: string; kind: string } };
        create: TaskRow;
        update: Partial<TaskRow>;
      }) => {
        const key = where.scheduledPostId_kind;
        const found = rows.find(
          (r) => r.scheduledPostId === key.scheduledPostId && r.kind === key.kind,
        );
        if (found) {
          Object.assign(found, update); // update path NEVER writes status
          return { ...found };
        }
        const row: TaskRow = { ...create };
        rows.push(row);
        return { ...row };
      },
      updateMany: async ({
        where,
        data,
      }: {
        where: { scheduledPostId: string; kind?: string; status?: unknown };
        data: Partial<TaskRow>;
      }) => {
        let count = 0;
        for (const r of rows) {
          if (
            r.scheduledPostId === where.scheduledPostId &&
            (where.kind === undefined || r.kind === where.kind) &&
            matchStatus(r.status, where.status)
          ) {
            Object.assign(r, data);
            count += 1;
          }
        }
        return { count };
      },
    },
  } as unknown as Prisma.TransactionClient;

  return { client, rows };
}

function seedRow(over: Partial<TaskRow> & { kind: string }): TaskRow {
  return {
    scheduledPostId: "post-1",
    kind: over.kind,
    vaUserId: over.vaUserId ?? "va-old",
    windowStart: new Date("2000-01-01T00:00:00.000Z"),
    windowEnd: new Date("2000-01-01T00:10:00.000Z"),
    status: over.status ?? "PENDING",
    claimedAt: over.claimedAt ?? null,
    completedAt: over.completedAt ?? null,
  };
}

const NOW = new Date("2026-07-08T15:00:00.000Z");
const FUTURE_SLOT = new Date("2026-07-08T16:00:00.000Z"); // both windows ahead of NOW

describe("mintWarmupTasks — re-dispatch reopen reset (W2)", () => {
  it("MISSED + future window → PENDING with claimedAt/completedAt cleared", async () => {
    const { client, rows } = fakeClient([
      seedRow({ kind: "PRE", status: "MISSED" }),
    ]);

    await mintWarmupTasks("post-1", "va-new", FUTURE_SLOT, PROFILE, client, NOW);

    const pre = rows.find((r) => r.kind === "PRE")!;
    expect(pre.status).toBe("PENDING");
    expect(pre.claimedAt).toBeNull();
    expect(pre.completedAt).toBeNull();
    // Window re-timed to the new slot; VA re-pointed by the upsert update.
    expect(pre.windowEnd).toEqual(FUTURE_SLOT);
    expect(pre.vaUserId).toBe("va-new");
  });

  it("CLAIMED (status PENDING + claimedAt stamped) + future window → PENDING with stamps cleared (reopened for the reassigned VA)", async () => {
    const { client, rows } = fakeClient([
      seedRow({
        kind: "PRE",
        status: "PENDING",
        claimedAt: new Date("2026-07-08T14:00:00.000Z"),
      }),
    ]);

    await mintWarmupTasks("post-1", "va-new", FUTURE_SLOT, PROFILE, client, NOW);

    const pre = rows.find((r) => r.kind === "PRE")!;
    expect(pre.status).toBe("PENDING");
    // The DECISIVE property: a status-only reset would have left this claimedAt
    // stamp intact → unclaimable by the reassigned VA. It must be cleared.
    expect(pre.claimedAt).toBeNull();
    expect(pre.completedAt).toBeNull();
  });

  it("DONE is preserved untouched (status stays DONE, completion stamp intact)", async () => {
    const doneAt = new Date("2026-07-08T14:30:00.000Z");
    const claimAt = new Date("2026-07-08T14:20:00.000Z");
    const { client, rows } = fakeClient([
      seedRow({ kind: "PRE", status: "DONE", claimedAt: claimAt, completedAt: doneAt }),
    ]);

    await mintWarmupTasks("post-1", "va-new", FUTURE_SLOT, PROFILE, client, NOW);

    const pre = rows.find((r) => r.kind === "PRE")!;
    // The reset's `status != DONE` filter excludes it and the upsert update never
    // writes status → a genuinely completed warmup is never demoted or wiped.
    expect(pre.status).toBe("DONE");
    expect(pre.completedAt).toEqual(doneAt);
    expect(pre.claimedAt).toEqual(claimAt);
  });

  it("a fully PAST re-mint does NOT resurrect a MISSED task (no reset fired)", async () => {
    // now is AFTER both windows (slot + postMin < now) → neither window is future.
    const slot = new Date("2026-07-08T16:00:00.000Z");
    const now = new Date(slot.getTime() + 30 * MS_PER_MIN);
    const { client, rows } = fakeClient([
      seedRow({ kind: "PRE", status: "MISSED" }),
      seedRow({ kind: "POST", status: "MISSED" }),
    ]);

    await mintWarmupTasks("post-1", "va-new", slot, PROFILE, client, now);

    // Windows still re-timed (upsert), but the reset is SKIPPED entirely — a
    // genuinely-past re-mint must never make a missed warmup claimable again.
    for (const kind of ["PRE", "POST"] as const) {
      expect(rows.find((r) => r.kind === kind)!.status).toBe("MISSED");
    }
  });

  it("boundary — now BETWEEN slot and slot+postMin: only the still-future POST reopens, the elapsed PRE stays MISSED", async () => {
    const slot = new Date("2026-07-08T16:00:00.000Z");
    // PRE ends AT slot (elapsed: slot <= now), POST ends at slot+5min (future).
    const now = new Date(slot.getTime() + 2 * MS_PER_MIN);
    const { client, rows } = fakeClient([
      seedRow({ kind: "PRE", status: "MISSED" }),
      seedRow({ kind: "POST", status: "MISSED" }),
    ]);

    await mintWarmupTasks("post-1", "va-new", slot, PROFILE, client, now);

    expect(rows.find((r) => r.kind === "PRE")!.status).toBe("MISSED"); // elapsed → not reopened
    expect(rows.find((r) => r.kind === "POST")!.status).toBe("PENDING"); // future → reopened
  });

  it("a fresh (no prior row) mint CREATES PENDING rows and fires no reset that could wipe them", async () => {
    const { client, rows } = fakeClient([]);

    await mintWarmupTasks("post-1", "va-new", FUTURE_SLOT, PROFILE, client, NOW);

    expect(rows).toHaveLength(2);
    for (const kind of ["PRE", "POST"] as const) {
      const r = rows.find((row) => row.kind === kind)!;
      expect(r.status).toBe("PENDING");
      expect(r.vaUserId).toBe("va-new");
    }
  });
});
