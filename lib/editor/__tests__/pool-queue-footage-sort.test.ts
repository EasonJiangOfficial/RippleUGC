/**
 * lib/editor/__tests__/pool-queue-footage-sort.test.ts — the editor-queue read
 * surfaces footage state. Footage-ready AVAILABLE tasks sort FIRST (an editor
 * claiming from the top gets work they can start now, not a task still waiting
 * on filming), oldest-footage-first so nothing starves; not-ready tasks keep
 * createdAt order behind them. footageReadyAt is serialized so the UI can render
 * the "Footage ready" badge.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

type Row = Record<string, unknown>;

const store = vi.hoisted(() => ({ available: [] as Row[] }));

const prismaMock = vi.hoisted(() => ({
  editTask: {
    findMany: vi.fn(async ({ where }: { where: Row }) =>
      where.status === "AVAILABLE" ? store.available.map((r) => ({ ...r })) : [],
    ),
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

import { getEditorPoolQueue } from "@/lib/editor/pool-queue";

function task(id: string, footageReadyAt: Date | null, createdAt: Date): Row {
  return {
    id,
    scheduledPostId: id,
    status: "AVAILABLE",
    revisionNote: null,
    editRevisionCount: 0,
    claimedAt: null,
    createdAt,
    footageReadyAt,
    creator: { id: "c-1", name: "Creator" },
    campaign: null,
    scheduledPost: { script: null, description: null, referenceVideoSnapshot: null },
  };
}

beforeEach(() => {
  store.available.length = 0;
  vi.clearAllMocks();
});

describe("getEditorPoolQueue — footage-first AVAILABLE ordering", () => {
  it("sorts footage-ready first (oldest footage first), not-ready last by createdAt", async () => {
    store.available.push(
      task("A", new Date("2026-07-11T05:00:00Z"), new Date("2026-07-10T00:00:00Z")),
      task("B", null, new Date("2026-07-08T00:00:00Z")),
      task("C", new Date("2026-07-11T02:00:00Z"), new Date("2026-07-09T00:00:00Z")),
      task("D", null, new Date("2026-07-09T00:00:00Z")),
    );

    const queue = await getEditorPoolQueue("editor-1", ["brand-1"]);

    expect(queue.available.map((r) => r.id)).toEqual(["C", "A", "B", "D"]);
    // footageReadyAt is serialized (ISO) for the ready rows, null for the rest.
    expect(queue.available[0].footageReadyAt).toBe("2026-07-11T02:00:00.000Z");
    expect(queue.available[2].footageReadyAt).toBeNull();
  });

  it("empty brandId short-circuits to empty buckets (never queries)", async () => {
    const queue = await getEditorPoolQueue("editor-1", []);
    expect(queue).toEqual({ available: [], claimed: [] });
    expect(prismaMock.editTask.findMany).not.toHaveBeenCalled();
  });
});
