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
  resolveEditDurationMs,
  type EditorSelfPerformance,
  type EditedPostRow,
} from "@/lib/editor/analytics";
import {
  buildEditorQueueSnapshot,
  emptyEditorQueueSnapshot,
  type EditorQueueSnapshot,
} from "@/lib/editor/queue";
import {
  bucketEditDurations,
  bucketRevisionCounts,
  emptyDistribution,
  DURATION_BUCKET_LABELS,
  REVISION_BUCKET_LABELS,
  type Distribution,
} from "@/lib/editor/edit-distribution";
import {
  VIEWER_POST_SELECT,
  projectViewerPost,
  type ProjectableScheduledPost,
} from "@/lib/planner/viewer-projection";
import type { ViewerPlannerPost } from "@/lib/planner/viewer-post";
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
  // ─── Ultra Inc 8 activity depth (req H) — MONEY-FREE enrichment ────────────
  /** Campaign the finished post belongs to (subtitle context). */
  campaignName: string | null;
  /** Uploaded-video id → the feed renders a VideoThumbnail. */
  thumbnailVideoId: string | null;
  /** Preloaded thumbnail URL (instant paint). */
  thumbnailUrl: string | null;
  /** Accumulated net editing ms (for the "took 42m" duration label). */
  editNetMs: number;
  /** Accumulated closed-break count (for the "· 2 breaks" suffix). */
  editBreakCount: number;
  /** Money-free post payload → clicking the row opens the read-only detail. */
  post: ViewerPlannerPost;
}

export interface EditorDashboard {
  period: WorkspacePeriod;
  overview: EditorSelfPerformance;
  trend: EditorTrendPoint[];
  byStudent: EditorStudentStats[];
  queueSnapshot: EditorQueueSnapshot;
  recentActivity: EditorRecentActivity[];
  /**
   * Spread behind `overview.avgEditMs`. Built from the SAME rows and the SAME
   * `resolveEditDurationMs` the average uses (see `buildEditDistributions`), so
   * the histogram and the tile can never describe different numbers.
   */
  editTimeDistribution: Distribution;
  /** Spread behind `overview.avgRevisionsPerVideo`. Same rows, same field. */
  revisionDistribution: Distribution;
}

/**
 * Both distributions, from ONE pass over the finished-edit rows.
 *
 * ═══ THE "ONE SOURCE PER NUMBER" PROOF ═════════════════════════════════════
 * These rows carry the identical `where` clause `getEditorSelfPerformance`
 * uses for the overview tiles (DONE + this editor + these creators +
 * editDoneAt >= since), and each metric is derived by the same rule the tile
 * is derived by:
 *   - durations: `resolveEditDurationMs` — the exact function
 *     `computeEditorProductivity` averages into `overview.avgEditMs`, so every
 *     value the histogram bins is a value the mean was taken over. Rows it
 *     cannot resolve are skipped HERE too, which is why `sampleCount` may be
 *     below `videosEdited` rather than silently binning a zero.
 *   - revisions: `editRevisionCount ?? 0` over EVERY done row — the exact
 *     expression `computeAvgRevisionsPerVideo` sums, so `sampleCount` equals
 *     `videosEdited` and the bucket mean IS `avgRevisionsPerVideo`.
 * Pinned by `lib/editor/__tests__/dashboard-distributions.test.ts`.
 */
export function buildEditDistributions(rows: readonly EditedPostRow[]): {
  editTimeDistribution: Distribution;
  revisionDistribution: Distribution;
} {
  return {
    editTimeDistribution: bucketEditDurations(
      rows.map((row) => resolveEditDurationMs(row)),
    ),
    revisionDistribution: bucketRevisionCounts(
      rows.map((row) => row.editRevisionCount ?? 0),
    ),
  };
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
    const ms = resolveEditDurationMs(row); // NET of breaks (req F)
    if (ms == null) continue;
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
      editTimeDistribution: emptyDistribution(DURATION_BUCKET_LABELS),
      revisionDistribution: emptyDistribution(REVISION_BUCKET_LABELS),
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
        editNetMs: true, // req F: student avg is net of breaks
        editBreakCount: true, // F5: disambiguates a genuine-zero net from legacy
        // Feeds the revision distribution behind the "Avg revisions" tile.
        // Same rows, same field, same `?? 0` the tile's mean sums — see
        // `buildEditDistributions`.
        editRevisionCount: true,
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
      // Reuse the money-free planner projection (VIEWER_POST_SELECT) so the feed
      // row carries a full ViewerPlannerPost for click-to-open, PLUS editDoneAt +
      // the student name for the message/subtitle. Never widens to any pay field.
      select: {
        ...VIEWER_POST_SELECT,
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
    .map((r) => {
      // Admins/editors get NO raw download link in the activity payload
      // (includeVideoUrl=false); the read-only detail still streams by video id.
      const post = projectViewerPost(
        r as unknown as ProjectableScheduledPost,
        false,
      );
      return {
        postId: r.id,
        title: r.description ?? "",
        studentName: r.user.name,
        editDoneAt: r.editDoneAt,
        campaignName: r.campaign?.name ?? null,
        thumbnailVideoId: post.video?.id ?? null,
        thumbnailUrl: post.video?.thumbnailUrl ?? null,
        editNetMs: post.editNetMs ?? 0,
        editBreakCount: post.editBreakCount ?? 0,
        post,
      };
    });

  return {
    period,
    overview,
    trend,
    byStudent,
    queueSnapshot,
    recentActivity,
    // `doneForByStudent` IS the overview's row set (identical where clause) —
    // bucketed here on the server, never shipped to the client to reduce there.
    ...buildEditDistributions(doneForByStudent),
  };
}
