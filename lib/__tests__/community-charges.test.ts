/**
 * Tests for generateUpcomingCharges in lib/community-charges.ts.
 *
 * The generator must be **idempotent** — invoking it twice within the same
 * billing period must not produce duplicate charge rows for the same
 * assignment. The schema currently lacks a database-level uniqueness
 * constraint, so the helper enforces idempotency at the application layer
 * via per-assignment transactions and an existence check.
 *
 * Coverage:
 *  - sequential double-invoke produces exactly one charge per assignment
 *  - concurrent invocations (Promise.all) still produce exactly one charge
 *  - ONE_TIME plans produce at most one charge ever
 *  - paused assignments emit no charges
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ─── In-memory Prisma store ─────────────────────────────────────────────────

interface PlanRow {
  id: string;
  communityId: string;
  amount: number;
  currency: string;
  billingCycle: "MONTHLY" | "QUARTERLY" | "ANNUAL" | "ONE_TIME";
  isActive: boolean;
}

interface AssignmentRow {
  id: string;
  planId: string;
  startDate: Date;
  endDate: Date | null;
  isPaused: boolean;
  plan: PlanRow;
}

interface ChargeRow {
  id: string;
  assignmentId: string;
  periodStart: Date;
  periodEnd: Date;
  amountDue: number;
  currency: string;
  status: "PENDING" | "PAID" | "WAIVED" | "OVERDUE";
}

const store = vi.hoisted(() => ({
  plans: new Map<string, PlanRow>(),
  assignments: [] as AssignmentRow[],
  charges: [] as ChargeRow[],
  seq: 0,
  // A simple mutex for `$transaction` so concurrent calls serialize. The real
  // Prisma client uses a connection pool + DB-level locking; we approximate
  // that by serializing tx callbacks.
  txLock: Promise.resolve(),
}));

vi.mock("@/lib/prisma", () => {
  const genId = () => `charge-${++store.seq}`;

  // Tx client — same surface as the real one for the methods the helper uses.
  const buildTxClient = () => ({
    communityCharge: {
      findFirst: async ({
        where,
      }: {
        where: { assignmentId: string; periodStart?: Date };
      }) => {
        return (
          store.charges.find((c) => {
            if (c.assignmentId !== where.assignmentId) return false;
            if (where.periodStart) {
              return c.periodStart.getTime() === where.periodStart.getTime();
            }
            return true;
          }) ?? null
        );
      },
      create: async ({
        data,
      }: {
        data: {
          assignmentId: string;
          periodStart: Date;
          periodEnd: Date;
          amountDue: number;
          currency: string;
        };
      }) => {
        const row: ChargeRow = {
          id: genId(),
          assignmentId: data.assignmentId,
          periodStart: data.periodStart,
          periodEnd: data.periodEnd,
          amountDue: data.amountDue,
          currency: data.currency,
          status: "PENDING",
        };
        store.charges.push(row);
        return row;
      },
    },
  });

  const prisma = {
    communityCourseAssignment: {
      findMany: async ({
        where,
      }: {
        where: { isPaused: boolean; plan: { communityId: string } };
        include?: unknown;
      }) =>
        store.assignments
          .filter(
            (a) =>
              a.isPaused === where.isPaused &&
              a.plan.communityId === where.plan.communityId,
          )
          .map((a) => ({
            ...a,
            // Echo the plan back in the include shape.
            plan: { ...a.plan },
          })),
    },
    communityCharge: {
      findFirst: async ({
        where,
      }: {
        where: { assignmentId: string; periodStart?: Date };
      }) => {
        return (
          store.charges.find((c) => {
            if (c.assignmentId !== where.assignmentId) return false;
            if (where.periodStart) {
              return c.periodStart.getTime() === where.periodStart.getTime();
            }
            return true;
          }) ?? null
        );
      },
    },
    $transaction: async <T,>(
      fn: (tx: ReturnType<typeof buildTxClient>) => Promise<T>,
    ): Promise<T> => {
      // Serialize tx execution to mimic DB-level write locking.
      const next = store.txLock.then(() => fn(buildTxClient()));
      // Update the chain so the next concurrent caller waits on us.
      store.txLock = next.then(
        () => undefined,
        () => undefined,
      );
      return next;
    },
  };

  return { prisma };
});

import { generateUpcomingCharges } from "@/lib/community-charges";

// ─── Test helpers ───────────────────────────────────────────────────────────

function reset() {
  store.plans.clear();
  store.assignments.length = 0;
  store.charges.length = 0;
  store.seq = 0;
  store.txLock = Promise.resolve();
}

function nextId(prefix: string): string {
  return `${prefix}-${++store.seq}`;
}

function addPlan(args: {
  id?: string;
  communityId: string;
  amount?: number;
  currency?: string;
  billingCycle?: "MONTHLY" | "QUARTERLY" | "ANNUAL" | "ONE_TIME";
  isActive?: boolean;
}): PlanRow {
  const plan: PlanRow = {
    id: args.id ?? nextId("plan"),
    communityId: args.communityId,
    amount: args.amount ?? 5000,
    currency: args.currency ?? "USD",
    billingCycle: args.billingCycle ?? "MONTHLY",
    isActive: args.isActive ?? true,
  };
  store.plans.set(plan.id, plan);
  return plan;
}

function addAssignment(args: {
  id?: string;
  plan: PlanRow;
  startDate?: Date;
  endDate?: Date | null;
  isPaused?: boolean;
}): AssignmentRow {
  const a: AssignmentRow = {
    id: args.id ?? nextId("assignment"),
    planId: args.plan.id,
    startDate: args.startDate ?? new Date("2026-01-01T00:00:00Z"),
    endDate: args.endDate ?? null,
    isPaused: args.isPaused ?? false,
    plan: args.plan,
  };
  store.assignments.push(a);
  return a;
}

// ─── Tests ──────────────────────────────────────────────────────────────────

describe("generateUpcomingCharges idempotency", () => {
  beforeEach(reset);

  it("running twice in a row produces exactly one charge per period", async () => {
    const communityId = "community-A";
    const plan = addPlan({
      communityId,
      amount: 5000,
      billingCycle: "MONTHLY",
    });
    addAssignment({
      plan,
      startDate: new Date("2026-01-01T00:00:00Z"),
    });

    const now = new Date("2026-01-15T12:00:00Z");

    const first = await generateUpcomingCharges(communityId, now);
    expect(first).toHaveLength(1);
    expect(first[0]?.alreadyExisted).toBe(false);

    const second = await generateUpcomingCharges(communityId, now);
    expect(second).toHaveLength(1);
    expect(second[0]?.alreadyExisted).toBe(true);

    // Only one row exists in the store.
    expect(store.charges).toHaveLength(1);
    // Same row across both invocations.
    expect(first[0]?.chargeId).toBe(second[0]?.chargeId);
  });

  it("concurrent invocations (Promise.all) still produce exactly one row", async () => {
    const communityId = "community-B";
    const plan = addPlan({ communityId, amount: 2500 });
    addAssignment({
      plan,
      startDate: new Date("2026-01-01T00:00:00Z"),
    });

    const now = new Date("2026-01-15T12:00:00Z");

    const [a, b] = await Promise.all([
      generateUpcomingCharges(communityId, now),
      generateUpcomingCharges(communityId, now),
    ]);

    expect(a).toHaveLength(1);
    expect(b).toHaveLength(1);

    // Even though both fired concurrently, only one row was created.
    expect(store.charges).toHaveLength(1);

    // One result must have alreadyExisted=false (the creator), the other
    // alreadyExisted=true (the late arrival).
    const createdFlags = [a[0]?.alreadyExisted, b[0]?.alreadyExisted];
    expect(createdFlags.sort()).toEqual([false, true]);
  });

  it("ONE_TIME plan produces at most one charge ever", async () => {
    const communityId = "community-C";
    const plan = addPlan({
      communityId,
      billingCycle: "ONE_TIME",
      amount: 19900,
    });
    addAssignment({
      plan,
      startDate: new Date("2026-01-01T00:00:00Z"),
    });

    const t1 = new Date("2026-01-05T00:00:00Z");
    const t2 = new Date("2026-06-05T00:00:00Z");
    const t3 = new Date("2027-01-05T00:00:00Z");

    await generateUpcomingCharges(communityId, t1);
    await generateUpcomingCharges(communityId, t2);
    await generateUpcomingCharges(communityId, t3);

    // ONE_TIME plans should never accumulate more than one charge.
    expect(store.charges).toHaveLength(1);
  });

  it("paused assignments produce no charges", async () => {
    const communityId = "community-D";
    const plan = addPlan({ communityId });
    addAssignment({
      plan,
      startDate: new Date("2026-01-01T00:00:00Z"),
      isPaused: true,
    });

    const now = new Date("2026-01-15T12:00:00Z");

    const summaries = await generateUpcomingCharges(communityId, now);

    expect(summaries).toHaveLength(0);
    expect(store.charges).toHaveLength(0);
  });
});
