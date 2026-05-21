/**
 * Tests for the aggregation logic in
 * GET /api/admin/portfolio-builder/overview.
 *
 * The route turns Prisma `groupBy` results into dense status→count maps
 * (every known status present, defaulting to 0). This mirrors and tests that
 * densification logic as pure functions.
 */
import { describe, it, expect } from "vitest";

const PORTFOLIO_STATUSES = [
  "PENDING",
  "GENERATING",
  "LIVE_TRIAL",
  "PAID",
  "GENERATION_FAILED",
  "TAKEN_DOWN",
  "DELETED",
] as const;

const JOB_STATUSES = [
  "QUEUED",
  "RUNNING",
  "SUCCEEDED",
  "FAILED",
  "NEEDS_APPROVAL",
] as const;

/** Mirror of the densify logic in route.ts. */
function densify(
  keys: readonly string[],
  groups: { status: string; _count: { _all: number } }[],
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const k of keys) out[k] = 0;
  for (const g of groups) out[g.status] = g._count._all;
  return out;
}

describe("portfolio overview — densify portfolio status map", () => {
  it("returns every status key with 0 when there are no rows", () => {
    const map = densify(PORTFOLIO_STATUSES, []);
    expect(Object.keys(map).sort()).toEqual([...PORTFOLIO_STATUSES].sort());
    for (const v of Object.values(map)) expect(v).toBe(0);
  });

  it("fills counts from groupBy results", () => {
    const map = densify(PORTFOLIO_STATUSES, [
      { status: "LIVE_TRIAL", _count: { _all: 4 } },
      { status: "PAID", _count: { _all: 2 } },
    ]);
    expect(map.LIVE_TRIAL).toBe(4);
    expect(map.PAID).toBe(2);
    expect(map.PENDING).toBe(0);
    expect(map.GENERATION_FAILED).toBe(0);
  });

  it("keeps missing statuses at 0 even with partial data", () => {
    const map = densify(PORTFOLIO_STATUSES, [
      { status: "GENERATION_FAILED", _count: { _all: 1 } },
    ]);
    expect(map.GENERATION_FAILED).toBe(1);
    expect(map.GENERATING).toBe(0);
  });
});

describe("portfolio overview — densify job status map", () => {
  it("returns every job status key with 0 when there are no jobs", () => {
    const map = densify(JOB_STATUSES, []);
    expect(Object.keys(map).sort()).toEqual([...JOB_STATUSES].sort());
    for (const v of Object.values(map)) expect(v).toBe(0);
  });

  it("counts NEEDS_APPROVAL jobs", () => {
    const map = densify(JOB_STATUSES, [
      { status: "NEEDS_APPROVAL", _count: { _all: 3 } },
      { status: "FAILED", _count: { _all: 5 } },
    ]);
    expect(map.NEEDS_APPROVAL).toBe(3);
    expect(map.FAILED).toBe(5);
    expect(map.SUCCEEDED).toBe(0);
  });
});

describe("portfolio overview — queue depth fallback", () => {
  /** Mirror of the queue-counts shaping in route.ts. */
  function shapeQueueDepth(
    counts: Record<string, number> | null,
  ): {
    waiting: number;
    active: number;
    delayed: number;
    failed: number;
    available: boolean;
  } {
    if (!counts) {
      return {
        waiting: 0,
        active: 0,
        delayed: 0,
        failed: 0,
        available: false,
      };
    }
    return {
      waiting: counts.waiting ?? 0,
      active: counts.active ?? 0,
      delayed: counts.delayed ?? 0,
      failed: counts.failed ?? 0,
      available: true,
    };
  }

  it("marks queue unavailable when Redis lookup fails (null counts)", () => {
    const depth = shapeQueueDepth(null);
    expect(depth.available).toBe(false);
    expect(depth.waiting).toBe(0);
  });

  it("shapes a successful counts response", () => {
    const depth = shapeQueueDepth({
      waiting: 7,
      active: 1,
      delayed: 0,
      failed: 2,
    });
    expect(depth).toEqual({
      waiting: 7,
      active: 1,
      delayed: 0,
      failed: 2,
      available: true,
    });
  });

  it("defaults missing count keys to 0", () => {
    const depth = shapeQueueDepth({ waiting: 3 });
    expect(depth.waiting).toBe(3);
    expect(depth.active).toBe(0);
    expect(depth.delayed).toBe(0);
    expect(depth.failed).toBe(0);
  });
});
