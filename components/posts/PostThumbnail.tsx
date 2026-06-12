"use client";

/**
 * PostThumbnail — shared <img> for PlatformPost thumbnails with a ONE-SHOT
 * self-heal fallback (B4).
 *
 * TikTok/Instagram CDN thumbnail URLs are signed and expire; when the direct
 * URL errors, this swaps the src ONCE to the self-healing endpoint
 * (/api/brand/posts/[id]/thumbnail or /api/platform-posts/[id]/thumbnail —
 * the SURFACE picks the right lens via `healUrl`), which re-fetches a fresh
 * thumbnail server-side, persists it, and returns the bytes. If the heal
 * also errors (404 = heal failed), the caller's `fallback` placeholder
 * renders — a strict stored → heal → placeholder progression, NO retry loop.
 *
 * Used by the brand Top-Videos rows and the matching-panel cards. Layout is
 * the caller's job: wrap this in your sized/rounded container and pass the
 * fill classes via `imgClassName`.
 */
import { useState, type ReactNode } from "react";

interface PostThumbnailProps {
  /** Stored thumbnail URL (raw CDN or proxied). null → fallback immediately. */
  src: string | null;
  /** Self-heal endpoint for this post; omit to skip healing (fallback after
   *  one error). Lens-scoped — see the module docblock. */
  healUrl?: string | null;
  alt?: string;
  /** Classes for the <img> itself (e.g. "h-full w-full object-cover"). */
  imgClassName?: string;
  /** Rendered when there is nothing to show (no src, or every source failed). */
  fallback: ReactNode;
}

type Stage = "stored" | "heal" | "failed";

export function PostThumbnail({
  src,
  healUrl,
  alt = "",
  imgClassName,
  fallback,
}: PostThumbnailProps) {
  const [stage, setStage] = useState<Stage>(src ? "stored" : "failed");

  // Reset the progression when the parent hands down a NEW src (e.g. a
  // refetch after the heal endpoint persisted a fresh URL). Render-time
  // state derivation — the supported React pattern for prop-driven resets.
  const [lastSrc, setLastSrc] = useState(src);
  if (lastSrc !== src) {
    setLastSrc(src);
    setStage(src ? "stored" : "failed");
  }

  const current = stage === "stored" ? src : stage === "heal" ? healUrl : null;
  if (!current || stage === "failed") return <>{fallback}</>;

  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={current}
      alt={alt}
      loading="lazy"
      className={imgClassName}
      onError={() =>
        setStage((prev) =>
          prev === "stored" && healUrl ? "heal" : "failed",
        )
      }
    />
  );
}
