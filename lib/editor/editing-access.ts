/**
 * Who may send clips to an editor (same gate as auto-edit).
 *
 * Callers: GET /api/creator/editors (sendClips payload), PATCH /api/posts/[id]
 * HAND_OFF (403 when locked). Reads EditorAssignment + User.plan. No new tables.
 * Owner: Pro/Max OR org-assigned editor; hide/disable Lite (FREE) with none.
 */
import {
  EFFECTIVE_PLAN_SELECT,
  effectivePlan,
  isProTierPlan,
  type Plan,
} from "@/lib/plan";
import { prisma } from "@/lib/prisma";
import { sendClipsToEditorLabel } from "@/lib/editor/send-clips-copy";

export function canUseEditing(
  plan: Plan | null | undefined,
  hasAssignedEditor: boolean,
): boolean {
  if (hasAssignedEditor) return true;
  if (!plan) return false;
  return isProTierPlan(plan);
}

export interface SendClipsAccess {
  allowed: boolean;
  hasAssignedEditor: boolean;
  editorName: string | null;
  label: string;
}

export async function resolveSendClipsAccess(
  creatorUserId: string,
): Promise<SendClipsAccess> {
  const [user, assignment] = await Promise.all([
    prisma.user.findUnique({
      where: { id: creatorUserId },
      select: EFFECTIVE_PLAN_SELECT,
    }),
    prisma.editorAssignment.findFirst({
      where: { creatorUserId },
      orderBy: { createdAt: "asc" },
      select: { editor: { select: { name: true } } },
    }),
  ]);

  const hasAssignedEditor = assignment !== null;
  const editorName = assignment?.editor.name?.trim() || null;
  const plan = user ? effectivePlan(user) : null;
  return {
    allowed: canUseEditing(plan, hasAssignedEditor),
    hasAssignedEditor,
    editorName,
    label: sendClipsToEditorLabel(editorName),
  };
}
