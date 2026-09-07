import { OUT_AT_EDITOR_WHERE } from "@/lib/posts/editor-hold";
/**
 * Leader-facing editor overview — org-wide roster + per-editor drill-down.
 * MONEY-FREE: throughput counts and edit durations only.
 */
import { prisma } from "@/lib/prisma";
import {
  getEditorProductivity,
  type EditorProductivity,
} from "@/lib/editor/analytics";
import {
  getEditorStudents,
  type EditorVideoRow,
} from "@/lib/editor/videos";
import { EDITOR_STAFF_ROLES } from "@/lib/editor/session";
import {
  VIEWER_POST_SELECT,
  projectViewerPost,
  type ProjectableScheduledPost,
} from "@/lib/planner/viewer-projection";
import type { ViewerPlannerPost } from "@/lib/planner/viewer-post";

export interface LeaderEditorOverviewRow extends EditorProductivity {
  assignedStudents: number;
  inEditingNow: number;
}

export async function getOrgEditorsOverview(
  orgId: string,
  opts: { since?: Date } = {},
): Promise<LeaderEditorOverviewRow[]> {
  const [productivity, assignments] = await Promise.all([
    getEditorProductivity(orgId, opts),
    prisma.editorAssignment.findMany({
      // Double-scope (mirrors getEditorProductivity, awaited right above): the
      // assignment is this org's AND the creator is STILL a member of it. A
      // stale assignment for a departed creator would otherwise be counted —
      // inflating assignedStudents and reporting the drafts they are now
      // editing FOR ANOTHER ORG as this org's inEditingNow.
      where: {
        brandId: orgId,
        creator: { creatorMemberships: { some: { brandId: orgId } } },
      },
      select: { editorUserId: true, creatorUserId: true },
    }),
  ]);

  const studentsByEditor = new Map<string, string[]>();
  for (const row of assignments) {
    const list = studentsByEditor.get(row.editorUserId) ?? [];
    list.push(row.creatorUserId);
    studentsByEditor.set(row.editorUserId, list);
  }

  const allCreatorIds = [...new Set(assignments.map((a) => a.creatorUserId))];
  const inEditingByCreator = new Map<string, number>();
  if (allCreatorIds.length > 0) {
    const groups = await prisma.scheduledPost.groupBy({
      by: ["userId"],
      where: {
        userId: { in: allCreatorIds },
        ...OUT_AT_EDITOR_WHERE,
      },
      _count: { _all: true },
    });
    for (const g of groups) {
      inEditingByCreator.set(g.userId, g._count._all);
    }
  }

  return productivity.map((editor) => {
    const studentIds = studentsByEditor.get(editor.userId) ?? [];
    const inEditingNow = studentIds.reduce(
      (n, id) => n + (inEditingByCreator.get(id) ?? 0),
      0,
    );
    return {
      ...editor,
      assignedStudents: studentIds.length,
      inEditingNow,
    };
  });
}

export interface LeaderEditorDetailStudent {
  id: string;
  name: string | null;
  email: string;
  image: string | null;
  inEditing: number;
  videos: EditorVideoRow[];
}

/**
 * One post an editor has COMPLETED (req G drill-down). MONEY-FREE — net editing
 * time + closed-break count only, never any pay field. `post` is the money-free
 * `ViewerPlannerPost` (built with includeVideoUrl=false so admins get no raw
 * download) used to open the shared read-only detail on click.
 */
export interface LeaderCompletedPost {
  id: string;
  description: string | null;
  editNetMs: number | null;
  editBreakCount: number | null;
  editDoneAt: string | null;
  editRevisionCount: number | null;
  campaign: { id: string; name: string } | null;
  studentName: string | null;
  video: { id: string; thumbnailUrl: string | null } | null;
  post: ViewerPlannerPost;
}

export interface LeaderEditorDetail {
  editor: LeaderEditorOverviewRow;
  students: LeaderEditorDetailStudent[];
  /** Every post this editor has finished (newest-first). Req G drill-down. */
  completedPosts: LeaderCompletedPost[];
}

/**
 * Resolve an editor's COMPLETED (DONE) posts within an org, newest-first, each
 * with its per-post NET editing time + break count and a money-free
 * ViewerPlannerPost for click-to-open.
 *
 * Doubly org-scoped, mirroring getEditorProductivity: credited to THIS editor
 * (editedByUserId) AND the post's CREATOR is a current member of THIS org. An
 * editor's work in another org can never leak in.
 */
export async function getOrgEditorCompletedPosts(
  orgId: string,
  editorUserId: string,
  opts: { since?: Date } = {},
): Promise<LeaderCompletedPost[]> {
  const rows = await prisma.scheduledPost.findMany({
    where: {
      editedByUserId: editorUserId,
      editorState: "DONE",
      user: { creatorMemberships: { some: { brandId: orgId } } },
      ...(opts.since ? { editDoneAt: { gte: opts.since } } : {}),
    },
    select: {
      ...VIEWER_POST_SELECT,
      editDoneAt: true,
      editRevisionCount: true,
      user: { select: { name: true } },
    },
    orderBy: { editDoneAt: "desc" },
  });

  return rows.map((r) => {
    // includeVideoUrl=false — admins never receive the raw asset URL.
    const post = projectViewerPost(r as unknown as ProjectableScheduledPost, false);
    return {
      id: r.id,
      description: r.description,
      editNetMs: r.editNetMs,
      editBreakCount: r.editBreakCount,
      editDoneAt: r.editDoneAt ? r.editDoneAt.toISOString() : null,
      editRevisionCount: r.editRevisionCount,
      campaign: r.campaign ? { id: r.campaign.id, name: r.campaign.name } : null,
      studentName: r.user?.name ?? null,
      video: post.video
        ? { id: post.video.id, thumbnailUrl: post.video.thumbnailUrl }
        : null,
      post,
    };
  });
}

export async function getOrgEditorDetail(
  orgId: string,
  editorUserId: string,
  opts: { since?: Date } = {},
): Promise<LeaderEditorDetail | null> {
  const member = await prisma.brandTeamMember.findFirst({
    where: { brandId: orgId, userId: editorUserId, role: { in: [...EDITOR_STAFF_ROLES] } },
    select: { userId: true },
  });
  if (!member) return null;

  // TRIPLE scope (mirrors lib/editor/auth.ts + lib/va/leader-overview.ts):
  // assigned to THIS editor in THIS org AND the student is STILL a member of it.
  // `getEditorStudents` filters on the creator ids ALONE, so without the
  // membership intersection a stale assignment for a creator who left hands this
  // org's manager that creator's CURRENT other-org drafts — description, private
  // script, the other org's campaign name, and the raw video URL.
  const assignments = await prisma.editorAssignment.findMany({
    where: {
      brandId: orgId,
      editorUserId,
      creator: { creatorMemberships: { some: { brandId: orgId } } },
    },
    select: { creatorUserId: true },
  });
  const creatorUserIds = assignments.map((a) => a.creatorUserId);

  const [overviewRows, students, completedPosts] = await Promise.all([
    getOrgEditorsOverview(orgId, opts),
    getEditorStudents(creatorUserIds),
    getOrgEditorCompletedPosts(orgId, editorUserId, opts),
  ]);

  let editor = overviewRows.find((row) => row.userId === editorUserId);
  if (!editor) {
    const user = await prisma.user.findUnique({
      where: { id: editorUserId },
      select: { name: true, email: true, image: true },
    });
    if (!user) return null;
    editor = {
      userId: editorUserId,
      name: user.name,
      email: user.email,
      image: user.image,
      videosEdited: 0,
      avgEditMs: null,
      assignedStudents: creatorUserIds.length,
      inEditingNow: 0,
    };
  }

  return {
    editor,
    students: students.map((s) => ({
      id: s.id,
      name: s.name,
      email: s.email,
      image: s.image,
      inEditing: s.videos.length,
      videos: s.videos,
    })),
    completedPosts,
  };
}
