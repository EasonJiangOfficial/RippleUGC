/**
 * Who may send clips to an editor (same gate as auto-edit).
 *
 * Callers: GET /api/creator/editors (sendClips payload), PATCH /api/posts/[id]
 * HAND_OFF (403 when locked). Reads EditorAssignment + User.plan. No new tables.
 */
import { EFFECTIVE_PLAN_SELECT, effectivePlan, type Plan } from "@/lib/plan";
import { prisma } from "@/lib/prisma";
import { sendClipsToEditorLabel } from "@/lib/editor/send-clips-copy";
import { isPoolEligiblePlan } from "@/lib/editor/pool-eligibility";
import { isLiteEditingLocked } from "@/lib/editor/lite-editing-lock";

/**
 * ── AN ASSIGNED EDITOR **OR** A POOL-ELIGIBLE PLAN ────────────────────────
 *
 * THE SINGLE ELIGIBILITY PREDICATE. Every editing surface, client and server,
 * resolves to this one function — the client reads its answer off the wire as
 * `SendClipsAccess.allowed` rather than recomputing it, which is the only way
 * the two can never disagree.
 *
 * ═══ TWO RULINGS. THE NEWER ONE WINS, AND BOTH ARE RECORDED ═══════════════
 *
 * 1. Owner, 2026-08-21, verbatim: *"make sure if theres no editors assigned to
 *    creators htey dont see a place to submit clips for videos to be edited
 *    across all surfaces and also dont see the editing page"*. That ruling
 *    deleted an earlier `isProTierPlan` branch and made this function return
 *    `hasAssignedEditor` and nothing else. Its docblock said, in as many
 *    words, *"Do not 'fix' the plan branch back"*.
 *
 * 2. ⚠️ Owner, 2026-08-27, verbatim: *"on v2 though it doesnt matter if you
 *    have an assigned editor vs not, you as the creator should be able to
 *    submit videos to either your assigned editor or to Ripple editors"*.
 *    THIS SUPERSEDES (1). The plan arm is back — deliberately, by instruction,
 *    not as a regression.
 *
 * ═══ WHY (2) IS NOT SIMPLY (1) REVERTED ══════════════════════════════════
 * The 2026-08-21 reasoning was sound about the world as it stood: *"a Pro
 * creator with nobody to send footage to got controls that pointed at no one"*.
 * A bare plan tier was not a DESTINATION, so admitting it lit controls that
 * led nowhere. What changed is that there is now a second destination — the
 * Ripple editor pool (`EditRequest`, lib/editor/requests.ts), which a
 * pool-eligible creator can reach with no assignment at all and which charges
 * 4 credits at submit. So the plan arm no longer means "a tier is enough"; it
 * means "this creator HAS a destination, namely the pool".
 *
 * The plan list is `EDIT_REQUEST_ELIGIBLE_PLANS`, owned by
 * lib/editor/requests.ts and read here through `isPoolEligiblePlan` — the same
 * list `createEditRequest` refuses on, so this predicate can never admit
 * somebody the pool would then turn away.
 *
 * FAILS CLOSED: `isPoolEligiblePlan(null | undefined | "FREE" | "LITE")` is
 * false, so an unresolved or absent plan gets nothing.
 *
 * ═══ 3. ⚠️ THE PLAN FLOOR (owner, 2026-09-04) — editing-intake-01 ══════════
 * Owner, verbatim: *"Editing is only included in the Pro and Max plans."* That
 * is a FLOOR under both arms, not a third arm, and it is the ruling that
 * closes editing-intake-01: `/editing` bounced a LITE creator to /billing
 * (`isLiteEditingLocked`, the PAGE's predicate) while this function's
 * assignment arm let the same creator hand clips to their named editor through
 * `PATCH /api/posts/[id]` HAND_OFF — one rule, two answers, a job created and
 * an editor notified for a plan that does not include editing.
 *
 * So the page's own lock is now literally the first term here. "The page's
 * lock and the API's gate must be one predicate" is not a comment any more; it
 * is `isLiteEditingLocked`, imported.
 *
 * ⚠️ WHAT THIS CHANGED, EXACTLY: LITE and FREE **with** an assignment. They
 * used to pass on the assignment arm alone. Nothing else moved — PRO / MAX /
 * ADMIN are unlocked, LITE / FREE without an assignment were already refused,
 * and an UNRESOLVED plan (`null` / `undefined`) is deliberately still governed
 * by the arms below, because `isLiteEditingLocked(null)` is false by design
 * (the nav must not flash a lock before the plan loads) and the pool arm
 * already fails closed on it.
 */
export function canUseEditing(
  plan: Plan | null | undefined,
  hasAssignedEditor: boolean,
): boolean {
  // (3) THE FLOOR. A plan the /editing page locks out cannot hand clips to an
  // editor on ANY rail — named or pool.
  if (isLiteEditingLocked(plan)) return false;
  return hasAssignedEditor || isPoolEligiblePlan(plan);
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
  /**
   * May this creator send clips to RIPPLE'S EDITOR POOL (owner, 2026-08-27)?
   *
   * `isPoolEligiblePlan(effectivePlan)` — the plan arm of `canUseEditing`,
   * reported separately so the client can NAME the destination in the picker
   * ("Ripple editors") without re-deriving a plan rule from a plan string.
   * `allowed` is `hasAssignedEditor || poolEligible`.
   */
  poolEligible: boolean;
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
    poolEligible: isPoolEligiblePlan(plan),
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
 * How the two rules relate, AS OF 2026-08-27:
 *
 *   canUseEditing(plan, hasAssignedEditor)   ← SERVER AUTHORIZATION (here).
 *       An assigned editor OR a pool-eligible plan. Enforced by
 *       `PATCH /api/posts/[id]` HAND_OFF and reported as
 *       `resolveSendClipsAccess().allowed`.
 *
 *   canSeeAutoEditingUi(canUseEditing, autoEditingEnabled)  ← CLIENT
 *       VISIBILITY (there). It no longer takes the assigned-editor FACT; it
 *       takes THIS FUNCTION'S ANSWER, off the wire, ANDed with the creator's
 *       own auto-editing switch — a preference the server does not authorize
 *       on.
 *
 * That parameter change (2026-08-27) is the point: the client used to hold a
 * COPY of the rule (`hasAssignedEditor`) that happened to match the server's.
 * With two arms it would have had to copy both, and a copy is what drifts.
 * There is now exactly ONE eligibility predicate, evaluated once, on the
 * server, and the UI reads its result. `canSeeAutoEditingUi` therefore still
 * strictly implies `canUseEditing` — by construction now, not by agreement —
 * so the UI can never offer what the server would refuse. Adding a third
 * predicate re-creates the enabled-then-403 shape this area has shipped three
 * times.
 */
