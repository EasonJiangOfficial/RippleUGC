/**
 * Atomic manual reorder of course MODULES and LESSONS.
 *
 * The owner's words (2026-07-31): "allow me to rearange the course lessons and
 * modules … like the order of them".
 *
 * Same design constraint as the roadmap's D7 reorder, and tested for the same
 * reason: a single request carries the FULL new order and rewrites every row in
 * one transaction, so two racing reorders can only ever resolve to one of the
 * two submitted orders. A partial payload is rejected rather than merged,
 * because merging is exactly how interleaved writes produce an order neither
 * leader asked for — and it is also how `sortOrder` would drift into duplicates
 * and gaps.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    courseModule: { findMany: vi.fn(), update: vi.fn() },
    lesson: { findMany: vi.fn(), update: vi.fn() },
    course: { findMany: vi.fn() },
    $transaction: vi.fn((ops: unknown[]) => Promise.all(ops)),
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/storage", () => ({ createSignedDownloadUrl: vi.fn() }));

import {
  reorderCourseModules,
  reorderModuleLessons,
  MODULE_ORDER_BY,
  LESSON_ORDER_BY,
} from "@/lib/community/courses";

/** The (id → sortOrder) a transaction actually wrote, for either model. */
function written(model: { update: { mock: { calls: unknown[][] } } }): Record<string, number> {
  const out: Record<string, number> = {};
  for (const call of model.update.mock.calls) {
    const arg = call[0] as { where: { id: string }; data: { sortOrder: number } };
    out[arg.where.id] = arg.data.sortOrder;
  }
  return out;
}

/** The ORDER the updates were issued in (not the order they were assigned). */
function writeSequence(model: { update: { mock: { calls: unknown[][] } } }): string[] {
  return model.update.mock.calls.map((c) => (c[0] as { where: { id: string } }).where.id);
}

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.courseModule.update.mockImplementation((a: unknown) => Promise.resolve(a));
  prismaMock.lesson.update.mockImplementation((a: unknown) => Promise.resolve(a));
  prismaMock.$transaction.mockImplementation((ops: unknown[]) => Promise.all(ops));
});

describe("reorderCourseModules — a complete order produces a dense, gap-free numbering", () => {
  it("assigns 0..n-1 in the submitted order and persists it", async () => {
    prismaMock.courseModule.findMany.mockResolvedValue([{ id: "a" }, { id: "b" }, { id: "c" }]);

    const res = await reorderCourseModules("course-1", ["c", "a", "b"]);

    expect(res).toEqual({ ok: true });
    expect(written(prismaMock.courseModule)).toEqual({ c: 0, a: 1, b: 2 });
  });

  it("reads the module set from the COURSE, never from the payload", async () => {
    prismaMock.courseModule.findMany.mockResolvedValue([{ id: "a" }]);
    await reorderCourseModules("course-1", ["a"]);
    expect(prismaMock.courseModule.findMany).toHaveBeenCalledWith({
      where: { courseId: "course-1" },
      select: { id: true },
    });
  });

  it("normalises pre-existing sortOrder TIES — every row created before this feature is 0", async () => {
    // Production reality: `sortOrder Int @default(0)`, so untouched modules all
    // share 0. One drag must leave the whole container totally ordered.
    prismaMock.courseModule.findMany.mockResolvedValue([{ id: "a" }, { id: "b" }, { id: "c" }]);

    await reorderCourseModules("course-1", ["b", "c", "a"]);

    const orders = Object.values(written(prismaMock.courseModule)).sort((x, y) => x - y);
    expect(orders).toEqual([0, 1, 2]);
    expect(new Set(orders).size).toBe(3); // no duplicates survive
  });

  it("issues every write inside ONE transaction (all-or-nothing)", async () => {
    prismaMock.courseModule.findMany.mockResolvedValue([{ id: "a" }, { id: "b" }]);
    await reorderCourseModules("course-1", ["b", "a"]);
    expect(prismaMock.$transaction).toHaveBeenCalledTimes(1);
    expect((prismaMock.$transaction.mock.calls[0][0] as unknown[]).length).toBe(2);
  });

  it("issues writes in a STABLE id order so two concurrent reorders cannot deadlock", async () => {
    prismaMock.courseModule.findMany.mockResolvedValue([{ id: "m2" }, { id: "m1" }, { id: "m3" }]);
    await reorderCourseModules("course-1", ["m3", "m1", "m2"]);
    // Sorted by id, NOT by the submitted position — the whole point.
    expect(writeSequence(prismaMock.courseModule)).toEqual(["m1", "m2", "m3"]);
  });
});

describe("reorderCourseModules — a payload that is not a permutation is REJECTED, never merged", () => {
  beforeEach(() => {
    prismaMock.courseModule.findMany.mockResolvedValue([{ id: "a" }, { id: "b" }, { id: "c" }]);
  });

  it("rejects a PARTIAL order and writes nothing", async () => {
    const res = await reorderCourseModules("course-1", ["a", "b"]);
    expect(res).toEqual({ ok: false, reason: "incomplete_order", expected: 3, received: 2 });
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
    expect(prismaMock.courseModule.update).not.toHaveBeenCalled();
  });

  it("rejects a DUPLICATE id and writes nothing", async () => {
    const res = await reorderCourseModules("course-1", ["a", "a", "b"]);
    expect(res.ok).toBe(false);
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });

  it("rejects an id from ANOTHER course with no distinguishing error (no cross-tenant oracle)", async () => {
    const foreign = await reorderCourseModules("course-1", ["a", "b", "someone-elses"]);
    const partial = await reorderCourseModules("course-1", ["a", "b", "c", "c"]);
    expect(foreign.ok).toBe(false);
    expect(partial.ok).toBe(false);
    // Identical shape — a caller cannot tell "that id exists elsewhere" from
    // "that id is a duplicate".
    expect((foreign as { reason: string }).reason).toBe("incomplete_order");
    expect((partial as { reason: string }).reason).toBe("incomplete_order");
    expect(prismaMock.courseModule.update).not.toHaveBeenCalled();
  });

  it("maps a row deleted mid-write (Prisma P2025) to stale_order, not a 500", async () => {
    prismaMock.$transaction.mockRejectedValue(Object.assign(new Error("nope"), { code: "P2025" }));
    const res = await reorderCourseModules("course-1", ["c", "b", "a"]);
    expect(res).toEqual({ ok: false, reason: "stale_order", expected: 3, received: 3 });
  });

  it("re-throws a genuine database fault rather than disguising it as staleness", async () => {
    prismaMock.$transaction.mockRejectedValue(new Error("connection lost"));
    await expect(reorderCourseModules("course-1", ["c", "b", "a"])).rejects.toThrow(
      "connection lost",
    );
  });
});

describe("reorderModuleLessons", () => {
  it("assigns 0..n-1 in the submitted order", async () => {
    prismaMock.lesson.findMany.mockResolvedValue([{ id: "l1" }, { id: "l2" }, { id: "l3" }]);

    const res = await reorderModuleLessons("mod-1", ["l3", "l2", "l1"]);

    expect(res).toEqual({ ok: true });
    expect(written(prismaMock.lesson)).toEqual({ l3: 0, l2: 1, l1: 2 });
  });

  it("scopes the lesson set to the ONE module — a cross-module id can never be re-parented", async () => {
    // This is the structural guarantee that reordering never becomes moving.
    // "l-other" lives in a different module, so it is simply not in this
    // module's set and the payload fails the completeness check. No write, and
    // crucially no `moduleId` is ever assigned by this path.
    prismaMock.lesson.findMany.mockResolvedValue([{ id: "l1" }, { id: "l2" }]);

    const res = await reorderModuleLessons("mod-1", ["l1", "l2", "l-other"]);

    expect(res.ok).toBe(false);
    expect(prismaMock.lesson.update).not.toHaveBeenCalled();
    expect(prismaMock.lesson.findMany).toHaveBeenCalledWith({
      where: { moduleId: "mod-1" },
      select: { id: true },
    });
  });

  it("never writes a moduleId — this endpoint reorders, it does not move", async () => {
    prismaMock.lesson.findMany.mockResolvedValue([{ id: "l1" }, { id: "l2" }]);
    await reorderModuleLessons("mod-1", ["l2", "l1"]);
    for (const call of prismaMock.lesson.update.mock.calls) {
      expect(Object.keys((call[0] as { data: object }).data)).toEqual(["sortOrder"]);
    }
  });

  it("issues writes in a stable id order", async () => {
    prismaMock.lesson.findMany.mockResolvedValue([{ id: "lb" }, { id: "la" }]);
    await reorderModuleLessons("mod-1", ["lb", "la"]);
    expect(writeSequence(prismaMock.lesson)).toEqual(["la", "lb"]);
  });
});

describe("read-path ordering is TOTAL, so ties render deterministically", () => {
  // The trap: `sortOrder` defaults to 0, so production rows are full of ties
  // and Postgres may return tied rows in ANY order. A bare `{ sortOrder: "asc" }`
  // would render the same course differently on two consecutive loads, and a
  // drag computed against one of those renderings would persist an order the
  // leader never saw. Both read paths (leader + member) use these constants.
  it("modules tie-break on id (CourseModule has no createdAt column)", () => {
    expect(MODULE_ORDER_BY).toEqual([{ sortOrder: "asc" }, { id: "asc" }]);
  });

  it("lessons tie-break on createdAt then id", () => {
    expect(LESSON_ORDER_BY).toEqual([
      { sortOrder: "asc" },
      { createdAt: "asc" },
      { id: "asc" },
    ]);
  });

  it("every ordering ends in a UNIQUE key, which is what makes it total", () => {
    // Without a unique final key the order is only partial and ties stay
    // unspecified — the whole defect this guards.
    expect(MODULE_ORDER_BY.at(-1)).toEqual({ id: "asc" });
    expect(LESSON_ORDER_BY.at(-1)).toEqual({ id: "asc" });
  });

  it("gaps left by deletes are harmless — ordering never assumes contiguity", () => {
    // Deleting the middle of [0,1,2] leaves [0,2]. Sorting by these keys still
    // yields a correct order; nothing renumbers on delete and nothing needs to.
    const rows = [
      { id: "c", sortOrder: 2 },
      { id: "a", sortOrder: 0 },
    ];
    const sorted = [...rows].sort((x, y) => x.sortOrder - y.sortOrder || x.id.localeCompare(y.id));
    expect(sorted.map((r) => r.id)).toEqual(["a", "c"]);
  });
});
