/**
 * Editor workspace dashboard — productivity overview, trends, per-student
 * breakdown, editor queue snapshot, and recent activity.
 *
 * The queue counts ONLY posts in the creator's EDITING phase, bucketed by the
 * editor sub-workflow (NOT_STARTED / IN_PROGRESS) — never creator-side phases.
 *
 * MONEY-FREE: counts + edit durations only. Never reads pay/earnings/payout.
 */
import { prisma } from "@/lib/prisma";
import {
  getEditorSelfPerformance,
  type EditorSelfPerformance,
  type EditedPostRow,
} from "@/lib/editor/analytics";
import {
  buildEditorQueueSnapshot,
  emptyEditorQueueSnapshot,
  type EditorQueueSnapshot,
} from "@/lib/editor/queue";
import { dayKeysInWindow, toDateKey } from "@/lib/workspace/date-keys";
import type { WorkspacePeriod } from "@/lib/workspace/period";

export type { EditorQueueSnapshot };

export interface EditorDashboardOpts {
  since: Date;
  period: WorkspacePeriod;
}

export interface EditorTrendPoint {
  date: string;
  count: number;
}

export interface EditorStudentStats {
  userId: string;
  name: string | null;
  email: string;
  videosEdited: number;
  avgEditMs: number | null;
  inEditing: number;
}

export interface EditorRecentActivity {
  postId: string;
  title: string;
  studentName: string | null;
  editDoneAt: Date;
}

export interface EditorDashboard {
  period: WorkspacePeriod;
  overview: EditorSelfPerformance;
  trend: EditorTrendPoint[];
  byStudent: EditorStudentStats[];
  queueSnapshot: EditorQueueSnapshot;
  recentActivity: EditorRecentActivity[];
}

/** Pure daily bucketing for edit completions — testable without Prisma. */
export function groupEditCompletionsByDay(
  rows: readonly { editDoneAt: Date | null }[],
  dayKeys: readonly string[],
): EditorTrendPoint[] {
  const counts = new Map<string, number>();
  for (const key of dayKeys) counts.set(key, 0);
  for (const row of rows) {
    if (!row.editDoneAt) continue;
    const key = toDateKey(row.editDoneAt);
    if (!counts.has(key)) continue;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return dayKeys.map((date) => ({ date, count: counts.get(date) ?? 0 }));
}

function computeStudentEditStats(
  rows: readonly EditedPostRow[],
): Pick<EditorStudentStats, "videosEdited" | "avgEditMs"> {
  const doneRows = rows.filter((r) => r.editorState === "DONE");
  const durations: number[] = [];
  for (const row of doneRows) {
    if (!row.editStartedAt || !row.editDoneAt) continue;
    const ms = row.editDoneAt.getTime() - row.editStartedAt.getTime();
    if (!Number.isFinite(ms) || ms < 0) continue;
    durations.push(ms);
  }
  return {
    videosEdited: doneRows.length,
    avgEditMs:
      durations.length > 0
        ? durations.reduce((a, b) => a + b, 0) / durations.length
        : null,
  };
}

export async function getEditorDashboard(
  editorUserId: string,
  creatorUserIds: string[],
  opts: EditorDashboardOpts,
): Promise<EditorDashboard> {
  const { since, period } = opts;

  if (creatorUserIds.length === 0) {
    return {
      period,
      overview: await getEditorSelfPerformance(editorUserId, [], { since }),
      trend: [],
      byStudent: [],
      queueSnapshot: emptyEditorQueueSnapshot(),
      recentActivity: [],
    };
  }

  const dayKeys = dayKeysInWindow(since);
  const editingWhere = {
    userId: { in: creatorUserIds },
    creativePhase: "EDITING" as const,
  };

  const [
    overview,
    doneForTrend,
    doneForByStudent,
    editingRows,
    editingCounts,
    recentRows,
    students,
  ] = await Promise.all([
    getEditorSelfPerformance(editorUserId, creatorUserIds, { since }),
    prisma.scheduledPost.findMany({
      where: {
        editorState: "DONE",
        editedByUserId: editorUserId,
        userId: { in: creatorUserIds },
        editDoneAt: { gte: since },
      },
      select: { editDoneAt: true },
    }),
    prisma.scheduledPost.findMany({
      where: {
        editorState: "DONE",
        editedByUserId: editorUserId,
        userId: { in: creatorUserIds },
        editDoneAt: { gte: since },
      },
      select: {
        userId: true,
        editedByUserId: true,
        editorState: true,
        editStartedAt: true,
        editDoneAt: true,
      },
    }),
    prisma.scheduledPost.findMany({
      where: editingWhere,
      select: { editorState: true },
    }),
    prisma.scheduledPost.groupBy({
      by: ["userId"],
      where: editingWhere,
      _count: { _all: true },
    }),
    prisma.scheduledPost.findMany({
      where: {
        editorState: "DONE",
        editedByUserId: editorUserId,
        userId: { in: creatorUserIds },
        editDoneAt: { not: null },
      },
      select: {
        id: true,
        description: true,
        editDoneAt: true,
        user: { select: { name: true } },
      },
      orderBy: { editDoneAt: "desc" },
      take: 10,
    }),
    prisma.user.findMany({
      where: { id: { in: creatorUserIds } },
      select: { id: true, name: true, email: true },
      orderBy: [{ name: "asc" }, { email: "asc" }],
    }),
  ]);

  const trend = groupEditCompletionsByDay(doneForTrend, dayKeys);

  const editingByUser = new Map(
    editingCounts.map((g) => [g.userId, g._count._all]),
  );

  const doneByStudent = new Map<string, EditedPostRow[]>();
  for (const row of doneForByStudent) {
    const list = doneByStudent.get(row.userId) ?? [];
    list.push(row);
    doneByStudent.set(row.userId, list);
  }

  const byStudent: EditorStudentStats[] = students.map((student) => {
    const stats = computeStudentEditStats(doneByStudent.get(student.id) ?? []);
    return {
      userId: student.id,
      name: student.name,
      email: student.email,
      ...stats,
      inEditing: editingByUser.get(student.id) ?? 0,
    };
  });

  const queueSnapshot = buildEditorQueueSnapshot(editingRows);

  const recentActivity: EditorRecentActivity[] = recentRows
    .filter((r): r is typeof r & { editDoneAt: Date } => r.editDoneAt != null)
    .map((r) => ({
      postId: r.id,
      title: r.description,
      studentName: r.user.name,
      editDoneAt: r.editDoneAt,
    }));

  return {
    period,
    overview,
    trend,
    byStudent,
    queueSnapshot,
    recentActivity,
  };
}
