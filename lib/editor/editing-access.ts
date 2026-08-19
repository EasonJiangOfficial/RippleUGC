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
  /**
   * The org this access is being resolved FOR — a post's `campaign.brandId`.
   *
   * SECURITY: when set, ONLY an assignment in THAT org counts. Without it the
   * oldest assignment in ANY org won, so a creator on FREE who had an editor
   * assigned by Community B could hand off a Brand A post: the gate opened and
   * Community B's editor was notified about Brand A footage. `requireEditor`
   * (lib/editor/auth.ts) is scoped on brandId; this gate now matches it.
   *
   * ponytail: a post with no campaign has no org, so it stays unscoped (any
   * assignment counts) — that is the creator's own footage going to their own
   * assigned editor, not a cross-org leak. Give ScheduledPost a real org
   * column if that ever stops being true.
   */
  brandId?: string | null,
): Promise<SendClipsAccess> {
  const [user, assignment] = await Promise.all([
    prisma.user.findUnique({
      where: { id: creatorUserId },
      select: EFFECTIVE_PLAN_SELECT,
    }),
    prisma.editorAssignment.findFirst({
      where: { creatorUserId, ...(brandId ? { brandId } : {}) },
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
