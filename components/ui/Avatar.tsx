"use client";

/**
 * Avatar — image with an initials fallback (Ripple V2.1 · Signal · Grid · Klein).
 *
 * Greenfield primitive. `initials()` is re-implemented verbatim in eleven
 * places today (`workspace/dashboard/WorkspacePersonBreakdown`,
 * `workspace/AssignedPersonCard`, `editor/CreatorEditorRoster`,
 * `community/EditorProductivitySection`, six `app/**\/page.tsx` files, and
 * `marketplace/CreatorCard`); `avatarInitials` below is that helper, with the
 * one bug fixed: the copies use `name ?? email`, which keeps an EMPTY string
 * name and renders a blank plate. This uses `||`.
 *
 * V2.1: a square plate, not a circle. Radius is 0 everywhere in this language
 * and an avatar is one of the few places where the old `rounded-full` was a
 * deliberate carve-out in the token pass — the carve-out was for the ~633
 * un-owned call sites, not for the primitive that replaces them. Initials are
 * set in the mono data voice, like every other identifier in the system.
 *
 * ACCESSIBILITY: decorative by default. Every call site in the codebase puts
 * the person's name in adjacent text, so the plate is `aria-hidden` and the
 * `<img>` carries `alt=""` — labelling it would make screen readers say the
 * name twice. `title` still gives sighted users the hover tooltip.
 *
 * No caller is migrated by this unit.
 */

import { cn } from "@/lib/utils";

/**
 * 1–2 letter monogram. Two words → one initial each ("Jane Doe" → "JD");
 * otherwise the first two characters ("jane@x.com" → "JA"). Falls back to
 * `fallback` (an email or handle) when `name` is missing OR empty, and to "?"
 * when there is nothing at all to draw.
 */
export function avatarInitials(
  name?: string | null,
  fallback?: string | null,
): string {
  const base = (name?.trim() || fallback?.trim() || "").trim();
  if (!base) return "?";
  const parts = base.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return base.slice(0, 2).toUpperCase();
}

export interface AvatarProps {
  name?: string | null;
  /** Secondary identity used when `name` is empty — an email or handle. */
  fallback?: string | null;
  /** Image URL. Falls back to initials when absent or empty. */
  src?: string | null;
  /** Edge length in px. Default 36 — the spec's control height. */
  size?: number;
  className?: string;
}

export function Avatar({ name, fallback, src, size = 36, className }: AvatarProps) {
  const label = name?.trim() || fallback?.trim() || undefined;
  return (
    <span
      aria-hidden="true"
      title={label}
      className={cn(
        "inline-flex shrink-0 select-none items-center justify-center overflow-hidden",
        "border border-[var(--hairline)] bg-[var(--surface-secondary)]",
        "font-mono font-medium uppercase leading-none text-themed",
        className,
      )}
      style={{ width: size, height: size, fontSize: Math.round(size * 0.36) }}
    >
      {src ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt="" className="h-full w-full object-cover" />
      ) : (
        avatarInitials(name, fallback)
      )}
    </span>
  );
}
