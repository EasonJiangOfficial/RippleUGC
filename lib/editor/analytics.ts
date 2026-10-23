import { OUT_AT_EDITOR_WHERE } from "@/lib/posts/editor-hold";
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
import { currentDeliveredVideoCount } from "@/lib/editor/delivery-state";
import { EDITOR_STAFF_ROLES } from "@/lib/editor/session";
import { resolveDisplayImage } from "@/lib/resolve-image";

/** One editor's identity for the productivity table. */
export interface EditorMeta {
  userId: string;
  name: string | null;
  email: string;
  image: string | null;
}

/** The minimal shape of a DONE-edited post the math needs. */
export interface EditedPostRow {
  id?: string;
  editedByUserId: string | null;
  editorState: string;
  editStartedAt: Date | null;
  editDoneAt: Date | null;
  editRevisionCount?: number;
  /**
   * ACCUMULATED net editing ms (gross − Σ closed breaks, summed across every
   * revision round), stored at FINISH. When present and > 0 it is the
   * authoritative duration for the average (req F: net of breaks). Legacy DONE
   * rows edited before Ultra Inc 8 carry 0 → we fall back to the gross stamp
   * delta so their averages don't collapse.
   */
  editNetMs?: number;
  /**
   * ACCUMULATED closed-break count. It DISAMBIGUATES a stored `editNetMs === 0`:
   * with breakCount > 0 the zero is an AUTHORITATIVE genuine zero (an all-break
   * session that netted no editing time); with breakCount === 0 the zero is a
   * legacy/defaulted row that never recorded a net, so we fall back to gross (F5).
   */
  editBreakCount?: number;
}

export interface CompletedPoolRequestRow {
  editorUserId: string | null;
  scheduledPostId: string | null;
  deliveredVideoCount: number;
  videoCount?: number;
  deliveredAssetPath?: string | null;
  plannedPostIds?: unknown;
}

/** Include every finished pool cut, subtracting its linked DONE post once. */
export function countCompletedVideos(
  editorUserId: string,
  doneRows: readonly EditedPostRow[],
  poolRequests: readonly CompletedPoolRequestRow[],
): number {
  const postIds = new Set(doneRows.filter((post) => post.editedByUserId === editorUserId).map((post) => post.id));
  return doneRows.filter((post) => post.editedByUserId === editorUserId).length +
    poolRequests.filter((request) => request.editorUserId === editorUserId).reduce((total, request) => {
      const count = request.videoCount === undefined
        ? request.deliveredVideoCount
        : currentDeliveredVideoCount({
            status: "DELIVERED", videoCount: request.videoCount,
            deliveredAssetPath: request.deliveredAssetPath ?? null,
            deliveredVideoCount: request.deliveredVideoCount,
          });
      const plannedPostIds = Array.isArray(request.plannedPostIds)
        ? request.plannedPostIds.filter((id): id is string => typeof id === "string") : [];
      const linkedPostIds = plannedPostIds.length
        ? plannedPostIds
        : request.scheduledPostId ? [request.scheduledPostId] : [];
      const alreadyCounted = count > 0
        ? linkedPostIds.slice(0, count).filter((id) => postIds.has(id)).length
        : 0;
      return total + count - alreadyCounted;
    }, 0);
}

/**
 * Resolve ONE DONE row's editing duration in ms, NET of breaks (req F / F5):
 *   - `editNetMs > 0`                       → authoritative (net of breaks,
 *     accumulated across re-edits; survives a revision cycle nulling the stamps).
 *   - `editNetMs === 0 && editBreakCount > 0` → authoritative GENUINE zero: the
 *     session was entirely breaks, so the real net is 0 (return 0, do NOT fall
 *     back to the gross stamp delta which would over-count the break time).
 *   - `editBreakCount === 0` (or editNetMs absent) → gross `editDoneAt −
 *     editStartedAt` (legacy/defaulted rows), guarding missing stamps + skew.
 * Returns `null` when no valid duration can be derived (excluded from the mean).
 */
export function resolveEditDurationMs(
  row: Pick<EditedPostRow, "editStartedAt" | "editDoneAt" | "editNetMs" | "editBreakCount">,
): number | null {
  if (row.editNetMs != null && row.editNetMs > 0) return row.editNetMs;
  // Genuine zero: a net of exactly 0 backed by at least one recorded break is a
  // real all-break session, not a legacy row missing its net.
  if (row.editNetMs === 0 && (row.editBreakCount ?? 0) > 0) return 0;
  if (!row.editStartedAt || !row.editDoneAt) return null;
  const ms = row.editDoneAt.getTime() - row.editStartedAt.getTime();
  if (!Number.isFinite(ms) || ms < 0) return null;
  return ms;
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
   * Mean edit duration in ms over DONE rows, NET of breaks (req F): each row
   * contributes its stored `editNetMs` when positive, else the gross stamp
   * delta. `null` when no row yields a valid duration (avoids NaN / fake 0-ms).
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
  poolRequests: readonly CompletedPoolRequestRow[] = [],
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
      const ms = resolveEditDurationMs(row); // NET of breaks (req F)
      if (ms == null) continue; // missing stamp / clock skew → excluded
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
      videosEdited: countCompletedVideos(editor.userId, doneRows, poolRequests),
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

  // Resolved HERE, at the one place the editor list is built, so the
  // `image: editor.image` further down carries the resolved value for free.
  // A bare `avatars/<id>/profile.jpg` key in an <img src> resolves against the
  // current route and 404s to a broken-image glyph; these rows render as
  // avatars in LeaderEditorOverviewView -> AssignedPersonCard.
  const editors: EditorMeta[] = await Promise.all(
    editorMemberships.map(async (m) => ({
      userId: m.userId,
      name: m.user.name,
      email: m.user.email,
      image: await resolveDisplayImage(m.user.image),
    })),
  );
  const editorIds = editors.map((e) => e.userId);

  const [rows, poolRequests] = await Promise.all([prisma.scheduledPost.findMany({
    where: {
      editorState: "DONE",
      editedByUserId: { in: editorIds },
      ...(opts.since ? { editDoneAt: { gte: opts.since } } : {}),
      // Org scope: the post's creator is a current member of THIS org.
      user: { creatorMemberships: { some: { brandId: orgId } } },
    },
    select: {
      id: true,
      editedByUserId: true,
      editorState: true,
      editStartedAt: true,
      editDoneAt: true,
      editNetMs: true, // req F: prefer stored net-of-breaks duration
      editBreakCount: true, // F5: disambiguates a genuine-zero net from legacy
    },
  }), prisma.editRequest.findMany({
    where: {
      status: "DELIVERED",
      editorUserId: { in: editorIds },
      creator: { creatorMemberships: { some: { brandId: orgId } } },
      ...(opts.since ? { deliveredAt: { gte: opts.since } } : {}),
    },
    select: { editorUserId: true, scheduledPostId: true, plannedPostIds: true, deliveredVideoCount: true, videoCount: true, deliveredAssetPath: true },
  })]);

  return computeEditorProductivity(rows, editors, poolRequests);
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

  const [doneRows, inEditingNow, poolRequests] = await Promise.all([
    prisma.scheduledPost.findMany({
      where: {
        editorState: "DONE",
        editedByUserId: editorUserId,
        userId: { in: creatorUserIds },
        ...(opts.since ? { editDoneAt: { gte: opts.since } } : {}),
      },
      select: {
        id: true,
        editedByUserId: true,
        editorState: true,
        editStartedAt: true,
        editDoneAt: true,
        editRevisionCount: true,
        editNetMs: true, // req F: prefer stored net-of-breaks duration
        editBreakCount: true, // F5: disambiguates a genuine-zero net from legacy
      },
    }),
    prisma.scheduledPost.count({
      where: {
        userId: { in: creatorUserIds },
        ...OUT_AT_EDITOR_WHERE,
      },
    }),
    prisma.editRequest.findMany({
      where: {
        status: "DELIVERED", editorUserId,
        creatorUserId: { in: creatorUserIds },
        ...(opts.since ? { deliveredAt: { gte: opts.since } } : {}),
      },
      select: { editorUserId: true, scheduledPostId: true, plannedPostIds: true, deliveredVideoCount: true, videoCount: true, deliveredAssetPath: true },
    }),
  ]);

  const [self] = computeEditorProductivity(doneRows, [
    { userId: editorUserId, name: null, email: "", image: null },
  ], poolRequests);

  return {
    videosEdited: self?.videosEdited ?? 0,
    avgEditMs: self?.avgEditMs ?? null,
    avgRevisionsPerVideo: computeAvgRevisionsPerVideo(doneRows),
    inEditingNow,
    assignedStudents: creatorUserIds.length,
  };
}
