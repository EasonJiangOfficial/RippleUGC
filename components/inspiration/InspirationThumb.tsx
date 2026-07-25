"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { ImageOff } from "lucide-react";
import { loadedTerminalThumbPixel } from "@/lib/inspiration/thumbnail-proxy";
import { cn } from "@/lib/utils";

/**
 * The three states a thumbnail tile can genuinely be in. Before this existed,
 * all three rendered as the SAME dark box with a <Play/> glyph, so a tile that
 * was still downloading, a tile whose source image is unrecoverable, and a row
 * that never had a thumbnail were pixel-identical — which is why "some of them
 * take a while to load in" and "these tiles are empty" looked like one bug.
 */
type ThumbState = "loading" | "loaded" | "unavailable";

/**
 * Shared image layer for the 9/16 inspiration tiles (PopularCreatorCard and
 * TrendingFormatCard). Renders EXACTLY one of three visually distinct states:
 *
 *  - loading     → the app's `skeleton-shimmer` sweep over a pulsing skeleton
 *                  fill, so a pending tile reads as pending rather than as
 *                  empty. The <img> is mounted underneath (opacity-0) so
 *                  `loading="lazy"` and the browser's own scheduling still apply.
 *  - loaded      → the image, unchanged.
 *  - unavailable → a static "Preview unavailable" plate with a no-image mark.
 *
 * `/api/thumbnail` answers TOTAL recovery failure with HTTP 200 and a
 * transparent 1×1 GIF (never a broken-image glyph), so `onError` cannot catch
 * it — `loadedTerminalThumbPixel` detects that placeholder in `onLoad`.
 *
 * IMPORTANT — the copy is about the PREVIEW, not the video. The tile stays
 * clickable and still plays in either state: InlineVideoPlayer resolves its
 * media independently of the thumbnail, so a missing preview says nothing
 * about whether the video is watchable. Do not reword this to imply the
 * video is gone.
 *
 * ONLOAD RACE — the reason this file has a `useLayoutEffect`: `onLoad` only
 * fires for a load that COMPLETES after React attaches the listener. A cached
 * image (or one the CDN answers fast enough) can already have
 * `img.complete === true` at the moment the <img> mounts — for a browser
 * that's not a corner case, it's routine on any grid with 2+ concurrent
 * thumbnail requests. When that happens `onLoad` never fires again and the
 * tile is stuck on the shimmer forever, even though the image genuinely
 * loaded. The layout effect below re-checks `.complete` synchronously right
 * after mount (and after every `src` change) so an already-finished image
 * still gets promoted.
 */
export function InspirationThumb({
  src,
  alt,
  imgClassName,
}: {
  /** Resolved thumbnail URL, or null when the row has no thumbnail at all. */
  src: string | null;
  alt: string;
  /** Extra classes for the <img> (e.g. the group-hover zoom). */
  imgClassName?: string;
}) {
  // No src at all is terminal from the first paint — never flash a shimmer for
  // an image that is never going to arrive.
  const [state, setState] = useState<ThumbState>(src ? "loading" : "unavailable");
  const imgRef = useRef<HTMLImageElement>(null);

  // `src` can change on a live component (e.g. a background heal job hands
  // back a new URL for the same row) — reset to a fresh state during render
  // rather than in an effect, so a stale "loaded" from the PREVIOUS image
  // never lingers behind the new <img>'s (unloaded) src even for one paint.
  // This is the React-endorsed "adjust state when a prop changes" pattern:
  // calling setState here bails out and re-renders before anything commits.
  const [prevSrc, setPrevSrc] = useState(src);
  if (src !== prevSrc) {
    setPrevSrc(src);
    setState(src ? "loading" : "unavailable");
  }

  // The onLoad-race fix: `onLoad` only fires for a load that finishes AFTER
  // React attaches the listener. Cached images (or a fast CDN response) can
  // already be `complete` the instant the <img> mounts, in which case onLoad
  // never fires again and the tile is stuck on the shimmer forever despite
  // having genuinely loaded. Re-check `.complete` synchronously post-commit —
  // on mount, and again whenever `src` changes (the ref keeps pointing at the
  // same DOM node across a src change, so this also promotes/demotes a tile
  // whose new image was already cached).
  useLayoutEffect(() => {
    if (!src) return;
    const img = imgRef.current;
    if (img && img.complete) {
      setState(loadedTerminalThumbPixel(img) ? "unavailable" : "loaded");
    }
  }, [src]);

  return (
    <>
      {state === "loading" ? (
        <div
          data-testid="thumb-loading"
          aria-hidden
          // `skeleton-shimmer` is the app's existing sweep (same one
          // SkeletonGrid uses). Its gradient rides on `--glass-highlight`,
          // which is rgba(255,255,255,.04) in dark and a 50%-white on an
          // already-near-white surface in light — on a tile-sized box the
          // sweep alone is imperceptible, and visual verification confirmed a
          // loading tile still looked like an empty one. The explicit skeleton
          // fill plus `animate-pulse` is what actually makes "loading" read as
          // loading in BOTH themes; the sweep stays for continuity.
          className="skeleton-shimmer absolute inset-0 h-full w-full animate-pulse bg-neutral-200 dark:bg-neutral-800"
        />
      ) : null}

      {src && state !== "unavailable" ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          ref={imgRef}
          src={src}
          alt={alt}
          loading="lazy"
          decoding="async"
          data-testid="thumb-image"
          onError={() => setState("unavailable")}
          onLoad={(e) =>
            setState(
              loadedTerminalThumbPixel(e.currentTarget) ? "unavailable" : "loaded",
            )
          }
          className={cn(
            "h-full w-full object-cover transition-transform duration-300",
            // Keep the shimmer visible underneath until the bytes actually
            // decode, instead of showing a half-painted or alt-text frame.
            state === "loading" && "opacity-0",
            imgClassName,
          )}
        />
      ) : null}

      {state === "unavailable" ? (
        <div
          data-testid="thumb-unavailable"
          className="absolute inset-0 flex h-full w-full flex-col items-center justify-center gap-1 px-1 pb-4 text-center surface-secondary"
        >
          {/* A neutral "no image" mark, NOT the platform glyph: TrendingFormatCard
              already stamps the platform icon in the tile corner, so repeating it
              in the centre read as a rendering bug during visual verification.
              This also says the right thing — the PREVIEW is missing. */}
          <ImageOff className="h-4 w-4 text-themed-muted" aria-hidden />
          <span className="text-[10px] font-medium leading-tight text-themed-muted">
            Preview unavailable
          </span>
        </div>
      ) : null}
    </>
  );
}
