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
