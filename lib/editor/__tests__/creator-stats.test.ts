/**
 * F6 (post-#714 audit): the per-student creator-stats page MUST average
 * NET-of-breaks durations via the SHARED `resolveEditDurationMs` — identical to
 * the editor-dashboard / productivity resolver — instead of raw stamp deltas.
 *
 * These tests prove PARITY: the same DONE rows fed through `getEditorCreatorStats`
 * (the F6 wrapper) and through `computeEditorProductivity` (the dashboard/leader
 * resolver) yield the SAME average, INCLUDING a genuine-zero (all-break) row that
 * the pre-F6 raw-delta math would have over-counted from its gross stamps.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  scheduledPost: { findMany: vi.fn(), count: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { getEditorCreatorStats } from "@/lib/editor/creator-stats";
import {
  computeEditorProductivity,
  type EditedPostRow,
} from "@/lib/editor/analytics";

const MIN = 60_000;
const EDITOR = "ed-1";
const CREATOR = "creator-a";

/** Rows that exercise all three resolver branches (positive/genuine-zero/legacy). */
const ROWS: EditedPostRow[] = [
  // net 30m (gross would be 50m) → 30m
  {
    editedByUserId: EDITOR,
    editorState: "DONE",
    editStartedAt: new Date(0),
    editDoneAt: new Date(50 * MIN),
    editNetMs: 30 * MIN,
    editBreakCount: 1,
  },
  // GENUINE zero: net 0 with breaks, gross stamps span 40m → 0 (NOT 40m)
  {
    editedByUserId: EDITOR,
    editorState: "DONE",
    editStartedAt: new Date(0),
    editDoneAt: new Date(40 * MIN),
    editNetMs: 0,
    editBreakCount: 2,
  },
  // legacy: net 0, no breaks, stamps 20m apart → gross 20m
  {
    editedByUserId: EDITOR,
    editorState: "DONE",
    editStartedAt: new Date(0),
    editDoneAt: new Date(20 * MIN),
    editNetMs: 0,
    editBreakCount: 0,
  },
];

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.scheduledPost.findMany.mockResolvedValue(ROWS);
  mockPrisma.scheduledPost.count.mockResolvedValue(4);
});

describe("getEditorCreatorStats — net-aware, resolver parity (F6)", () => {
  it("selects editNetMs + editBreakCount so the resolver can apply the genuine-zero rule", async () => {
    await getEditorCreatorStats(EDITOR, CREATOR, new Date("2026-06-01"));
    const select = mockPrisma.scheduledPost.findMany.mock.calls[0]![0].select;
    expect(select.editNetMs).toBe(true);
    expect(select.editBreakCount).toBe(true);
  });

  it("averages NET durations (30m + 0m + 20m)/3 — the genuine-zero row contributes 0, not its 40m gross", async () => {
    const stats = await getEditorCreatorStats(EDITOR, CREATOR, new Date("2026-06-01"));
    expect(stats.videosEdited).toBe(3);
    expect(stats.avgEditMs).toBe((30 * MIN + 0 + 20 * MIN) / 3);
    expect(stats.inEditingNow).toBe(4);
  });

  it("is IDENTICAL to the dashboard/productivity resolver on the same rows (parity)", async () => {
    const stats = await getEditorCreatorStats(EDITOR, CREATOR, new Date("2026-06-01"));
    const [viaDashboard] = computeEditorProductivity(ROWS, [
      { userId: EDITOR, name: null, email: "", image: null },
    ]);
    expect(stats.avgEditMs).toBe(viaDashboard!.avgEditMs);
    expect(stats.videosEdited).toBe(viaDashboard!.videosEdited);
  });

  it("scopes the query to the one creator + editor and DONE rows only", async () => {
    await getEditorCreatorStats(EDITOR, CREATOR, new Date("2026-06-01"));
    const where = mockPrisma.scheduledPost.findMany.mock.calls[0]![0].where;
    expect(where.userId).toBe(CREATOR);
    expect(where.editedByUserId).toBe(EDITOR);
    expect(where.editorState).toBe("DONE");
  });
});
