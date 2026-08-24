"use client";

/**
 * An <img> that renders `fallback` instead of a broken image.
 *
 * WHY THIS EXISTS: a broken <img> paints its ALT TEXT, and alt text obeys
 * neither `border-radius` nor `object-fit` — so a dead avatar or logo URL
 * spills a line of prose out of its round frame and over whatever sits beside
 * it. The URLs really do die: platform CDNs sign them with an expiry
 * (`oe=` on fbcdn), and `/api/brand/logo` 404s for an org whose logo was
 * removed. That defect was fixed once, per call site, in the accounts modal
 * (11ac86b5a); this is the same fix with ONE home so the sibling call sites
 * cannot drift back apart.
 *
 * `overflow-hidden` is on the img itself as well, so the clip is structural
 * rather than resting on border-radius alone.
 *
 * NOT for PlatformPost thumbnails — those want the stored -> heal -> fallback
 * progression in components/posts/PostThumbnail.tsx instead.
 */
import { useState, type ReactNode } from "react";

export function ImageWithFallback({
  src,
  alt,
  className,
  loading = "lazy",
  fallback,
}: {
  readonly src: string | null | undefined;
  readonly alt: string;
  /** Classes for the <img> itself, e.g. "h-full w-full object-cover". */
  readonly className?: string;
  readonly loading?: "lazy" | "eager";
  /** Rendered when there is no src, or when the src failed to load. */
  readonly fallback: ReactNode;
}) {
  const [failed, setFailed] = useState(false);
  // Render-time reset when the parent hands down a NEW src (a fresh upload
  // must not inherit the previous URL's failure).
  const [lastSrc, setLastSrc] = useState(src);
  if (lastSrc !== src) {
    setLastSrc(src);
    setFailed(false);
  }

  if (!src || failed) return <>{fallback}</>;

  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt={alt}
      loading={loading}
      className={className}
      onError={() => setFailed(true)}
      // THE onError PROP ALONE IS NOT ENOUGH ON A SERVER-RENDERED IMAGE.
      // The browser starts fetching `src` the moment it parses the SSR'd HTML,
      // which is BEFORE React hydrates and attaches this handler. If the
      // request fails in that window the native `error` event has already come
      // and gone — nothing is listening, `failed` stays false, and the broken
      // image (plus its alt text) paints permanently.
      //
      // Caught with a real browser on 2026-08-24: the same dead URL swapped to
      // its fallback on one run and painted the glyph on the next, purely on
      // whether the DNS failure beat hydration. That race is why this looked
      // intermittent rather than broken.
      //
      // `complete` is true only for an image that has finished — loaded OR
      // failed — and a failed one reports `naturalWidth === 0`. Checking both
      // at mount recovers exactly the event we missed. (An empty `src` also
      // reports complete, which is why the `!src` guard above comes first.)
      // Same reasoning as components/inspiration/InspirationThumb.tsx.
      ref={(el) => {
        if (el?.complete && el.naturalWidth === 0) setFailed(true);
      }}
    />
  );
}
