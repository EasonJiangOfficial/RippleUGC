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
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { useToast } from "@/lib/toast-context";

export interface VideoCoverPickerProps {
  videoId: string;
  /** Known duration in seconds, when the host already has it. Optional: the
   *  <video> element reports its own on load and that value wins. */
  durationSec?: number | null;
  /** Called after any successful save, so a host can refetch if it cares. */
  onChanged?: () => void;
  className?: string;
}

interface CoverState {
  frameMs: number | null;
  imageUrl: string | null;
}

function formatOffset(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

export function VideoCoverPicker({
  videoId,
  durationSec,
  onChanged,
  className,
}: VideoCoverPickerProps) {
  const toast = useToast();
  const [cover, setCover] = useState<CoverState | null>(null);
  const [isPicking, setIsPicking] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [scrubMs, setScrubMs] = useState(0);
  const [durationMs, setDurationMs] = useState(
    durationSec ? Math.floor(durationSec * 1000) : 0,
  );
  const videoRef = useRef<HTMLVideoElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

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

  const saveFrame = () =>
    save(JSON.stringify({ frameMs: Math.round(scrubMs) }), {
      "Content-Type": "application/json",
    });

  const clearCover = () =>
    save(JSON.stringify({ clear: true }), { "Content-Type": "application/json" });

  const uploadImage = (file: File) => {
    const form = new FormData();
    form.append("cover", file);
    return save(form);
  };

  const hasCover = Boolean(cover?.imageUrl) || typeof cover?.frameMs === "number";

  return (
    <div
      className={`rounded-xl border border-themed bg-[var(--surface-secondary)] p-3 ${className ?? ""}`}
    >
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-medium text-themed">Cover image</p>
          <p className="mt-0.5 text-xs text-themed-dim">
            {isPicking
              ? "Drag to the frame you want, then save it."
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
        <div className="mt-3 space-y-2">
          <video
            ref={videoRef}
            src={`/api/videos/${videoId}/stream`}
            preload="metadata"
            playsInline
            muted
            // bg token, not `bg-black` (v2 merge, 2026-08-31): this component arrived
            // from `main`, which had no palette guard. `--loud` is the same
            // letterbox background EditorDeliveryCard's <video> uses on this branch.
            className="w-full rounded-lg bg-[var(--loud)]"
            onLoadedMetadata={(e) => {
              const el = e.currentTarget;
              if (Number.isFinite(el.duration) && el.duration > 0) {
                setDurationMs(Math.floor(el.duration * 1000));
              }
              const start = cover?.frameMs ?? 0;
              el.currentTime = start / 1000;
              setScrubMs(start);
            }}
          />
          <input
            type="range"
            min={0}
            max={durationMs || 1000}
            step={100}
            value={scrubMs}
            aria-label="Cover frame position"
            className="w-full"
            onChange={(e) => {
              const ms = Number(e.target.value);
              setScrubMs(ms);
              if (videoRef.current) videoRef.current.currentTime = ms / 1000;
            }}
          />
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-themed-dim">{formatOffset(scrubMs)}</span>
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
              <Button
                type="button"
                size="sm"
                onClick={saveFrame}
                isLoading={isSaving}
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
            onClick={() => fileRef.current?.click()}
            disabled={isSaving}
          >
            Upload image
          </Button>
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
      )}
    </div>
  );
}
