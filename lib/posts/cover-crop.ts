/**
 * COVER CROP — how the creator frames the still a platform shows before play.
 *
 * ── The complaint this exists to answer ───────────────────────────────────
 * A creator, in Discord: *"Uhhh it pre cuts it when it inserts it into preview
 * for Instagram, meaning I can't adjust it after it uploads"* / *"for preview
 * for insta I usually like to zoom up a little"*.
 *
 * ⚠️ WE HAVE NEVER CROPPED ANYTHING. `grep` for `sharp(` / `.resize(` /
 * `.extract(` across the posting path finds nothing, and it did not then
 * either. The real cause is subtler: SUPPLYING A COVER AT ALL REMOVES
 * INSTAGRAM'S OWN COVER EDITOR. An API-published reel arrives with its cover
 * already decided, so the in-app step where a manual poster pinch-zooms never
 * appears, and Instagram fits our still into the frame it wants. That editor
 * exists only in manual posting and cannot be handed back, so the only fix is
 * to give the creator the same control inside Ripple. Owner, 2026-09-01:
 * *"Yeah for The image covers allow zoom in"*.
 *
 * ── Why a crop cannot be an offset ────────────────────────────────────────
 * `Video.coverFrameMs` is an INTEGER OFFSET. "Which frame" and "which part of
 * that frame" are different kinds of value and the offset can only hold the
 * first. So a crop is stored beside it, in `Video.coverCrop`.
 *
 * ── The model, and why it is normalised to SLACK ──────────────────────────
 *   z  zoom, >= 1. 1 means "the whole frame, fitted to the platform's shape".
 *   x  where the visible window sits in the horizontal room it has to move,
 *   y  the same vertically. 0 = hard left/top, 0.5 = centred, 1 = right/bottom.
 *
 * Normalising to the SLACK rather than to an absolute centre is what makes
 * `{ z: 1, x: 0.5, y: 0.5 }` mean EXACTLY "no crop" for every source shape:
 * at z = 1 one axis has zero slack, so x (or y) cannot move anything and the
 * result is the same centred fit a platform performs on its own. That is the
 * pre-feature behaviour, expressed rather than special-cased — and it is why
 * every row that predates this file keeps rendering identically.
 *
 * ── ONE function decides the framing, and both sides call it ──────────────
 * `coverCropRect` computes the crop in SOURCE PIXELS and is what the renderer
 * hands ffmpeg/sharp. `coverStageStyle` computes the same window as CSS for
 * the picker's preview. They are two projections of the same three numbers,
 * and `__tests__/cover-crop.test.ts` pins that they agree — which is the whole
 * guarantee: THE COVER WE SEND IS THE CROP THE CREATOR SAW. Do not compute a
 * crop anywhere else.
 */

export interface CoverCrop {
  /** Zoom. 1 = the whole frame, fitted. Above 1 crops in. */
  readonly z: number;
  /** Horizontal position within the slack: 0 left, 0.5 centred, 1 right. */
  readonly x: number;
  /** Vertical position within the slack: 0 top, 0.5 centred, 1 bottom. */
  readonly y: number;
}

/**
 * "No crop". Stored as NULL rather than as this value — a null column is what
 * every pre-existing row carries, and the two must behave identically, so the
 * renderer skips work for both.
 */
export const NO_CROP: CoverCrop = { z: 1, x: 0.5, y: 0.5 };

/**
 * How far in a creator may zoom. Four is already a 16x area crop of the
 * source; past that a 1080p frame stops having pixels to show and the honest
 * answer is "that is as far as this footage goes".
 */
export const MAX_COVER_ZOOM = 4;

/**
 * The shape a cover is framed to: 9:16.
 *
 * ⚠️ This is the platform's real aspect ratio and the picker draws the crop
 * window at exactly it, because a creator zooming into an unmarked box is
 * still guessing. Instagram shows a reel and its cover full-bleed at 9:16;
 * TikTok the same. A cover sent at any other shape is fitted by the platform
 * into this one, which is the very "it pre cuts it" the complaint names.
 */
export const COVER_ASPECT = 9 / 16;

/** Longest edge of a rendered cover. 1080 is what Instagram displays a reel at. */
export const COVER_RENDER_WIDTH = 1080;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Read a crop off an untrusted value (a request body, or a JSON column written
 * by an older build). Anything that is not three finite numbers is `null`,
 * which means "no crop" and is always safe. Out-of-range numbers are CLAMPED
 * rather than rejected: a slider that overshoots by a rounding error should
 * frame the cover, not fail the save.
 */
export function parseCoverCrop(raw: unknown): CoverCrop | null {
  if (!raw || typeof raw !== "object") return null;
  const { z, x, y } = raw as Record<string, unknown>;
  if (
    typeof z !== "number" ||
    typeof x !== "number" ||
    typeof y !== "number" ||
    !Number.isFinite(z) ||
    !Number.isFinite(x) ||
    !Number.isFinite(y)
  ) {
    return null;
  }
  return {
    z: clamp(z, 1, MAX_COVER_ZOOM),
    x: clamp(x, 0, 1),
    y: clamp(y, 0, 1),
  };
}

/**
 * Does this crop ask for anything? A z of 1 leaves at most one axis able to
 * move, and moving along it changes nothing a platform would not have done —
 * so it is stored as "no crop" and costs no render.
 */
export function isNoCrop(crop: CoverCrop | null | undefined): boolean {
  return !crop || crop.z <= 1;
}

/** Round DOWN to an even number. ffmpeg's scalers and croppers want even sides. */
function evenDown(value: number): number {
  const n = Math.max(0, Math.floor(value));
  return n % 2 === 0 ? n : n - 1;
}

/** A crop SIZE, which may never round down to nothing. */
function evenSize(value: number): number {
  return Math.max(2, evenDown(value));
}

export interface CoverCropRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/**
 * The crop window in SOURCE PIXELS, for ffmpeg's `crop` filter and sharp's
 * `extract`. Always fully inside the source, so neither tool can be asked for
 * pixels that do not exist.
 */
export function coverCropRect(
  sourceWidth: number,
  sourceHeight: number,
  crop: CoverCrop,
  outAspect: number = COVER_ASPECT,
): CoverCropRect {
  const sourceAspect = sourceWidth / sourceHeight;
  // The largest `outAspect` window that fits — i.e. the centred fit a platform
  // does for itself. This is the z = 1 window, by definition.
  const baseWidth =
    sourceAspect > outAspect ? sourceHeight * outAspect : sourceWidth;
  const baseHeight =
    sourceAspect > outAspect ? sourceHeight : sourceWidth / outAspect;

  const width = evenSize(Math.min(sourceWidth, baseWidth / crop.z));
  const height = evenSize(Math.min(sourceHeight, baseHeight / crop.z));
  // An OFFSET may legitimately be zero, so it floors to even without a floor
  // of 2 — using the size rounder here pushed a full-frame crop two pixels
  // off the right edge of its own source.
  return {
    left: evenDown(clamp(crop.x * (sourceWidth - width), 0, sourceWidth - width)),
    top: evenDown(clamp(crop.y * (sourceHeight - height), 0, sourceHeight - height)),
    width,
    height,
  };
}

export interface CoverStageStyle {
  /** Size of the image inside the crop window, as a % of the window. */
  readonly widthPct: number;
  readonly heightPct: number;
  /** Where its top-left sits, as a % of the window. Negative = overflowing. */
  readonly leftPct: number;
  readonly topPct: number;
}

/**
 * The same window, as CSS for the picker.
 *
 * The picker draws a box at `outAspect` (the platform's real shape) and puts
 * the frame inside it at this size and offset, overflow hidden. Percentages of
 * the BOX, so the preview needs no measured pixel width and stays correct
 * through a resize.
 */
export function coverStageStyle(
  sourceAspect: number,
  crop: CoverCrop,
  outAspect: number = COVER_ASPECT,
): CoverStageStyle {
  // Cover-fit the source into the box, then zoom. Mirrors `coverCropRect`:
  // there, the window shrinks inside the source; here, the source grows around
  // a fixed window. Same ratio either way.
  const fitWidth = sourceAspect > outAspect ? sourceAspect / outAspect : 1;
  const fitHeight = sourceAspect > outAspect ? 1 : outAspect / sourceAspect;
  const widthPct = fitWidth * crop.z * 100;
  const heightPct = fitHeight * crop.z * 100;
  return {
    widthPct,
    heightPct,
    leftPct: -crop.x * (widthPct - 100),
    topPct: -crop.y * (heightPct - 100),
  };
}

/**
 * Move the window by a drag, in fractions of the CROP BOX.
 *
 * Pure so the picker's pointer handler stays three lines and the behaviour is
 * testable without synthesising a drag. A pull at an axis with no slack does
 * nothing, which is what the creator sees: at z = 1 a 9:16 clip cannot pan.
 */
export function panCoverCrop(
  crop: CoverCrop,
  sourceAspect: number,
  dxFraction: number,
  dyFraction: number,
  outAspect: number = COVER_ASPECT,
): CoverCrop {
  const stage = coverStageStyle(sourceAspect, crop, outAspect);
  const slackX = stage.widthPct - 100;
  const slackY = stage.heightPct - 100;
  return {
    z: crop.z,
    // Dragging the picture right moves the WINDOW left, hence the minus.
    x: slackX > 0 ? clamp(crop.x - (dxFraction * 100) / slackX, 0, 1) : crop.x,
    y: slackY > 0 ? clamp(crop.y - (dyFraction * 100) / slackY, 0, 1) : crop.y,
  };
}

/**
 * A short, stable name for one crop of one frame.
 *
 * It rides in the rendered cover's bucket key so two saves in flight cannot
 * race each other onto one object: a different crop is a different key, and an
 * identical crop is the same key holding identical bytes, so re-rendering is
 * free and a retry is idempotent.
 */
export function coverCropTag(frameMs: number | null, crop: CoverCrop): string {
  const part = (n: number) => Math.round(n * 1000);
  return `${frameMs ?? "img"}-${part(crop.z)}-${part(crop.x)}-${part(crop.y)}`;
}
