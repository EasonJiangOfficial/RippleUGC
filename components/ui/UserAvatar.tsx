"use client";

/**
 * The one avatar frame: a person's picture, or a clean initial when there
 * isn't one — INCLUDING when the URL exists but fails to load.
 *
 * WHY THIS EXISTS: every list in this app had hand-rolled the same
 * `image ? <img/> : <div>{initial}</div>` ternary, and every one of them
 * handled "no image" while none handled "image that 404s". Those are the same
 * outcome to a reader, but the second painted the browser's broken-image glyph
 * (owner report 2026-08-24: the org member list showed a torn-page icon beside
 * "Eason Jiang" while three image-less members beside him showed clean letters).
 *
 * The failure is not hypothetical and not only about dead CDNs: `User.image` is
 * dual-format — a full https URL from Google OAuth, or a BARE storage key like
 * "avatars/<id>/profile.jpg" written by POST /api/user/avatar. A bare key in a
 * `src` resolves against the CURRENT ROUTE, so it 404s everywhere except the
 * one surface (the profile API) that rewrites it. Server reads must route user
 * images through `resolveDisplayImage` in lib/resolve-image.ts; this component
 * is the second half of that fix — whatever still fails degrades to the
 * initial instead of the glyph.
 *
 * Built on ImageWithFallback, which owns the onError swap and the
 * new-src-forgets-the-failure reset. Use THIS for people; use
 * ImageWithFallback directly for logos, thumbnails, and anything whose
 * fallback is not an initial.
 */
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { ImageWithFallback } from "./ImageWithFallback";

/** First letter of the best available label, or "?" — never an empty plate. */
export function avatarInitial(...labels: readonly (string | null | undefined)[]): string {
  for (const label of labels) {
    const ch = label?.trim()?.[0];
    if (ch) return ch.toUpperCase();
  }
  return "?";
}

export function UserAvatar({
  image,
  name,
  alt,
  className,
  fallbackClassName,
  fallback,
  loading = "eager",
}: {
  readonly image: string | null | undefined;
  /** Supplies the initial. Pass the display name, or an email as a fallback. */
  readonly name?: string | null;
  /** Defaults to "" — the name is virtually always adjacent in the DOM. */
  readonly alt?: string;
  /** Frame classes (size, shape). Applied to the image AND the fallback plate
   *  so the two can never disagree about the space they occupy. */
  readonly className?: string;
  /** Extra classes for the fallback plate only (its tint, its text size). */
  readonly fallbackClassName?: string;
  /** Replaces the default single initial (e.g. two-letter initials, an icon). */
  readonly fallback?: ReactNode;
  /**
   * Defaults to EAGER, which is the browser default and what every call site
   * this component replaced was doing.
   *
   * `lazy` is actively wrong for an avatar: a lazy image below the fold is
   * never fetched, so it never fails, so the initial fallback never appears —
   * the frame just sits BLANK until the user scrolls it into view. Measured at
   * 390px on the verification harness, where rows 2 and 5 held an empty 32px
   * box indefinitely while the in-viewport rows rendered their initials. An
   * avatar is a few KB and is the primary recognition signal in a list; there
   * is nothing to defer.
   */
  readonly loading?: "lazy" | "eager";
}) {
  return (
    <ImageWithFallback
      src={image}
      alt={alt ?? ""}
      loading={loading}
      className={cn("object-cover", className)}
      fallback={
        <span
          aria-hidden
          className={cn(
            // `bg-[var(--surface-secondary)]`, NOT the `.surface-secondary`
            // component class: that class also sets `border-radius:
            // var(--radius-control)`, which is defined after Tailwind's
            // utilities and therefore BEATS a `rounded-full` passed in
            // `className` — the fallback rendered as a rounded SQUARE beside
            // circular photos. The bare colour utility has no such side effect.
            "flex items-center justify-center bg-[var(--surface-secondary)] text-xs font-bold text-themed-muted",
            className,
            fallbackClassName,
          )}
        >
          {fallback ?? avatarInitial(name)}
        </span>
      }
    />
  );
}
