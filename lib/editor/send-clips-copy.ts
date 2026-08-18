/**
 * Creator-facing copy for sending clips to an assigned editor.
 *
 * Callers: SendClipsToEditorButton, CreatorEditorRoster, GET /api/creator/editors.
 * No schema change. Owner: planner + New video + slideout must name the editor
 * ("Send clips to {Name}" or "Upload clips to your editor").
 */
export const SEND_CLIPS_FALLBACK_LABEL = "Upload clips to your editor";

/** Same tooltip as the auto-edit / Lite lock. */
export const SEND_CLIPS_UPGRADE_TOOLTIP = "Upgrade to Pro or Max";

export function sendClipsToEditorLabel(
  editorName: string | null | undefined,
): string {
  const name = editorName?.trim();
  if (name) return `Send clips to ${name}`;
  return SEND_CLIPS_FALLBACK_LABEL;
}

/**
 * Why the hand-off control is not usable right now, in the creator's words.
 *
 * `null` means "no refusal — the control is live". Every other value is a
 * sentence the creator can ACT on, and it is rendered as visible text next to
 * the disabled control, not only as a `title` tooltip: a control that vanishes
 * (or that greys out with no reason) is the defect this area shipped twice.
 *
 * Order matters — the FIRST unmet condition is the one worth saying:
 *   1. no editor assigned  → nothing else can help until that changes
 *   2. no clips attached   → the editor exists, the footage does not yet
 */
export const SEND_CLIPS_NO_EDITOR_REASON =
  "No editor assigned yet — ask your community admin to assign you one.";

export const SEND_CLIPS_NO_VIDEO_REASON =
  "Attach your clips to this post first, then send them to your editor.";

export function sendClipsRefusalReason(opts: {
  readonly hasAssignedEditor: boolean;
  readonly hasVideo: boolean;
}): string | null {
  if (!opts.hasAssignedEditor) return SEND_CLIPS_NO_EDITOR_REASON;
  if (!opts.hasVideo) return SEND_CLIPS_NO_VIDEO_REASON;
  return null;
}

/**
 * ── The AUTO-EDITING UI gate — NARROWER than `canUseEditing` ───────────────
 *
 * Owner, 2026-08-18, verbatim: *"for now dont gate it to plans gate it to
 * people with assigned editors"*.
 *
 * `lib/editor/editing-access.ts` owns the SERVER rule
 * `canUseEditing(plan, hasAssignedEditor)` — assigned editor OR a Pro-tier
 * plan — and that rule is UNCHANGED. This is the CLIENT VISIBILITY rule and
 * it is strictly narrower: assigned editor only. Because an assigned editor
 * is `canUseEditing`'s first branch, this predicate strictly implies it, so
 * the UI can never offer something the server would then refuse.
 *
 * It lives HERE rather than beside `canUseEditing` because that module
 * imports `@/lib/prisma` and is therefore server-only; this file has no
 * imports at all and is safe in a client bundle.
 *
 * ⚠️ It decides ENABLED-vs-EXPLAINED, never RENDERED-vs-BLANK. See
 * `sendClipsRefusalReason` — a refused creator still sees the control and is
 * told why. Rendering nothing is the defect this area has shipped twice.
 */
export function canSeeAutoEditingUi(hasAssignedEditor: boolean): boolean {
  return hasAssignedEditor;
}
