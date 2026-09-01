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
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { useToast } from "@/lib/toast-context";
import { nearestFilmstripIndex } from "@/lib/posts/filmstrip";

export interface VideoCoverPickerProps {
  videoId: string;
  /** Called after any successful save, so a host can refetch if it cares. */
  onChanged?: () => void;
  className?: string;
}

interface CoverState {
  frameMs: number | null;
  imageUrl: string | null;
}

/** What the server says about this video's frames. `null` while we ask. */
type Filmstrip =
  | { status: "pending" }
  | { status: "failed" }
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

function formatOffset(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

export function VideoCoverPicker({
  videoId,
  onChanged,
  className,
}: VideoCoverPickerProps) {
  const toast = useToast();
  const [cover, setCover] = useState<CoverState | null>(null);
  const [isPicking, setIsPicking] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [strip, setStrip] = useState<Filmstrip>({ status: "pending" });
  const [index, setIndex] = useState(0);
  /** width/height of ONE tile, measured off the loaded sprite. Until it is
   *  known the viewport holds a 9:16 box, which is what a UGC clip usually is. */
  const [tileAspect, setTileAspect] = useState<number | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  /** The latest cover, readable from the poll without restarting it. The poll
   *  must not depend on `cover` (a save would restart the render request), but
   *  it does need the saved offset to seed the starting tile, and the cover GET
   *  can land after the picker is opened. */
  const coverRef = useRef<CoverState | null>(null);
  coverRef.current = cover;

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/videos/${videoId}/cover`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (cancelled || !data) return;
        setCover({ frameMs: data.frameMs ?? null, imageUrl: data.imageUrl ?? null });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [videoId]);

  /**
   * Ask for the filmstrip while the picker is open, and keep asking until it
   * is ready or has terminally failed.
   *
   * The GET enqueues the render on first ask and is deduped server-side by a
   * per-video jobId, so polling cannot fan work out. It stops on BOTH terminal
   * answers, and on the attempt ceiling — a poll that never stops is how a
   * spinner becomes the new silent failure.
   */
  useEffect(() => {
    if (!isPicking) return;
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
          setStrip({ status: "failed" });
          return;
        }
        if (++polls >= FILMSTRIP_MAX_POLLS) {
          setStrip({ status: "failed" });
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
  }, [isPicking, videoId]);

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
        setCover({ frameMs: data.frameMs ?? null, imageUrl: data.imageUrl ?? null });
        setIsPicking(false);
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
   * Saves the offset of the tile ON SCREEN. Not a slider position translated
   * through a duration the client guessed — the same array that drew the tile
   * supplies the number, so what was seen is what is stored.
   */
  const saveFrame = () => {
    if (strip.status !== "ready") return;
    const frameMs = strip.offsetsMs[index];
    if (typeof frameMs !== "number") return;
    return save(JSON.stringify({ frameMs: Math.round(frameMs) }), {
      "Content-Type": "application/json",
    });
  };

  const clearCover = () =>
    save(JSON.stringify({ clear: true }), { "Content-Type": "application/json" });

  const uploadImage = (file: File) => {
    const form = new FormData();
    form.append("cover", file);
    return save(form);
  };

  const openFilePicker = () => fileRef.current?.click();

  const hasCover = Boolean(cover?.imageUrl) || typeof cover?.frameMs === "number";
  const currentMs = strip.status === "ready" ? strip.offsetsMs[index] : null;

  return (
    <div
      className={`rounded-xl border border-themed bg-[var(--surface-secondary)] p-3 ${className ?? ""}`}
    >
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-medium text-themed">Cover image</p>
          <p className="mt-0.5 text-xs text-themed-dim">
            {isPicking
              ? strip.status === "ready"
                ? "Drag to the frame you want, then save it."
                : strip.status === "pending"
                  ? "Getting the frames ready. This takes a moment the first time."
                  : "We could not read frames from this video."
              : hasCover
                ? "This is what people see before the video plays."
                : "No cover chosen, so each platform picks its own frame."}
          </p>
        </div>
        {hasCover && (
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
            className="h-16 w-16 rounded-lg object-cover"
          />
          <span className="text-xs text-themed-dim">Uploaded image</span>
        </div>
      )}
      {!isPicking && !cover?.imageUrl && typeof cover?.frameMs === "number" && (
        <p className="mt-3 text-xs text-themed-dim">
          Frame at {formatOffset(cover.frameMs)}
        </p>
      )}

      {/* Frame picker */}
      {isPicking && (
        <div className="mt-3 space-y-2" data-testid="cover-frame-picker">
          {strip.status === "pending" && (
            <div
              data-testid="cover-frame-pending"
              className="flex h-40 w-full items-center justify-center rounded-lg bg-[var(--loud)] text-xs text-themed-dim"
            >
              Rendering the frames on our side, so this works whatever your
              camera recorded.
            </div>
          )}

          {strip.status === "failed" && (
            <div
              data-testid="cover-frame-failed"
              className="rounded-lg border border-themed p-3"
            >
              <p className="text-xs text-themed">
                We could not read frames from this video, so there is nothing to
                pick from. You can upload a cover image instead, or leave it and
                let each platform choose its own frame.
              </p>
              <div className="mt-2">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={openFilePicker}
                  disabled={isSaving}
                >
                  Upload image
                </Button>
              </div>
            </div>
          )}

          {strip.status === "ready" && (
            <>
              {/* One sprite, scrubbed with CSS. The <img> is `frames` viewports
                  wide and slides by whole viewports, so changing the slider
                  costs a transform and never a request. `maxWidth: none`
                  because Tailwind's preflight caps images at 100% and would
                  squash the whole strip into one tile. */}
              <div
                className="relative w-full overflow-hidden rounded-lg bg-[var(--loud)]"
                style={{ aspectRatio: String(tileAspect ?? 9 / 16) }}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={strip.url}
                  alt={`Frame at ${formatOffset(currentMs ?? 0)}`}
                  data-testid="cover-filmstrip"
                  className="absolute left-0 top-0 h-full"
                  style={{
                    width: `${strip.frames * 100}%`,
                    maxWidth: "none",
                    transform: `translateX(-${(index * 100) / strip.frames}%)`,
                  }}
                  onLoad={(e) => {
                    const el = e.currentTarget;
                    if (el.naturalWidth > 0 && el.naturalHeight > 0) {
                      setTileAspect(
                        el.naturalWidth / strip.frames / el.naturalHeight,
                      );
                    }
                  }}
                />
              </div>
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
            </>
          )}

          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-themed-dim" data-testid="cover-frame-offset">
              {currentMs === null ? "" : formatOffset(currentMs)}
            </span>
            <div className="flex gap-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setIsPicking(false)}
                disabled={isSaving}
              >
                Cancel
              </Button>
              {/* Disabled until a real frame is on screen. This is the whole
                  point: nobody saves a cover they could not see. */}
              <Button
                type="button"
                size="sm"
                onClick={saveFrame}
                isLoading={isSaving}
                disabled={strip.status !== "ready" || isSaving}
              >
                Use this frame
              </Button>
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
            onClick={() => setIsPicking(true)}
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
