/**
 * Leader warmup QA — org-scoping (IDOR) + review transitions + money-free.
 *
 * We model prisma.warmupTask with an in-memory store where each task carries the
 * set of orgIds its creator belongs to (BrandMembership). The mock enforces the
 * `creator.creatorMemberships.some.brandId` org filter exactly as the DB would,
 * so a cross-org review matches 0 rows.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

interface Task {
  id: string;
  status: string;
  day: number;
  creatorOrgs: string[]; // orgIds the creator belongs to
}

const state = vi.hoisted(() => ({ tasks: [] as Task[] }));

/** Does a task match a `creator.creatorMemberships.some.brandId` org filter? */
function inOrg(task: Task, where: Record<string, unknown>): boolean {
  const creator = where.creator as
    | { creatorMemberships?: { some?: { brandId?: string } } }
    | undefined;
  const brandId = creator?.creatorMemberships?.some?.brandId;
  if (brandId === undefined) return true;
  return task.creatorOrgs.includes(brandId);
}

function statusMatches(task: Task, where: Record<string, unknown>): boolean {
  const s = where.status as { in?: string[] } | undefined;
  if (!s?.in) return true;
  return s.in.includes(task.status);
}

const mockPrisma = vi.hoisted(() => ({
  warmupTask: {
    findMany: vi.fn(async ({ where }: { where: Record<string, unknown> }) =>
      state.tasks
        .filter((t) => inOrg(t, where) && statusMatches(t, where))
        .map((t) => ({
          id: t.id,
          status: t.status,
          day: t.day,
          claimedAt: null,
          completedAt: null,
          notes: null,
          va: { id: "va", name: null, email: "va@x.com" },
          creator: { id: "cr", name: null, email: "cr@x.com" },
          connectedAccount: { id: "acc", platform: "INSTAGRAM", username: "u" },
        })),
    ),
    findFirst: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
      const t = state.tasks.find(
        (x) => x.id === where.id && inOrg(x, where),
      );
      return t ? { id: t.id, status: t.status } : null;
    }),
    updateMany: vi.fn(
      async ({
        where,
        data,
      }: {
        where: Record<string, unknown>;
        data: { status: string };
      }) => {
        let count = 0;
        for (const t of state.tasks) {
          if (t.id === where.id && inOrg(t, where) && statusMatches(t, where)) {
            t.status = data.status;
            count += 1;
          }
        }
        return { count };
      },
    ),
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { listWarmupQaTasks, reviewWarmupTask } from "@/lib/va/warmup-qa";

beforeEach(() => {
  state.tasks = [
    { id: "t_done", status: "DONE", day: 20_000, creatorOrgs: ["orgA"] },
    { id: "t_passed", status: "QA_PASSED", day: 20_000, creatorOrgs: ["orgA"] },
    { id: "t_pending", status: "PENDING", day: 20_000, creatorOrgs: ["orgA"] },
    { id: "t_other", status: "DONE", day: 20_000, creatorOrgs: ["orgB"] },
  ];
  vi.clearAllMocks();
});

const NOW = new Date((20_000 + 0.5) * 86_400_000); // within day 20_000

describe("listWarmupQaTasks — org-scoped, review-relevant only", () => {
  it("returns only this org's DONE/QA'd tasks (never PENDING, never another org)", async () => {
    const rows = await listWarmupQaTasks("orgA", { now: NOW });
    const ids = rows.map((r) => r.id).sort();
    expect(ids).toEqual(["t_done", "t_passed"]);
    // t_pending (not finished) and t_other (orgB) excluded.
    expect(ids).not.toContain("t_pending");
    expect(ids).not.toContain("t_other");
  });

  it("is money-free — the DTO exposes no earnings/pay fields", async () => {
    const rows = await listWarmupQaTasks("orgA", { now: NOW });
    const keys = Object.keys(rows[0]);
    for (const forbidden of ["pay", "earnings", "payout", "amount", "revenue"]) {
      expect(keys.some((k) => k.toLowerCase().includes(forbidden))).toBe(false);
    }
  });
});

describe("reviewWarmupTask — org-scoped transitions", () => {
  it("DONE → QA_PASSED for an in-org task", async () => {
    const res = await reviewWarmupTask("t_done", "orgA", "QA_PASSED");
    expect(res.ok).toBe(true);
    expect(state.tasks.find((t) => t.id === "t_done")?.status).toBe("QA_PASSED");
  });

  it("IDOR: a leader CANNOT review another org's task (404, unchanged)", async () => {
    const res = await reviewWarmupTask("t_other", "orgA", "QA_FAILED");
    expect(res).toMatchObject({ ok: false, status: 404 });
    expect(state.tasks.find((t) => t.id === "t_other")?.status).toBe("DONE");
  });

  it("cannot review a task a VA hasn't finished (PENDING → 409)", async () => {
    const res = await reviewWarmupTask("t_pending", "orgA", "QA_PASSED");
    expect(res).toMatchObject({ ok: false, status: 409 });
    expect(state.tasks.find((t) => t.id === "t_pending")?.status).toBe("PENDING");
  });

  it("allows correcting a verdict (QA_PASSED → QA_FAILED)", async () => {
    const res = await reviewWarmupTask("t_passed", "orgA", "QA_FAILED");
    expect(res.ok).toBe(true);
    expect(state.tasks.find((t) => t.id === "t_passed")?.status).toBe("QA_FAILED");
  });
});
