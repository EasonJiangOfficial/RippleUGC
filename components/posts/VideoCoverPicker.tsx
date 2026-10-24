"use client";

/**
 * VideoCoverPicker — let the creator choose the still a platform shows before
 * the video plays.
 *
 * Two ways in, because they serve different people:
 *   - "Pick a frame": scrub the video, save a millisecond offset. Needs no
 *     upload and no storage at all, and is the one that fits the common case
 *     ("the hook frame is two seconds in").
 *   - "Upload an image": for a designed cover made outside the app.
 * They are mutually exclusive; choosing one clears the other, server-side.
 *
 * THE DEFAULT IS "no cover", and it means we send the platform nothing and it
 * picks its own frame exactly as it always has. The copy says so out loud so
 * nobody has to guess whether leaving this alone changes anything. Do not add
 * an implicit default here.
 *
 * Used by the composer (posting flow) and by the planner slideout. Both pass a
 * videoId; everything else this component fetches and saves itself against
 * /api/videos/[id]/cover, so neither host has to learn the shape.
 *
 * ─────────────────────────────────────────────────────────────────────────
 * ⛔ THE FRAME PICKER DOES NOT USE A `<video>` ELEMENT. DO NOT ADD ONE BACK.
 *
 * It used to. It pointed a `<video>` at `/api/videos/[id]/stream` and scrubbed
 * it. The owner hit it live on a `.mov`: solid black preview, slider at ~60%,
 * timestamp reading "0:01".
 *
 * ⚠️ MEASURED, and NOT the reason anyone assumed. It was not HEVC. The file was
 * ordinary H.264 (`avc1`) — what breaks it is the CONTAINER'S MIME TYPE.
 * `/stream` sets `Content-Type` straight from `Video.mimeType`, which for a
 * `.mov` is `video/quicktime`, and Chrome answers `canPlayType("video/
 * quicktime")` with `""` — it will not even try. So a video whose bytes it
 * would decode happily as `video/mp4` never loads at all. (The same Chrome
 * reports `""` for `hvc1` and `hev1` too, so a real iPhone HEVC `.mov` fails on
 * both counts, and a Mac ProRes export fails on the codec regardless.)
 *
 * ⚠️ AND IT FAILS WITHOUT AN ERROR EVENT. Measured on the owner's own file:
 * after 15 seconds `readyState` was still 0, `videoWidth` 0, `duration` null,
 * and `video.error` was NULL — no `error` event ever fired. So `onLoadedMetadata`
 * never ran, `durationMs` stayed 0, `max={durationMs || 1000}` quietly turned
 * the track into a FAKE one-second range, and a thumb at 60% displayed "0:01".
 * "Use this frame" stayed enabled throughout, so the creator saved a cover for
 * a frame they had never seen.
 *
 * That "no error event" part is why adding `onError` would NOT have fixed this.
 * The only client-side detections available were a timeout and a readyState
 * poll, both of which end at "we cannot show you this video" — which is why the
 * frames moved to the server instead.
 *
 * The frames now come from the server (ffmpeg on the worker, one sprite of
 * stills; see lib/posts/filmstrip.ts), which makes three things true that a
 * `<video>` could not:
 *   1. every codec works, because nothing is decoded in the browser;
 *   2. scrubbing costs ZERO server calls, because every frame the slider can
 *      land on is already inside the one image that was fetched;
 *   3. the picker cannot lie. The slider is indexed by TILE, so the saved
 *      offset is by construction the offset of the tile on screen, and when
 *      there is no filmstrip there is no slider — so there is no scale left to
 *      invent. That is what makes the fake 1000 ms track unrepresentable
 *      rather than merely fixed.
 * ─────────────────────────────────────────────────────────────────────────
 * ZOOM AND POSITION — why the picker crops at all.
 *
 * A creator, in Discord: *"Uhhh it pre cuts it when it inserts it into preview
 * for Instagram, meaning I can't adjust it after it uploads"* / *"Also for
 * preview for insta I usually like to zoom up a little"*.
 *
 * We never cropped anything. SUPPLYING A COVER AT ALL is what removes
 * Instagram's own cover editor: an API-published reel arrives with its cover
 * decided, so the in-app step where a manual poster pinch-zooms never appears.
 * That editor cannot be handed back, so it is rebuilt here. Owner, 2026-09-01:
 * *"Yeah for The image covers allow zoom in"*.
 *
 * The crop window is drawn at the PLATFORM'S REAL SHAPE (9:16), because a
 * creator zooming into an unmarked box is still guessing about the result. All
 * three numbers live in `lib/posts/cover-crop.ts`, and the CSS here and the
 * ffmpeg/sharp rectangle the renderer uses are two projections of one
 * function — which is what makes the cover we send the crop that was seen.
 *
 * It applies to BOTH sources, because the complaint covers both: a frame
 * picked off the filmstrip, and an uploaded image (re-cropped from the
 * untouched original at `covers/<userId>/<videoId>.src`, so adjusting twice is
 * never a crop of a crop).
 * ─────────────────────────────────────────────────────────────────────────
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { useToast } from "@/lib/toast-context";
import { nearestFilmstripIndex } from "@/lib/posts/filmstrip";
import {
  coverStageStyle,
  panCoverCrop,
  isNoCrop,
  NO_CROP,
  COVER_ASPECT,
  MAX_COVER_ZOOM,
  type CoverCrop,
} from "@/lib/posts/cover-crop";

export interface VideoCoverPickerProps {
  videoId: string;
  /** Called after any successful save, so a host can refetch if it cares. */
  onChanged?: () => void;
  className?: string;
}

interface CoverState {
  frameMs: number | null;
  imageUrl: string | null;
  crop: CoverCrop | null;
  /** The uncropped upload, when the cover is an image. */
  sourceImageUrl: string | null;
}

/** What the server says about this video's frames. `null` while we ask. */
type Filmstrip =
  | { status: "pending" }
  /** `reason` is the route's, or "slow" when the poll ceiling ran out. */
  | { status: "failed"; reason?: string }
  | {
      status: "ready";
      url: string;
      frames: number;
      offsetsMs: number[];
    };

/** How long we wait for a first render before calling it off. A cold filmstrip
 *  is a handful of seconds; ninety means something is wrong and the creator
 *  should be told rather than left watching. */
const FILMSTRIP_POLL_MS = 2000;
const FILMSTRIP_MAX_POLLS = 45;

/** Zoom slider granularity, and how far an arrow key nudges the position. */
const ZOOM_STEP = 0.05;
const KEY_PAN_FRACTION = 0.05;

function formatOffset(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

/** ONE line per failure, so the creator knows whether reopening can help. */
function failedLine(reason: string | undefined): string {
  if (reason === "missing-source") {
    return "This video's file is no longer stored, so there are no frames to pick from.";
  }
  if (reason === "slow") {
    return "The frames are taking longer than usual. Close this and try again in a minute.";
  }
  return "We could not read frames from this video.";
}

/** Which source the crop window is showing. */
type PickMode = "frame" | "image";

export function VideoCoverPicker({
  videoId,
  onChanged,
  className,
}: VideoCoverPickerProps) {
  const toast = useToast();
  const [cover, setCover] = useState<CoverState | null>(null);
  const [mode, setMode] = useState<PickMode | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [strip, setStrip] = useState<Filmstrip>({ status: "pending" });
  const [index, setIndex] = useState(0);
  const [crop, setCrop] = useState<CoverCrop>(NO_CROP);
  /** width/height of ONE tile, measured off the loaded sprite. Until it is
   *  known the viewport holds a 9:16 box, which is what a UGC clip usually is. */
  const [tileAspect, setTileAspect] = useState<number | null>(null);
  /** Aspect of the uploaded image being re-framed, measured the same way. */
  const [imageAspect, setImageAspect] = useState<number | null>(null);
  /** Falls back to the published cover when a row predates the `.src` original. */
  const [sourceBroken, setSourceBroken] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const windowRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ x: number; y: number } | null>(null);
  /** The latest cover, readable from the poll without restarting it. The poll
   *  must not depend on `cover` (a save would restart the render request), but
   *  it does need the saved offset to seed the starting tile, and the cover GET
   *  can land after the picker is opened. */
  const coverRef = useRef<CoverState | null>(null);
  coverRef.current = cover;

  const isPicking = mode !== null;

  const readCover = (data: Record<string, unknown>): CoverState => ({
    frameMs: (data.frameMs as number | null) ?? null,
    imageUrl: (data.imageUrl as string | null) ?? null,
    crop: (data.crop as CoverCrop | null) ?? null,
    sourceImageUrl: (data.sourceImageUrl as string | null) ?? null,
  });

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/videos/${videoId}/cover`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (cancelled || !data) return;
        setCover(readCover(data));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [videoId]);

  /**
   * Ask for the filmstrip while the FRAME picker is open, and keep asking
   * until it is ready or has terminally failed.
   *
   * The GET enqueues the render on first ask and is deduped server-side by a
   * per-video jobId, so polling cannot fan work out. It stops on BOTH terminal
   * answers, and on the attempt ceiling — a poll that never stops is how a
   * spinner becomes the new silent failure.
   */
  useEffect(() => {
    if (mode !== "frame") return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let polls = 0;

    const ask = async () => {
      try {
        const res = await fetch(`/api/videos/${videoId}/filmstrip`);
        const data = await res.json().catch(() => null);
        if (cancelled) return;
        if (!res.ok || !data) {
          setStrip({ status: "failed" });
          return;
        }
        if (data.status === "ready" && Array.isArray(data.offsetsMs)) {
          setStrip({
            status: "ready",
            url: data.url,
            frames: data.frames,
            offsetsMs: data.offsetsMs,
          });
          // Reopening the picker lands on the frame that was actually saved.
          const saved = coverRef.current?.frameMs;
          setIndex(
            typeof saved === "number"
              ? nearestFilmstripIndex(data.offsetsMs, saved)
              : 0,
          );
          return;
        }
        if (data.status === "failed") {
          setStrip({
            status: "failed",
            reason: typeof data.reason === "string" ? data.reason : undefined,
          });
          return;
        }
        if (++polls >= FILMSTRIP_MAX_POLLS) {
          // Not a verdict: a big file can still finish after we stop asking.
          setStrip({ status: "failed", reason: "slow" });
          return;
        }
        timer = setTimeout(ask, FILMSTRIP_POLL_MS);
      } catch {
        if (!cancelled) setStrip({ status: "failed" });
      }
    };

    setStrip({ status: "pending" });
    void ask();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
    // No `cover` dependency on purpose: it is read through `coverRef` so a
    // save cannot restart the render request, while the poll still sees the
    // saved offset whenever the cover GET happens to land after this ran.
  }, [mode, videoId]);

  const save = useCallback(
    async (body: BodyInit, headers?: HeadersInit) => {
      setIsSaving(true);
      try {
        const res = await fetch(`/api/videos/${videoId}/cover`, {
          method: "POST",
          headers,
          body,
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data?.error ?? "Could not save the cover");
        setCover(readCover(data));
        setMode(null);
        onChanged?.();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "Could not save the cover");
      } finally {
        setIsSaving(false);
      }
    },
    [videoId, onChanged, toast],
  );

  /**
   * Saves the offset of the tile ON SCREEN, and the framing on screen with it.
   * Not a slider position translated through a duration the client guessed —
   * the same array that drew the tile supplies the number, and the same crop
   * that positioned the picture is the crop that is stored.
   */
  const saveFrame = () => {
    if (strip.status !== "ready") return;
    const frameMs = strip.offsetsMs[index];
    if (typeof frameMs !== "number") return;
    return save(
      JSON.stringify(
        isNoCrop(crop)
          ? { frameMs: Math.round(frameMs) }
          : { frameMs: Math.round(frameMs), crop },
      ),
      { "Content-Type": "application/json" },
    );
  };

  /** Re-frame the uploaded image that is already saved. */
  const saveImageCrop = () =>
    save(JSON.stringify({ crop: isNoCrop(crop) ? null : crop }), {
      "Content-Type": "application/json",
    });

  const clearCover = () =>
    save(JSON.stringify({ clear: true }), { "Content-Type": "application/json" });

  const uploadImage = (file: File) => {
    const form = new FormData();
    form.append("cover", file);
    return save(form);
  };

  const openFilePicker = () => fileRef.current?.click();

  const openFramePicker = () => {
    setCrop(cover?.imageUrl ? NO_CROP : (cover?.crop ?? NO_CROP));
    setMode("frame");
  };

  const openImageAdjuster = () => {
    setSourceBroken(false);
    setCrop(cover?.crop ?? NO_CROP);
    setMode("image");
  };

  // ── Dragging the picture inside the window ────────────────────────────────
  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    dragRef.current = { x: e.clientX, y: e.clientY };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const from = dragRef.current;
    const box = windowRef.current?.getBoundingClientRect();
    if (!from || !box || !box.width || !box.height) return;
    dragRef.current = { x: e.clientX, y: e.clientY };
    setCrop((c) =>
      panCoverCrop(
        c,
        sourceAspect,
        (e.clientX - from.x) / box.width,
        (e.clientY - from.y) / box.height,
      ),
    );
  };
  const endDrag = () => {
    dragRef.current = null;
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const step: Record<string, [number, number]> = {
      ArrowLeft: [KEY_PAN_FRACTION, 0],
      ArrowRight: [-KEY_PAN_FRACTION, 0],
      ArrowUp: [0, KEY_PAN_FRACTION],
      ArrowDown: [0, -KEY_PAN_FRACTION],
    };
    const move = step[e.key];
    if (!move) return;
    e.preventDefault();
    setCrop((c) => panCoverCrop(c, sourceAspect, move[0], move[1]));
  };

  const hasCover = Boolean(cover?.imageUrl) || typeof cover?.frameMs === "number";
  const currentMs = strip.status === "ready" ? strip.offsetsMs[index] : null;
  const sourceAspect =
    (mode === "image" ? imageAspect : tileAspect) ?? COVER_ASPECT;
  const stage = coverStageStyle(sourceAspect, crop);
  const showStage =
    mode === "image" || (mode === "frame" && strip.status === "ready");

  /** The picture that goes inside the crop window, whichever source is open. */
  const stageContent =
    mode === "image" ? (
      /* eslint-disable-next-line @next/next/no-img-element */
      <img
        src={
          (sourceBroken ? cover?.imageUrl : cover?.sourceImageUrl) ??
          cover?.imageUrl ??
          ""
        }
        alt="Cover image"
        data-testid="cover-source-image"
        className="h-full w-full select-none"
        draggable={false}
        onError={() => setSourceBroken(true)}
        onLoad={(e) => {
          const el = e.currentTarget;
          if (el.naturalWidth > 0 && el.naturalHeight > 0) {
            setImageAspect(el.naturalWidth / el.naturalHeight);
          }
        }}
      />
    ) : strip.status === "ready" ? (
      /* One sprite, scrubbed with CSS. The <img> is `frames` viewports wide and
         slides by whole viewports, so changing the slider costs a transform and
         never a request. `maxWidth: none` because Tailwind's preflight caps
         images at 100% and would squash the whole strip into one tile. */
      /* eslint-disable-next-line @next/next/no-img-element */
      <img
        src={strip.url}
        alt={`Frame at ${formatOffset(currentMs ?? 0)}`}
        data-testid="cover-filmstrip"
        className="absolute left-0 top-0 h-full select-none"
        draggable={false}
        style={{
          width: `${strip.frames * 100}%`,
          maxWidth: "none",
          transform: `translateX(-${(index * 100) / strip.frames}%)`,
        }}
        onLoad={(e) => {
          const el = e.currentTarget;
          if (el.naturalWidth > 0 && el.naturalHeight > 0) {
            setTileAspect(el.naturalWidth / strip.frames / el.naturalHeight);
          }
        }}
      />
    ) : null;

  return (
    <div
      className={`rounded-xl border border-themed bg-[var(--surface-secondary)] p-3 ${className ?? ""}`}
    >
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-medium text-themed">Cover image</p>
          <p className="mt-0.5 text-xs text-themed-dim">
            {mode === "image"
              ? "Zoom and drag to frame it, then save."
              : mode === "frame"
                ? strip.status === "ready"
                  ? "Drag the slider to a frame, then zoom and drag the picture to frame it."
                  : strip.status === "pending"
                    ? "Getting the frames ready. This takes a moment the first time."
                    : failedLine(strip.reason)
                : hasCover
                  ? "This is what people see before the video plays."
                  : "No cover chosen, so each platform picks its own frame."}
          </p>
        </div>
        {hasCover && !isPicking && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={clearCover}
            disabled={isSaving}
          >
            Remove
          </Button>
        )}
      </div>

      {/* Current choice */}
      {!isPicking && cover?.imageUrl && (
        <div className="mt-3 flex items-center gap-3">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={cover.imageUrl}
            alt="Chosen cover"
            data-testid="cover-current-image"
            className="h-16 w-9 rounded-lg object-cover"
          />
          <span className="text-xs text-themed-dim">
            Uploaded image{cover.crop ? `, zoomed ${zoomLabel(cover.crop)}` : ""}
          </span>
        </div>
      )}
      {!isPicking && !cover?.imageUrl && typeof cover?.frameMs === "number" && (
        <p className="mt-3 text-xs text-themed-dim" data-testid="cover-current-frame">
          Frame at {formatOffset(cover.frameMs)}
          {cover.crop ? `, zoomed ${zoomLabel(cover.crop)}` : ""}
        </p>
      )}

      {/* Picker */}
      {isPicking && (
        <div className="mt-3 space-y-2" data-testid="cover-frame-picker">
          {mode === "frame" && strip.status === "pending" && (
            <div
              data-testid="cover-frame-pending"
              className="flex h-40 w-full items-center justify-center rounded-lg bg-[var(--loud)] text-xs text-themed-dim"
            >
              Rendering the frames on our side, so this works whatever your
              camera recorded.
            </div>
          )}

          {showStage && (
            <>
              {/* The crop window is drawn at the PLATFORM'S shape, not the
                  video's, so what is inside it is what gets published. The
                  picture sits in a stage sized and offset by `coverStageStyle`
                  — the same three numbers the renderer crops with. */}
              <div className="flex flex-col items-center gap-1">
                <div
                  ref={windowRef}
                  role="group"
                  tabIndex={0}
                  aria-label="Cover framing. Drag, or use the arrow keys, to move the picture."
                  data-testid="cover-crop-window"
                  className="relative w-40 max-w-full cursor-grab touch-none overflow-hidden rounded-lg bg-[var(--loud)] active:cursor-grabbing"
                  style={{ aspectRatio: String(COVER_ASPECT) }}
                  onPointerDown={onPointerDown}
                  onPointerMove={onPointerMove}
                  onPointerUp={endDrag}
                  onPointerCancel={endDrag}
                  onKeyDown={onKeyDown}
                >
                  <div
                    className="absolute overflow-hidden"
                    data-testid="cover-crop-stage"
                    style={{
                      width: `${stage.widthPct}%`,
                      height: `${stage.heightPct}%`,
                      left: `${stage.leftPct}%`,
                      top: `${stage.topPct}%`,
                    }}
                  >
                    {stageContent}
                  </div>
                </div>
                <p className="text-[11px] text-themed-dim">
                  This is the 9:16 cover Instagram and TikTok show.
                </p>
              </div>

              {mode === "frame" && strip.status === "ready" && (
                <input
                  type="range"
                  min={0}
                  max={strip.frames - 1}
                  step={1}
                  value={index}
                  aria-label="Cover frame position"
                  className="w-full"
                  onChange={(e) => setIndex(Number(e.target.value))}
                />
              )}

              <div className="flex items-center gap-2">
                <span className="text-[11px] text-themed-dim">Zoom</span>
                <input
                  type="range"
                  min={1}
                  max={MAX_COVER_ZOOM}
                  step={ZOOM_STEP}
                  value={crop.z}
                  aria-label="Cover zoom"
                  className="w-full"
                  onChange={(e) =>
                    setCrop((c) => ({ ...c, z: Number(e.target.value) }))
                  }
                />
                <span
                  className="w-10 text-right text-[11px] tabular-nums text-themed-dim"
                  data-testid="cover-zoom-label"
                >
                  {zoomLabel(crop)}
                </span>
              </div>
            </>
          )}

          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-themed-dim" data-testid="cover-frame-offset">
              {mode === "image" || currentMs === null ? "" : formatOffset(currentMs)}
            </span>
            <div className="flex gap-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setMode(null)}
                disabled={isSaving}
              >
                Cancel
              </Button>
              {mode === "image" ? (
                <Button
                  type="button"
                  size="sm"
                  onClick={saveImageCrop}
                  isLoading={isSaving}
                  disabled={isSaving}
                >
                  Save cover
                </Button>
              ) : mode === "frame" && strip.status === "failed" ? (
                /* No frames will ever come: the subtitle says so in one line,
                   and the only real choice left takes the save button's place.
                   Owner 2026-10-23: no repeated sentence, no dead button. */
                <Button
                  type="button"
                  size="sm"
                  data-testid="cover-frame-failed"
                  onClick={openFilePicker}
                  disabled={isSaving}
                >
                  Upload image
                </Button>
              ) : (
                /* Disabled until a real frame is on screen. This is the whole
                   point: nobody saves a cover they could not see. */
                <Button
                  type="button"
                  size="sm"
                  onClick={saveFrame}
                  isLoading={isSaving}
                  disabled={strip.status !== "ready" || isSaving}
                >
                  Use this frame
                </Button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Actions */}
      {!isPicking && (
        <div className="mt-3 flex flex-wrap gap-2">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={openFramePicker}
            disabled={isSaving}
          >
            Pick a frame
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={openFilePicker}
            disabled={isSaving}
          >
            Upload image
          </Button>
          {cover?.imageUrl && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={openImageAdjuster}
              disabled={isSaving}
            >
              Zoom and position
            </Button>
          )}
        </div>
      )}

      {/* Outside both branches: the refusal state offers this too, and a
          re-mounted input would lose the click that opened it. */}
      <input
        ref={fileRef}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) void uploadImage(file);
        }}
      />
    </div>
  );
}

/** "1.8x". One decimal, because 1.83x is noise a creator cannot act on. */
function zoomLabel(crop: CoverCrop): string {
  return `${crop.z.toFixed(1)}x`;
}
