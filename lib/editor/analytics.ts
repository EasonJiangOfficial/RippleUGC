/**
 * Editor productivity analytics — per-editor "videos edited" + "avg edit time",
 * for the community/brand LEADER + MANAGER dashboard.
 *
 * MONEY-FREE by construction: this module reasons ONLY about DONE counts and
 * edit durations (editDoneAt − editStartedAt). It never reads, computes, or
 * returns any pay/earnings/payout field — editors are measured on throughput,
 * never money.
 *
 * The math lives in the pure `computeEditorProductivity` (exhaustively tested);
 * `getEditorProductivity` is the thin DB wrapper that scopes to an org's
 * editors + that org's members' posts before delegating.
 */
import { prisma } from "@/lib/prisma";
import { EDITOR_STAFF_ROLES } from "@/lib/editor/session";

/** One editor's identity for the productivity table. */
export interface EditorMeta {
  userId: string;
  name: string | null;
  email: string;
  image: string | null;
}

/** The minimal shape of a DONE-edited post the math needs. */
export interface EditedPostRow {
  editedByUserId: string | null;
  editorState: string;
  editStartedAt: Date | null;
  editDoneAt: Date | null;
  editRevisionCount?: number;
}

/** Per-editor productivity — MONEY-FREE (no earnings fields, ever). */
export interface EditorProductivity {
  userId: string;
  name: string | null;
  email: string;
  image: string | null;
  /** Count of DONE rows credited to this editor (period-scoped by the caller). */
  videosEdited: number;
  /**
   * Mean edit duration in milliseconds over DONE rows that have BOTH stamps.
   * `null` when there is no such row (avoids NaN / a fake 0-ms average).
   */
  avgEditMs: number | null;
}

/**
 * Pure productivity math. Groups `rows` by `editedByUserId` and, for each editor
 * in `editors`, reports:
 *   - videosEdited: number of DONE rows credited to them
 *   - avgEditMs:    mean (editDoneAt − editStartedAt) over DONE rows with BOTH
 *                   stamps and a non-negative duration; `null` if none qualify.
 *
 * Every editor in `editors` appears exactly once (even with zero edits → 0 /
 * null), so the leader sees their whole editing staff. Rows whose editor is not
 * in `editors`, or that are not DONE, are ignored. Sorted by videosEdited desc,
 * then name/email for stability.
 */
export function computeEditorProductivity(
  rows: readonly EditedPostRow[],
  editors: readonly EditorMeta[],
): EditorProductivity[] {
  const doneByEditor = new Map<string, EditedPostRow[]>();
  for (const row of rows) {
    if (row.editorState !== "DONE") continue;
    if (!row.editedByUserId) continue;
    const list = doneByEditor.get(row.editedByUserId) ?? [];
    list.push(row);
    doneByEditor.set(row.editedByUserId, list);
  }

  const result = editors.map((editor) => {
    const doneRows = doneByEditor.get(editor.userId) ?? [];
    const durations: number[] = [];
    for (const row of doneRows) {
      if (!row.editStartedAt || !row.editDoneAt) continue; // missing stamp → excluded
      const ms = row.editDoneAt.getTime() - row.editStartedAt.getTime();
      if (!Number.isFinite(ms) || ms < 0) continue; // guard clock skew / bad data
      durations.push(ms);
    }
    const avgEditMs =
      durations.length > 0
        ? durations.reduce((a, b) => a + b, 0) / durations.length
        : null;

    return {
      userId: editor.userId,
      name: editor.name,
      email: editor.email,
      image: editor.image,
      videosEdited: doneRows.length,
      avgEditMs,
    };
  });

  result.sort((a, b) => {
    if (b.videosEdited !== a.videosEdited) return b.videosEdited - a.videosEdited;
    return (a.name ?? a.email).localeCompare(b.name ?? b.email);
  });

  return result;
}

/**
 * Resolve editor productivity for one org (community or brand).
 *
 * Doubly org-scoped: only editors who hold an EDITOR team seat in `orgId`, and
 * only DONE-edited posts whose CREATOR is a current member of `orgId`. An
 * editor's work in a different org can never leak in.
 *
 * @param orgId  the acting org (brandId) — from `requireOrgLeader`.
 * @param since  optional lower bound on `editDoneAt` (period filter).
 */
export async function getEditorProductivity(
  orgId: string,
  opts: { since?: Date } = {},
): Promise<EditorProductivity[]> {
  const editorMemberships = await prisma.brandTeamMember.findMany({
    where: { brandId: orgId, role: { in: [...EDITOR_STAFF_ROLES] } },
    select: {
      userId: true,
      user: { select: { name: true, email: true, image: true } },
    },
  });

  if (editorMemberships.length === 0) return [];

  const editors: EditorMeta[] = editorMemberships.map((m) => ({
    userId: m.userId,
    name: m.user.name,
    email: m.user.email,
    image: m.user.image,
  }));
  const editorIds = editors.map((e) => e.userId);

  const rows = await prisma.scheduledPost.findMany({
    where: {
      editorState: "DONE",
      editedByUserId: { in: editorIds },
      ...(opts.since ? { editDoneAt: { gte: opts.since } } : {}),
      // Org scope: the post's creator is a current member of THIS org.
      user: { creatorMemberships: { some: { brandId: orgId } } },
    },
    select: {
      editedByUserId: true,
      editorState: true,
      editStartedAt: true,
      editDoneAt: true,
    },
  });

  return computeEditorProductivity(rows, editors);
}

/** Self-scoped editor metrics for the /editor dashboard strip — MONEY-FREE. */
export interface EditorSelfPerformance {
  videosEdited: number;
  avgEditMs: number | null;
  /** Mean revision rounds per finished edit in the selected period. */
  avgRevisionsPerVideo: number | null;
  inEditingNow: number;
  assignedStudents: number;
}

/** Mean editRevisionCount over DONE rows; null when there are none. */
export function computeAvgRevisionsPerVideo(
  rows: readonly Pick<EditedPostRow, "editRevisionCount">[],
): number | null {
  if (rows.length === 0) return null;
  const sum = rows.reduce((acc, row) => acc + (row.editRevisionCount ?? 0), 0);
  return sum / rows.length;
}

/**
 * Productivity metrics for the acting editor only, scoped to their assigned
 * students. Used by GET /api/editor/performance.
 */
export async function getEditorSelfPerformance(
  editorUserId: string,
  creatorUserIds: string[],
  opts: { since?: Date } = {},
): Promise<EditorSelfPerformance> {
  if (creatorUserIds.length === 0) {
    return {
      videosEdited: 0,
      avgEditMs: null,
      avgRevisionsPerVideo: null,
      inEditingNow: 0,
      assignedStudents: 0,
    };
  }

  const [doneRows, inEditingNow] = await Promise.all([
    prisma.scheduledPost.findMany({
      where: {
        editorState: "DONE",
        editedByUserId: editorUserId,
        userId: { in: creatorUserIds },
        ...(opts.since ? { editDoneAt: { gte: opts.since } } : {}),
      },
      select: {
        editedByUserId: true,
        editorState: true,
        editStartedAt: true,
        editDoneAt: true,
        editRevisionCount: true,
      },
    }),
    prisma.scheduledPost.count({
      where: {
        userId: { in: creatorUserIds },
        creativePhase: "EDITING",
      },
    }),
  ]);

  const [self] = computeEditorProductivity(doneRows, [
    { userId: editorUserId, name: null, email: "", image: null },
  ]);

  return {
    videosEdited: self?.videosEdited ?? 0,
    avgEditMs: self?.avgEditMs ?? null,
    avgRevisionsPerVideo: computeAvgRevisionsPerVideo(doneRows),
    inEditingNow,
    assignedStudents: creatorUserIds.length,
  };
}
