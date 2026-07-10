/**
 * transferOrCancelVaWarmup — the shared "a creator's VA changed" reconciliation
 * (round-b S7/A3). Driven against a FAITHFUL in-memory emulation of the exact
 * Prisma `where` operators the helper uses (relation equality, status equality,
 * windowEnd `{ gte }`, day `{ gte }`, `claimedAt: null`), so a wrong predicate
 * (e.g. dropping the window guard, or transferring DONE rows) makes the
 * assertions FAIL rather than pass.
 */
import { describe, it, expect, vi } from "vitest";
import { transferOrCancelVaWarmup } from "@/lib/va/warmup-transfer";

// warmupDayIndex is a pure Math.floor helper — no prisma. The helper only ever
// touches the tx we hand it, so the module-level prisma import is inert here.
vi.mock("@/lib/prisma", () => ({ prisma: {} }));

const NOW = new Date("2026-07-08T12:00:00.000Z");
const DAY_NOW = Math.floor(NOW.getTime() / 86_400_000);
const t = (offMin: number) => new Date(NOW.getTime() + offMin * 60_000);

interface PerPostRow {
  id: string;
  vaUserId: string;
  status: "PENDING" | "DONE" | "MISSED";
  claimedAt: Date | null;
  windowEnd: Date;
  post: { userId: string };
}
interface DailyRow {
  id: string;
  creatorUserId: string;
  vaUserId: string;
  day: number;
  status: "PENDING" | "CLAIMED" | "DONE";
  claimedAt: Date | null;
}

function perPostMatches(row: PerPostRow, where: Record<string, unknown>): boolean {
  const rel = where.scheduledPost as { userId?: string } | undefined;
  if (rel?.userId !== undefined && row.post.userId !== rel.userId) return false;
  if (where.status !== undefined && row.status !== where.status) return false;
  const we = where.windowEnd as { gte?: Date } | undefined;
  if (we?.gte && !(row.windowEnd.getTime() >= we.gte.getTime())) return false;
  return true;
}
function dailyMatches(row: DailyRow, where: Record<string, unknown>): boolean {
  if (where.creatorUserId !== undefined && row.creatorUserId !== where.creatorUserId) return false;
  if (where.status !== undefined && row.status !== where.status) return false;
  if (where.claimedAt === null && row.claimedAt !== null) return false;
  const day = where.day as { gte?: number } | undefined;
  if (day?.gte !== undefined && !(row.day >= day.gte)) return false;
  return true;
}

function makeTx(perPost: PerPostRow[], daily: DailyRow[]) {
  return {
    perPost,
    daily,
    vaWarmupTask: {
      updateMany: vi.fn(async ({ where, data }: { where: Record<string, unknown>; data: Partial<PerPostRow> }) => {
        let count = 0;
        for (const r of perPost) {
          if (perPostMatches(r, where)) {
            Object.assign(r, data);
            count += 1;
          }
        }
        return { count };
      }),
      deleteMany: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
        const before = perPost.length;
        for (let i = perPost.length - 1; i >= 0; i -= 1) {
          if (perPostMatches(perPost[i], where)) perPost.splice(i, 1);
        }
        return { count: before - perPost.length };
      }),
    },
    warmupTask: {
      deleteMany: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
        const before = daily.length;
        for (let i = daily.length - 1; i >= 0; i -= 1) {
          if (dailyMatches(daily[i], where)) daily.splice(i, 1);
        }
        return { count: before - daily.length };
      }),
    },
  };
}

const CREATOR = "creator-1";

function seedPerPost(): PerPostRow[] {
  return [
    // actionable: PENDING, window open
    { id: "pp_open", vaUserId: "va-A", status: "PENDING", claimedAt: null, windowEnd: t(30), post: { userId: CREATOR } },
    // actionable but CLAIMED by A (still PENDING, window open)
    { id: "pp_claimed", vaUserId: "va-A", status: "PENDING", claimedAt: t(-5), windowEnd: t(20), post: { userId: CREATOR } },
    // DONE — a completed warmup, must stay with A
    { id: "pp_done", vaUserId: "va-A", status: "DONE", claimedAt: t(-40), windowEnd: t(-30), post: { userId: CREATOR } },
    // window already closed (about to be MISSED) — stays with A (accountability)
    { id: "pp_past", vaUserId: "va-A", status: "PENDING", claimedAt: null, windowEnd: t(-10), post: { userId: CREATOR } },
    // a DIFFERENT creator's task — never touched
    { id: "pp_other", vaUserId: "va-A", status: "PENDING", claimedAt: null, windowEnd: t(30), post: { userId: "creator-2" } },
  ];
}
function seedDaily(): DailyRow[] {
  return [
    { id: "d_today", creatorUserId: CREATOR, vaUserId: "va-A", day: DAY_NOW, status: "PENDING", claimedAt: null },
    { id: "d_future", creatorUserId: CREATOR, vaUserId: "va-A", day: DAY_NOW + 2, status: "PENDING", claimedAt: null },
    { id: "d_claimed", creatorUserId: CREATOR, vaUserId: "va-A", day: DAY_NOW, status: "CLAIMED", claimedAt: t(-60) },
    { id: "d_past", creatorUserId: CREATOR, vaUserId: "va-A", day: DAY_NOW - 1, status: "PENDING", claimedAt: null },
    { id: "d_other", creatorUserId: "creator-2", vaUserId: "va-A", day: DAY_NOW, status: "PENDING", claimedAt: null },
  ];
}

describe("transferOrCancelVaWarmup — REASSIGN (toVaUserId set)", () => {
  it("moves ONLY the creator's actionable per-post tasks to B (clearing the claim), leaves DONE/past/other; clears today+future unclaimed daily", async () => {
    const tx = makeTx(seedPerPost(), seedDaily());
    const res = await transferOrCancelVaWarmup(tx as never, {
      creatorUserId: CREATOR,
      toVaUserId: "va-B",
      now: NOW,
    });

    // B now owns the two actionable tasks; the claim was cleared.
    const open = tx.perPost.find((r) => r.id === "pp_open")!;
    const claimed = tx.perPost.find((r) => r.id === "pp_claimed")!;
    expect(open.vaUserId).toBe("va-B");
    expect(claimed.vaUserId).toBe("va-B");
    expect(claimed.claimedAt).toBeNull();
    // DONE, window-past, and the other creator's tasks stay with A (untouched).
    expect(tx.perPost.find((r) => r.id === "pp_done")!.vaUserId).toBe("va-A");
    expect(tx.perPost.find((r) => r.id === "pp_past")!.vaUserId).toBe("va-A");
    expect(tx.perPost.find((r) => r.id === "pp_other")!.vaUserId).toBe("va-A");
    expect(res.perPostTransferred).toBe(2);
    expect(res.perPostCancelled).toBe(0);
    // Daily: today + future UNCLAIMED for THIS creator deleted; claimed/past/other kept.
    const remainingDaily = tx.daily.map((d) => d.id).sort();
    expect(remainingDaily).toEqual(["d_claimed", "d_other", "d_past"]);
    expect(res.dailyCleared).toBe(2);
    // Never deletes a per-post row on the transfer path.
    expect(tx.vaWarmupTask.deleteMany).not.toHaveBeenCalled();
  });

  it("no unique-violation risk: the daily delete removes the [account, day] rows that would block B's re-mint", async () => {
    const tx = makeTx([], seedDaily());
    await transferOrCancelVaWarmup(tx as never, { creatorUserId: CREATOR, toVaUserId: "va-B", now: NOW });
    // The today/future unclaimed rows (which carry the unique day keys) are gone,
    // so the daily generator can re-create them stamped with B.
    expect(tx.daily.find((d) => d.id === "d_today")).toBeUndefined();
    expect(tx.daily.find((d) => d.id === "d_future")).toBeUndefined();
  });
});

describe("transferOrCancelVaWarmup — UNASSIGN (no toVaUserId)", () => {
  it("DELETES the creator's actionable per-post tasks, keeps DONE/past/other; clears today+future unclaimed daily", async () => {
    const tx = makeTx(seedPerPost(), seedDaily());
    const res = await transferOrCancelVaWarmup(tx as never, { creatorUserId: CREATOR, now: NOW });

    const remaining = tx.perPost.map((r) => r.id).sort();
    // Only the two actionable rows are removed.
    expect(remaining).toEqual(["pp_done", "pp_other", "pp_past"]);
    expect(res.perPostCancelled).toBe(2);
    expect(res.perPostTransferred).toBe(0);
    // Never transfers on the unassign path.
    expect(tx.vaWarmupTask.updateMany).not.toHaveBeenCalled();
    // Daily cleared identically.
    expect(res.dailyCleared).toBe(2);
    expect(tx.daily.map((d) => d.id).sort()).toEqual(["d_claimed", "d_other", "d_past"]);
  });

  it("MISSED accounting is not corrupted — a window-past PENDING row survives (the sweep marks it MISSED for the ORIGINAL VA)", async () => {
    const tx = makeTx(seedPerPost(), []);
    await transferOrCancelVaWarmup(tx as never, { creatorUserId: CREATOR, now: NOW });
    const past = tx.perPost.find((r) => r.id === "pp_past");
    expect(past).toBeDefined();
    expect(past!.vaUserId).toBe("va-A");
    expect(past!.status).toBe("PENDING");
  });
});
