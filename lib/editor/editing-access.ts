/**
 * Who may send clips to an editor (same gate as auto-edit).
 *
 * Callers: GET /api/creator/editors (sendClips payload), PATCH /api/posts/[id]
 * HAND_OFF (403 when locked). Reads EditorAssignment + User.plan. No new tables.
 */
import { EFFECTIVE_PLAN_SELECT, effectivePlan, type Plan } from "@/lib/plan";
import { prisma } from "@/lib/prisma";
import { sendClipsToEditorLabel } from "@/lib/editor/send-clips-copy";

/**
 * ── AN ASSIGNED EDITOR IS REQUIRED. A PLAN TIER IS NOT A SUBSTITUTE ─────
 *
 * Owner, 2026-08-21, verbatim: *"make sure if theres no editors assigned to
 * creators htey dont see a place to submit clips for videos to be edited
 * across all surfaces and also dont see the editing page"*.
 *
 * ⚠️ THIS SUPERSEDES THE EARLIER RULING this docblock used to record,
 * *"Owner: Pro/Max OR org-assigned editor"*, and the `isProTierPlan` branch
 * that implemented it. A PRO or MAX creator with NO assigned editor is now
 * REFUSED server-side, exactly like a FREE one. Do not "fix" the plan branch
 * back: its absence is the newer instruction, not an oversight.
 *
 * The `plan` parameter is KEPT so the signature and every call site are
 * untouched, and so a future plan rule has somewhere to go.
 *
 * Why the plan branch was wrong: the tier was never what made the feature
 * usable. A Pro creator with nobody to send footage to got controls that
 * pointed at no one — the exact defect `canSeeAutoEditingUi`
 * (lib/editor/send-clips-copy.ts) was added to paper over on the CLIENT. The
 * server rule now agrees with it at the root instead of being compensated for.
 */
export function canUseEditing(
  _plan: Plan | null | undefined,
  hasAssignedEditor: boolean,
): boolean {
  return hasAssignedEditor;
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
 * `canSeeAutoEditingUi(hasAssignedEditor, autoEditingEnabled)` is NOT declared
 * here on purpose: this module imports `@/lib/prisma`, so anything exported
 * from it is server-only, and the gate has to be readable by CLIENT components
 * (`components/posts/SendClipsToEditorButton.tsx`, `RawClipsArea.tsx`). It
 * sits in `send-clips-copy.ts`, which has no imports at all.
 *
 * How the two rules relate, AS OF 2026-08-21:
 *
 *   canUseEditing(plan, hasAssignedEditor)   ← SERVER AUTHORIZATION (here).
 *       An assigned editor, and nothing else. Enforced by
 *       `PATCH /api/posts/[id]` HAND_OFF and reported as
 *       `resolveSendClipsAccess().allowed`.
 *
 *   canSeeAutoEditingUi(hasAssignedEditor, autoEditingEnabled)  ← CLIENT
 *       VISIBILITY (there). The SAME assigned-editor fact, ANDed with the
 *       creator's own auto-editing switch — a preference the server does not
 *       authorize on.
 *
 * They are therefore the same rule plus one preference, not two competing
 * eligibility rules: `canSeeAutoEditingUi` still strictly implies
 * `canUseEditing`, so the UI can never offer what the server would refuse.
 * `canUseEditing` remains the single authority on WHO MAY. Adding a third
 * predicate, or letting either drift off the EditorAssignment row, re-creates
 * the enabled-then-403 shape this area has shipped three times.
 */
