import { OUT_AT_EDITOR_WHERE } from "@/lib/posts/editor-hold";
/**
 * Creator-facing editor transparency — roster of org editors with queue depth,
 * avg edit time, and preferred-editor selection.
 *
 * MONEY-FREE: counts + durations only.
 */
import { prisma } from "@/lib/prisma";
import {
  computeEditorProductivity,
  type EditedPostRow,
  type EditorMeta,
} from "@/lib/editor/analytics";
import { EDITOR_STAFF_ROLES } from "@/lib/editor/session";

export interface CreatorEditorRow {
  userId: string;
  name: string | null;
  email: string;
  image: string | null;
  /** Posts in EDITING awaiting completion across this editor's assigned students. */
  pendingEdits: number;
  /** This creator's posts currently in EDITING (not done). */
  yourPendingEdits: number;
  avgEditMs: number | null;
  assignedToYou: boolean;
  isPreferred: boolean;
}

export interface CreatorEditorOrgRoster {
  orgId: string;
  orgName: string | null;
  preferredEditorUserId: string | null;
  editors: CreatorEditorRow[];
}

export interface CreatorEditorRoster {
  orgs: CreatorEditorOrgRoster[];
}

/** Sum pending edits per editor from assignment map + pending rows. */
export function countPendingByEditor(
  assignments: readonly { editorUserId: string; creatorUserId: string }[],
  pendingByCreator: ReadonlyMap<string, number>,
): Map<string, number> {
  const out = new Map<string, number>();
  for (const { editorUserId, creatorUserId } of assignments) {
    const n = pendingByCreator.get(creatorUserId) ?? 0;
    if (n === 0) continue;
    out.set(editorUserId, (out.get(editorUserId) ?? 0) + n);
  }
  return out;
}

export async function getCreatorEditorRoster(
  creatorUserId: string,
  opts: { since?: Date } = {},
): Promise<CreatorEditorRoster> {
  const memberships = await prisma.brandMembership.findMany({
    where: { creatorId: creatorUserId },
    select: {
      brandId: true,
      preferredEditorUserId: true,
      brand: { select: { name: true, brandName: true } },
    },
    orderBy: { joinedAt: "asc" },
  });

  if (memberships.length === 0) return { orgs: [] };

  const orgIds = memberships.map((m) => m.brandId);

  const [editorMemberships, assignments, pendingRows, doneRows] =
    await Promise.all([
      prisma.brandTeamMember.findMany({
        where: { brandId: { in: orgIds }, role: { in: [...EDITOR_STAFF_ROLES] } },
        select: {
          brandId: true,
          userId: true,
          user: { select: { name: true, email: true, image: true } },
        },
        orderBy: { invitedAt: "asc" },
      }),
      prisma.editorAssignment.findMany({
        where: { brandId: { in: orgIds } },
        select: { brandId: true, editorUserId: true, creatorUserId: true },
      }),
      prisma.scheduledPost.findMany({
        where: {
          ...OUT_AT_EDITOR_WHERE,
          editorState: { not: "DONE" },
          user: { creatorMemberships: { some: { brandId: { in: orgIds } } } },
        },
        select: { userId: true },
      }),
      prisma.scheduledPost.findMany({
        where: {
          editorState: "DONE",
          editedByUserId: { not: null },
          ...(opts.since ? { editDoneAt: { gte: opts.since } } : {}),
          user: { creatorMemberships: { some: { brandId: { in: orgIds } } } },
        },
        select: {
          editedByUserId: true,
          editorState: true,
          editStartedAt: true,
          editDoneAt: true,
        },
      }),
    ]);

  const editorsByOrg = new Map<string, EditorMeta[]>();
  for (const row of editorMemberships) {
    const list = editorsByOrg.get(row.brandId) ?? [];
    list.push({
      userId: row.userId,
      name: row.user.name,
      email: row.user.email,
      image: row.user.image,
    });
    editorsByOrg.set(row.brandId, list);
  }

  const assignmentsByOrg = new Map<
    string,
    { editorUserId: string; creatorUserId: string }[]
  >();
  for (const row of assignments) {
    const list = assignmentsByOrg.get(row.brandId) ?? [];
    list.push({
      editorUserId: row.editorUserId,
      creatorUserId: row.creatorUserId,
    });
    assignmentsByOrg.set(row.brandId, list);
  }

  const pendingByCreator = new Map<string, number>();
  for (const row of pendingRows) {
    pendingByCreator.set(row.userId, (pendingByCreator.get(row.userId) ?? 0) + 1);
  }
  const yourPending = pendingByCreator.get(creatorUserId) ?? 0;

  const productivityByEditor = new Map(
    computeEditorProductivity(doneRows as EditedPostRow[], editorMemberships.map((m) => ({
      userId: m.userId,
      name: m.user.name,
      email: m.user.email,
      image: m.user.image,
    }))).map((p) => [p.userId, p]),
  );

  const orgs: CreatorEditorOrgRoster[] = [];

  for (const membership of memberships) {
    const editors = editorsByOrg.get(membership.brandId) ?? [];
    if (editors.length === 0) continue;

    const orgAssignments = assignmentsByOrg.get(membership.brandId) ?? [];
    const pendingByEditor = countPendingByEditor(orgAssignments, pendingByCreator);
    const assignedEditorIds = new Set(
      orgAssignments
        .filter((a) => a.creatorUserId === creatorUserId)
        .map((a) => a.editorUserId),
    );

    orgs.push({
      orgId: membership.brandId,
      orgName: membership.brand.brandName ?? membership.brand.name,
      preferredEditorUserId: membership.preferredEditorUserId,
      editors: editors.map((editor) => {
        const prod = productivityByEditor.get(editor.userId);
        return {
          userId: editor.userId,
          name: editor.name,
          email: editor.email,
          image: editor.image,
          pendingEdits: pendingByEditor.get(editor.userId) ?? 0,
          yourPendingEdits: assignedEditorIds.has(editor.userId) ? yourPending : 0,
          avgEditMs: prod?.avgEditMs ?? null,
          assignedToYou: assignedEditorIds.has(editor.userId),
          isPreferred: membership.preferredEditorUserId === editor.userId,
        };
      }),
    });
  }

  return { orgs };
}

export type SetPreferredEditorResult =
  | { status: "ok" }
  | { status: "not-member" }
  | { status: "invalid-editor" };

export async function setCreatorPreferredEditor(
  creatorUserId: string,
  orgId: string,
  editorUserId: string | null,
): Promise<SetPreferredEditorResult> {
  const membership = await prisma.brandMembership.findUnique({
    where: { brandId_creatorId: { brandId: orgId, creatorId: creatorUserId } },
    select: { id: true },
  });
  if (!membership) return { status: "not-member" };

  if (editorUserId) {
    const editorSeat = await prisma.brandTeamMember.findFirst({
      where: { brandId: orgId, userId: editorUserId, role: { in: [...EDITOR_STAFF_ROLES] } },
      select: { id: true },
    });
    if (!editorSeat) return { status: "invalid-editor" };
  }

  await prisma.brandMembership.update({
    where: { brandId_creatorId: { brandId: orgId, creatorId: creatorUserId } },
    data: { preferredEditorUserId: editorUserId },
  });

  return { status: "ok" };
}
