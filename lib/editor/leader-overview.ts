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
      where: { brandId: orgId },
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
        creativePhase: "EDITING",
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

export interface LeaderEditorDetail {
  editor: LeaderEditorOverviewRow;
  students: LeaderEditorDetailStudent[];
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

  const assignments = await prisma.editorAssignment.findMany({
    where: { brandId: orgId, editorUserId },
    select: { creatorUserId: true },
  });
  const creatorUserIds = assignments.map((a) => a.creatorUserId);

  const [overviewRows, students] = await Promise.all([
    getOrgEditorsOverview(orgId, opts),
    getEditorStudents(creatorUserIds),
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
  };
}
