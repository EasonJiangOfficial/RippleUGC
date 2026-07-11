/**
 * lib/editor/__tests__/stale-unclaimed-brand-null-exclusion.test.ts — task #31
 * panel item, flagged after #774 (brand-null Ultra own-content campaigns now
 * mint editor tasks).
 *
 * alertStaleUnclaimed (stale-nudge.ts) counts AVAILABLE tasks older than 2h and
 * raises an admin WARN alert. A brand-null (Ripple own-offer) Ultra task
 * legitimately sits AVAILABLE for hours/days until the creator uploads to
 * Drive READY — it is unclaimable via the in-app editor board by design
 * (pool-queue/accept are brand-scoped), so counting it here dilutes the real
 * "nobody is draining the pool" signal. This proves brand-null tasks are
 * excluded from the count while branded tasks still trip the alert.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

type Row = Record<string, unknown>;

const store = vi.hoisted(() => ({ editTasks: [] as Row[] }));

const h = vi.hoisted(() => ({
  recordAlert: vi.fn(async (..._a: unknown[]) => undefined),
  createNotification: vi.fn(async (..._a: unknown[]) => undefined),
}));

/** where-matcher covering the shapes stale-nudge.ts uses. */
function whereMatch(row: Row, where: Row): boolean {
  return Object.entries(where).every(([k, v]) => {
    if (k === "OR") {
      return (v as Row[]).some((sub) => whereMatch(row, sub));
    }
    if (v !== null && typeof v === "object" && !(v instanceof Date)) {
      const cond = v as Record<string, unknown>;
      if ("not" in cond) {
        return cond.not === null
          ? row[k] !== null && row[k] !== undefined
          : row[k] !== cond.not;
      }
      if ("lt" in cond) {
        const a = row[k];
        if (a === null || a === undefined) return false;
        return (
          new Date(a as string | Date).getTime() <
          new Date(cond.lt as string | Date).getTime()
        );
      }
      return false;
    }
    return row[k] === v;
  });
}

const prismaMock = vi.hoisted(() => ({
  editTask: {
    count: vi.fn(async ({ where }: { where: Row }) => {
      return store.editTasks.filter((t) => whereMatch(t, where)).length;
    }),
    findMany: vi.fn(async ({ where }: { where: Row }) => {
      return store.editTasks
        .filter((t) => whereMatch(t, where))
        .map((t) => ({ ...t, scheduledPost: t.scheduledPost ?? null }));
    }),
    updateMany: vi.fn(async ({ where, data }: { where: Row; data: Row }) => {
      const hits = store.editTasks.filter((t) => whereMatch(t, where));
      hits.forEach((t) => Object.assign(t, data));
      return { count: hits.length };
    }),
  },
  brandTeamMember: {
    findFirst: vi.fn(async (_args: { where: Row }) => null as Row | null),
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/alerts/record", () => ({
  recordAlert: (...a: unknown[]) => h.recordAlert(...a),
}));
vi.mock("@/lib/notification-service", () => ({
  createNotification: (...a: unknown[]) => h.createNotification(...a),
}));

import { sweepStalePoolTasks } from "@/lib/editor/stale-nudge";

const H = 60 * 60 * 1000;

beforeEach(() => {
  store.editTasks.length = 0;
  vi.clearAllMocks();
});

function availableTask(id: string, brandId: string | null, ageHours: number) {
  return {
    id,
    scheduledPostId: `sp-${id}`,
    editorUserId: null,
    brandId,
    status: "AVAILABLE",
    createdAt: new Date(Date.now() - ageHours * H),
    claimedAt: null,
    lastNudgedAt: null,
    scheduledPost: { description: "edit", script: null },
  };
}

describe("alertStaleUnclaimed excludes brand-null (Ripple own-offer) tasks", () => {
  it("does NOT count a brand-null AVAILABLE task stale >2h", async () => {
    store.editTasks.push(availableTask("own-1", null, 3));

    const summary = await sweepStalePoolTasks();

    expect(summary.unclaimedStale).toBe(0);
    expect(h.recordAlert).not.toHaveBeenCalled();
  });

  it("STILL counts a branded AVAILABLE task stale >2h (the real signal survives)", async () => {
    store.editTasks.push(availableTask("branded-1", "brand-1", 3));

    const summary = await sweepStalePoolTasks();

    expect(summary.unclaimedStale).toBe(1);
    expect(h.recordAlert).toHaveBeenCalledTimes(1);
    expect(h.recordAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        severity: "WARN",
        context: { unclaimedCount: 1 },
      }),
    );
  });

  it("counts only the branded task when a brand-null and a branded stale task coexist", async () => {
    store.editTasks.push(availableTask("own-2", null, 5));
    store.editTasks.push(availableTask("branded-2", "brand-2", 5));

    const summary = await sweepStalePoolTasks();

    expect(summary.unclaimedStale).toBe(1);
    expect(h.recordAlert).toHaveBeenCalledWith(
      expect.objectContaining({ context: { unclaimedCount: 1 } }),
    );
  });

  it("a brand-null task younger than 2h is not counted either way (threshold, not brand, gates it)", async () => {
    store.editTasks.push(availableTask("own-fresh", null, 0.5));
    store.editTasks.push(availableTask("branded-fresh", "brand-1", 0.5));

    const summary = await sweepStalePoolTasks();

    expect(summary.unclaimedStale).toBe(0);
    expect(h.recordAlert).not.toHaveBeenCalled();
  });
});
