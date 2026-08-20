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
 *
 * ── … with ONE deliberate exception: the creator's own auto-editing switch ─
 *
 * Owner, 2026-08-18: *"have auto editing as a toggle thats on by defualt, if
 * they turn it off uploading clips disapears"*. So `autoEditingEnabled` is the
 * one input that DOES make the affordance vanish rather than explain itself —
 * because the creator turned it off themselves, on their own settings page,
 * and an explanation of a state you just chose is noise, not help.
 *
 * The two inputs COMPOSE as an AND and neither replaces the other:
 *   - no assigned editor + toggle ON  → no clips (the disabled control with
 *     `SEND_CLIPS_NO_EDITOR_REASON`, unchanged — someone else must act),
 *   - assigned editor + toggle OFF    → no clips, nothing rendered,
 *   - no assigned editor + toggle OFF → no clips, nothing rendered.
 * Only an assigned editor AND the toggle on offers the hand-off.
 *
 * The parameter DEFAULTS to true so an unmigrated caller (or a payload that
 * predates the column) keeps today's behaviour instead of silently hiding the
 * feature — the column itself defaults true for the same reason.
 *
 * Still a VISIBILITY rule only. Server authorization is `canUseEditing` in
 * lib/editor/editing-access.ts and is UNCHANGED: this predicate remains
 * strictly narrower, so the UI can never offer what the server would refuse.
 */
export function canSeeAutoEditingUi(
  hasAssignedEditor: boolean,
  autoEditingEnabled: boolean = true,
): boolean {
  return hasAssignedEditor && autoEditingEnabled;
}

/**
 * ── Two areas, not one control ────────────────────────────────────────────
 *
 * Owner, 2026-08-18: *"there should be an area for clips uplaod vs final video
 * upload it should be differentiated"*. The screenshot showed one "Video /
 * Click or drag to upload" box with "Send clips to {Name}" dangling under it,
 * so raw footage headed for an editor and a finished cut headed for TikTok
 * were the same control with the same label.
 *
 * The post still has ONE footage slot (`ScheduledPost.videoId`) and that is
 * not a bug to paper over — the editor's cut comes back on a SEPARATE field
 * (`ScheduledPost.editedVideoId`), so the slot genuinely holds "the creator's
 * file" either way. What differs is INTENT, so the UI names the intent: two
 * headed areas, each saying what happens to the file you put in it.
 *
 * The strings live here so the composer step, the planner slide-out and the
 * post page cannot drift into three different names for the same two things.
 */
export const FINAL_VIDEO_AREA_TITLE = "Final video";

export const FINAL_VIDEO_AREA_HINT =
  "Already cut and ready to publish. Ripple posts this exact file for you.";

export const RAW_CLIPS_AREA_TITLE = "Raw clips for your editor";

/** What happens to raw footage, naming the editor when there is one. */
export function rawClipsAreaHint(editorName: string | null | undefined): string {
  const name = editorName?.trim();
  if (name) {
    return `Not cut yet. Hand the footage to ${name} and the finished video comes back onto this post.`;
  }
  return "Not cut yet. Hand the footage to your editor and the finished video comes back onto this post.";
}
