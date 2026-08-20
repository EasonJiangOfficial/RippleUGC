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

/** One editor an org has already assigned to this creator. */
export interface AssignedEditor {
  userId: string;
  name: string | null;
  /** The org that made the assignment. */
  brandId: string;
}

export interface SendClipsAccess {
  allowed: boolean;
  hasAssignedEditor: boolean;
  editorName: string | null;
  label: string;
  /**
   * EVERY editor assigned to this creator, in ANY org, newest first.
   *
   * Owner, 2026-08-19: *"creators can have eidtors in more than one org at once
   * and in that case all editors that theyre assigend should show up in all
   * surfaces where the creator sends raw clips to editors to edit, the creator
   * should be able to choose which editor its sending it to"*.
   *
   * This is the WIDENING, and the server HAND_OFF widened with it: it accepts a
   * hand-off to any editor in this list and refuses one that is not in it (the
   * check is `isEditorAssignedToCreator`, an EditorAssignment ROW lookup, never
   * a seat or team-role flag). Client and server therefore still agree, which
   * is the whole point of the org scoping this replaces.
   */
  editors: AssignedEditor[];
  /** Which of `editors` is pre-selected. Null when there are none. */
  defaultEditorUserId: string | null;
}

/**
 * Is this editor genuinely assigned to this creator? The SERVER fence for a
 * chosen hand-off target.
 *
 * ⚠️ It reads the EditorAssignment ROW, not a seat flag or a BrandTeamMember
 * role (the PR #777 lesson, written up in
 * app/api/editor/creators/[id]/drive-watch/route.ts): holding an editor seat
 * somewhere is not the same fact as being assigned to THIS creator.
 */
export async function isEditorAssignedToCreator(
  creatorUserId: string,
  editorUserId: string,
): Promise<boolean> {
  const row = await prisma.editorAssignment.findUnique({
    where: { editorUserId_creatorUserId: { editorUserId, creatorUserId } },
    select: { id: true },
  });
  return row !== null;
}

export async function resolveSendClipsAccess(
  creatorUserId: string,
  /**
   * The org this access is being resolved FOR — a post's `campaign.brandId`.
   *
   * It no longer NARROWS who counts. It only picks the DEFAULT: the editor this
   * post's own org assigned is the one who expects this footage, so they are
   * pre-selected. Every other assigned editor is still offered, and the creator
   * can choose one (owner, 2026-08-19).
   *
   * ⚠️ This is a deliberate widening of what used to be a security scope, and
   * it is only safe because `PATCH /api/posts/[id]` HAND_OFF widened in the
   * SAME direction on the SAME fact (an EditorAssignment row) — see
   * `isEditorAssignedToCreator`. Narrowing one without the other is what
   * produced the enabled-button-then-403 defect PR #1364 fixed.
   */
  brandId?: string | null,
): Promise<SendClipsAccess> {
  const [user, assignments] = await Promise.all([
    prisma.user.findUnique({
      where: { id: creatorUserId },
      select: EFFECTIVE_PLAN_SELECT,
    }),
    prisma.editorAssignment.findMany({
      where: { creatorUserId },
      // Newest first. When no org is named (or none of the assignments is in
      // it) the MOST RECENT assignment is the live working relationship; the
      // oldest is the one most likely to be stale.
      orderBy: { createdAt: "desc" },
      select: {
        editorUserId: true,
        brandId: true,
        editor: { select: { name: true } },
      },
    }),
  ]);

  const editors: AssignedEditor[] = assignments.map((a) => ({
    userId: a.editorUserId,
    name: a.editor.name?.trim() || null,
    brandId: a.brandId,
  }));

  const preferred =
    (brandId ? editors.find((e) => e.brandId === brandId) : undefined) ??
    editors[0] ??
    null;

  const hasAssignedEditor = editors.length > 0;
  const editorName = preferred?.name ?? null;
  const plan = user ? effectivePlan(user) : null;
  return {
    allowed: canUseEditing(plan, hasAssignedEditor),
    hasAssignedEditor,
    editorName,
    label: sendClipsToEditorLabel(editorName),
    editors,
    defaultEditorUserId: preferred?.userId ?? null,
  };
}

/**
 * ── The AUTO-EDITING UI gate lives in `lib/editor/send-clips-copy.ts` ──────
 *
 * `canSeeAutoEditingUi(hasAssignedEditor)` is NOT declared here on purpose:
 * this module imports `@/lib/prisma`, so anything exported from it is
 * server-only, and the gate has to be readable by a CLIENT component
 * (`components/posts/SendClipsToEditorButton.tsx`). It sits in
 * `send-clips-copy.ts`, which has no imports at all, next to the refusal
 * copy it is always used with.
 *
 * How the two rules relate — they are NOT the same and must not be merged:
 *
 *   canUseEditing(plan, hasAssignedEditor)   ← SERVER AUTHORIZATION (here).
 *       assigned editor OR a Pro-tier plan. Enforced by
 *       `PATCH /api/posts/[id]` HAND_OFF and reported as
 *       `resolveSendClipsAccess().allowed`. UNCHANGED — other callers depend
 *       on it and narrowing it would 403 creators who can hand off today.
 *
 *   canSeeAutoEditingUi(hasAssignedEditor)   ← CLIENT VISIBILITY (there).
 *       assigned editor ONLY (owner, 2026-08-18: *"dont gate it to plans
 *       gate it to people with assigned editors"*). It STRICTLY IMPLIES
 *       `canUseEditing` — an assigned editor is that function's first
 *       branch — so the UI can never offer what the server would refuse. It
 *       only ever offers LESS.
 *
 * Why narrower: a Pro creator with NO assigned editor passed `canUseEditing`
 * and got an ENABLED "Upload clips to your editor" button with no editor to
 * send to. The plan tier was never what made the feature usable.
 */
