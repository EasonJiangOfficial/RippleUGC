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
 * sentence the creator can ACT on, rendered as visible text next to the
 * disabled control, not only as a `title` tooltip.
 *
 * ⚠️ THE no-editor BRANCH IS NOW UNREACHABLE FROM THE UI (2026-08-21). Every
 * caller returns `null` before reaching here when there is no assigned editor
 * — the whole surface is hidden, not explained. See `canSeeAutoEditingUi`
 * below for the owner instruction that changed this. The constant stays
 * because the SERVER still quotes it as the HAND_OFF refusal
 * (`PATCH /api/posts/[id]`), which a stale tab or a direct API call can still
 * hit, and the branch stays because it must fire if a caller ever renders
 * without the visibility check.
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
 * ── WHO SEES ANY CLIP-SUBMISSION SURFACE AT ALL ───────────────────────────
 *
 * Owner, 2026-08-21, verbatim: *"make sure if theres no editors assigned to
 * creators htey dont see a place to submit clips for videos to be edited
 * across all surfaces and also dont see the editing page"*.
 *
 * ⚠️ THIS SUPERSEDES THE RULE THIS DOCBLOCK USED TO CARRY. It said, in as
 * many words, *"It decides ENABLED-vs-EXPLAINED, never RENDERED-vs-BLANK …
 * a refused creator still sees the control and is told why. Rendering nothing
 * is the defect this area has shipped twice."* That was the older ruling
 * (2026-08-18). It no longer holds for the no-editor case: "dont see" means
 * the DOM carries nothing, and a greyed control with a sentence beside it is
 * still seeing it. Every caller now returns `null` on a false answer here,
 * and `RawClipsArea` collapses its whole card so no hollow shell is left.
 *
 * The "explain, don't blank" rule SURVIVES for every other refusal — most of
 * all `SEND_CLIPS_NO_VIDEO_REASON`, where the creator HAS an editor and can
 * fix the problem from where they are standing. Do not generalise this change
 * into "hide everything that is refused".
 *
 * ── The two inputs, and why they are still an AND ─────────────────────────
 *
 * 1. `hasAssignedEditor` — the EditorAssignment row. Same fact the SERVER
 *    authorizes on (`canUseEditing`, lib/editor/editing-access.ts, which as
 *    of 2026-08-21 is exactly this fact and no longer admits a plan tier).
 * 2. `autoEditingEnabled` — the creator's own switch. Owner, 2026-08-18:
 *    *"have auto editing as a toggle thats on by defualt, if they turn it off
 *    uploading clips disapears"*.
 *
 * Both must be true. Either one false hides the surface; only the SECOND is
 * a preference, and neither is explained away with a disabled control.
 *
 * It lives HERE rather than beside `canUseEditing` because that module
 * imports `@/lib/prisma` and is therefore server-only; this file has no
 * imports at all and is safe in a client bundle. It is NOT a second
 * eligibility rule — it is `canUseEditing`'s exact fact ANDed with one
 * preference, so it still strictly implies it and the UI can never offer
 * what the server would refuse.
 *
 * `autoEditingEnabled` DEFAULTS to true so an unmigrated caller (or a payload
 * that predates the column) keeps today's behaviour instead of silently
 * hiding the feature — the column itself defaults true for the same reason.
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
