"use client";

import React from "react";
import { cn } from "@/lib/utils";

/**
 * Toggle — the canonical on/off switch for the entire app.
 *
 * IMPORTANT: Do NOT create new toggle implementations. If you need different
 * styling, extend this component with a new `tone` or `size` variant instead.
 * See `docs/COMPONENT_GUIDELINES.md` for the design principle.
 *
 * Why this exists: the codebase used to have 4+ subtly-different toggle
 * implementations (pricing pages, landing page, admin primitives,
 * portfolio-builder). Several rendered the thumb misaligned or overflowing
 * the track because of inconsistent absolute/inline-flex layouts.
 *
 * Geometry (do not change without updating all consumers):
 *   - Track:  inline-flex items-center, h-6 w-11 (24x44px), rounded-full
 *   - Thumb:  inline-block, h-5 w-5 (20x20px), rounded-full
 *   - Off:    translate-x-[2px]    -> thumb spans [2px,  22px] of track
 *   - On:     translate-x-[22px]   -> thumb spans [22px, 42px] of track
 *   - Result: symmetric 2px gutter on both sides, vertically centered.
 *
 * `items-center` on the flex track centers the thumb vertically without
 * needing absolute positioning, which was the root cause of the
 * "knob extends past pill edge" bug in older implementations.
 */

export type ToggleTone = "emerald" | "blue" | "danger" | "amber";
export type ToggleSize = "sm" | "md";

/**
 * Geometry per size — track + thumb dimensions and translate values are
 * pre-computed so the thumb never overflows the track and is always vertically
 * centered (we rely on `inline-flex items-center` rather than absolute
 * positioning, which was the root cause of older overflow bugs).
 *
 *   md (default, app standard): 24×44 track, 20×20 thumb, slides 2px → 22px
 *   sm  (compact, inline use): 20×36 track, 16×16 thumb, slides 2px → 18px
 */
const SIZE_TRACK: Record<ToggleSize, string> = {
  md: "h-6 w-11", // 24x44
  sm: "h-5 w-9", // 20x36
};

const SIZE_THUMB: Record<ToggleSize, string> = {
  md: "h-5 w-5",
  sm: "h-4 w-4",
};

const SIZE_OFF: Record<ToggleSize, string> = {
  md: "translate-x-[2px]",
  sm: "translate-x-[2px]",
};

const SIZE_ON: Record<ToggleSize, string> = {
  md: "translate-x-[22px]", // 44 - 20 - 2 = 22
  sm: "translate-x-[18px]", // 36 - 16 - 2 = 18
};

export interface ToggleProps {
  /** Current on/off state. */
  checked: boolean;
  /** Called with the next state when the user toggles. */
  onChange: (next: boolean) => void;
  /** Accessible label. Required for screen readers; ignored when `label` is set. */
  ariaLabel?: string;
  /** Optional visible label shown beside the toggle. */
  label?: string;
  /** Optional descriptive text shown under the label. */
  description?: string;
  /** Tone for the "on" state. Defaults to blue (matches pricing pages). */
  tone?: ToggleTone;
  /** Size variant. Defaults to `md` (24x44 track). Use `sm` for compact rows. */
  size?: ToggleSize;
  /** Disables interaction and dims the control. */
  disabled?: boolean;
  /** Additional classes on the outer wrapper (label or span). */
  className?: string;
  /** Additional classes on the switch button itself. */
  switchClassName?: string;
  /** Optional id for the underlying button. */
  id?: string;
  /** Optional test id for the underlying button (Playwright/Vitest). */
  testId?: string;
}

/**
 * ⚠️ SOLID track fills, deliberately NOT converted to the semantic tokens
 * while Toast/Badge/AffiliationTag were.
 *
 * Those three colour TEXT and low-alpha tints, where a theme-flipping token is
 * strictly better. A toggle track is a solid fill carrying a WHITE KNOB, so the
 * contrast that matters is knob-against-track. `--color-success` is #077453 in
 * Day but #3FCFA4 in Night — a white knob on the Night value is a contrast
 * failure, so swapping the literal for the token would trade a palette
 * inconsistency for an accessibility regression in one theme.
 *
 * Converting these needs a knob colour that flips with the track (or a
 * dedicated on-fill token pair). That is a spec decision, not a rename — the
 * same reason the sweep left every other solid `bg-` fill alone.
 */
const TONE_BG: Record<ToggleTone, string> = {
  emerald: "bg-emerald-500",
  blue: "bg-blue-600",
  danger: "bg-red-500",
  amber: "bg-amber-500",
};

export function Toggle({
  checked,
  onChange,
  ariaLabel,
  label,
  description,
  tone = "blue",
  size = "md",
  disabled,
  className,
  switchClassName,
  id,
  testId,
}: ToggleProps) {
  const handleToggle = () => {
    if (disabled) return;
    onChange(!checked);
  };

  // `aria-describedby` only fires when there's a description AND we have an
  // id to anchor it to. We synthesise an id from `id || testId` so we don't
  // collide if the caller mounts multiple toggles on the page.
  const descId = description ? `${id ?? testId ?? "toggle"}-desc` : undefined;

  const switchEl = (
    <button
      id={id}
      data-testid={testId}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={!label ? ariaLabel : undefined}
      aria-describedby={descId}
      disabled={disabled}
      onClick={handleToggle}
      className={cn(
        "relative inline-flex items-center shrink-0 cursor-pointer rounded-full transition-colors duration-200",
        SIZE_TRACK[size],
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/60 focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)]",
        checked
          ? TONE_BG[tone]
          : "bg-black/15 dark:bg-white/15 ring-1 ring-[var(--glass-border)]",
        disabled && "cursor-not-allowed opacity-50",
        switchClassName,
      )}
    >
      <span
        aria-hidden
        className={cn(
          "pointer-events-none inline-block rounded-full bg-white shadow-sm ring-0 transition-transform duration-200",
          SIZE_THUMB[size],
          checked ? SIZE_ON[size] : SIZE_OFF[size],
        )}
      />
    </button>
  );

  if (!label && !description) {
    return <span className={className}>{switchEl}</span>;
  }

  // When label is set we render a <label> wrapper so click-anywhere-in-row
  // toggles the switch (matches the original <label><input> pattern this
  // component replaced). When only description is set, we use a non-label
  // <div> so clicking the description text does NOT toggle — that matches
  // the SettingsSection.tsx hint behaviour the canonical Toggle replaced.
  const Wrapper: "label" | "div" = label ? "label" : "div";

  return (
    <Wrapper
      className={cn(
        "flex min-w-0 items-start gap-3 rounded-xl p-2 -mx-2 transition-colors",
        label
          ? "cursor-pointer hover:bg-[var(--surface-hover)]"
          : "",
        disabled && "cursor-not-allowed opacity-50 hover:bg-transparent",
        className,
      )}
    >
      {switchEl}
      <div className="min-w-0">
        {label && (
          <p className="text-sm font-medium text-themed">{label}</p>
        )}
        {description && (
          <p id={descId} className="mt-0.5 text-xs text-themed-muted">
            {description}
          </p>
        )}
      </div>
    </Wrapper>
  );
}
