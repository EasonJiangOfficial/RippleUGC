"use client";

/**
 * VIGNETTE CHROME — the handful of shapes all six feature-card vignettes share.
 *
 * ═══ WHAT A "VIGNETTE" IS HERE, AND WHY IT IS NOT A SCREENSHOT ═════════════
 * Ramp's feature cards each hold a miniature of their own product UI — a
 * transaction table, a browser window with an invoice in it, a chat bubble —
 * oversized and CROPPED by the card, so it reads as a real screen you are
 * looking at a corner of. Owner: *"I like the visual style of the animations
 * and imagery going on in these cards copy it, take screenshots of ripple or
 * generate these and match the style"*.
 *
 * These are built in the DOM rather than shipped as PNGs, for three reasons
 * that all bit somewhere else in this repo first:
 *
 *   1. THEY HAVE TO MOVE. A screenshot cannot type a reply, draw a sparkline,
 *      or drop a post into a slot, and the brief asks for all three.
 *   2. THEY HAVE TO RE-THEME. A raster of a light screen is a light screen
 *      forever. These spend the same hexes the app spends and can follow it.
 *   3. THEY HAVE TO STAY TRUE. A PNG of the planner is stale the first time
 *      the planner changes; a DOM miniature is a few lines to correct, and it
 *      is the same few lines a reviewer can diff against the real screen.
 *
 * Every proportion below was measured off a real screen captured from the dev
 * server on this branch (`/review/harness/finances-earnings-calendar`,
 * `/review/harness/drive-autopost-rail`, `/review/harness/ripple-agent-full`),
 * not invented: the calendar's tinted paid day, its hairline day cells and its
 * green figure; the Drive rail's one-line promise; the agent's dark circular
 * trigger.
 *
 * ⚠️ COLOURS ARE LITERALS HERE, ON PURPOSE, AND THIS IS NOT PALETTE DRIFT.
 * `__tests__/design/no-hardcoded-palette.test.ts` bans raw Tailwind palette
 * CLASSES (`bg-blue-600`, `text-white`) because they cannot follow the theme
 * token flip. These values are not that: a vignette is a PICTURE OF A SCREEN,
 * the same way `HeroRivers` paints `bg-[#020a1a]` and `CheckerFlip` paints
 * `#002FA7`. It must keep depicting the light product screen even when the
 * page around it is dark, exactly as a screenshot of it would — so they are
 * frozen deliberately, in one place, with names.
 *
 * ⛔ NO TEXT IN THESE FILES IS USER COPY, and the `i18n-exempt` markers say so
 * per site. Digits, currency, weekday initials and simulated handles are the
 * `WORDLESS` class that `editor-surface-is-translated` already skips; the few
 * real words (`Scheduled`, `Trending`) are annotated where they stand.
 */

import type { CSSProperties, ReactNode } from "react";

/**
 * The frozen picture palette. Mirrors the light-theme values in
 * `app/globals.css` at the moment of writing so the miniatures look like the
 * product and not like a generic mock.
 */
export const VP = {
  /** --foreground */
  ink: "#08090a",
  /** --glass-text-muted */
  muted: "#6a6866",
  /** --glass-text-dim */
  dim: "#96948f",
  /** --glass-border */
  hairline: "rgba(9, 9, 11, 0.10)",
  /** --border-strong */
  hairlineStrong: "rgba(9, 9, 11, 0.16)",
  /** --surface-secondary */
  paper: "#ffffff",
  /** --background */
  canvas: "#f7f7f5",
  /** --color-primary */
  primary: "#0a66ed",
  /** --landing-blue, International Klein Blue */
  klein: "#002FA7",
  /** --color-success, and the tint the earnings calendar paints a paid day */
  success: "#136c33",
  successTint: "#dcefe4",
  /** --accent-marigold */
  marigold: "#ffb110",
} as const;

/**
 * The macOS-style window the Ramp cards use to say "this is a screen".
 * Deliberately CLIPS its children: every vignette is drawn larger than the
 * frame it sits in, which is the crop that makes a miniature read as a
 * fragment of something real rather than a tiny complete diagram.
 */
export function MiniWindow({
  children,
  className = "",
  style,
  label,
}: {
  children: ReactNode;
  className?: string;
  style?: CSSProperties;
  /** Optional title-bar text. Never user copy — a simulated screen name. */
  label?: string;
}) {
  return (
    <div
      className={`overflow-hidden rounded-control ${className}`}
      style={{
        background: VP.paper,
        border: `1px solid ${VP.hairline}`,
        boxShadow: "0 12px 28px -18px rgba(9, 9, 11, 0.28)",
        ...style,
      }}
    >
      <div
        className="flex items-center gap-1.5 px-3 py-2"
        style={{ borderBottom: `1px solid ${VP.hairline}` }}
      >
        {[0, 1, 2].map((i) => (
          <span
            key={i}
            className="block h-1.5 w-1.5 rounded-full"
            style={{ background: "rgba(9, 9, 11, 0.16)" }}
          />
        ))}
        {label ? (
          // i18n-exempt: a simulated screen name inside a picture of the product
          <span
            className="ms-1.5 truncate text-[9px] font-medium"
            style={{ color: VP.dim }}
          >
            {label}
          </span>
        ) : null}
      </div>
      {children}
    </div>
  );
}

/** The small tinted status pill the product uses for a scheduled/paid state. */
export function MiniPill({
  children,
  tint,
  ink,
  className = "",
}: {
  children: ReactNode;
  tint: string;
  ink: string;
  className?: string;
}) {
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full px-2 py-[3px] text-[9px] font-semibold leading-none ${className}`}
      style={{ background: tint, color: ink }}
    >
      {children}
    </span>
  );
}

/**
 * A stand-in for a person. The real app renders an initial on a tinted disc
 * when a creator has no avatar (`components/ui/Avatar`), which is exactly what
 * a miniature wants: no image request, no 404, no layout shift.
 */
export function MiniAvatar({
  seed,
  size = 16,
}: {
  /** One character. i18n-exempt at every call site: a simulated initial. */
  seed: string;
  size?: number;
}) {
  const tints = ["#dbe7fb", "#e6e0f8", "#dcefe4", "#fdeacb", "#f9dbdb"];
  const tint = tints[seed.charCodeAt(0) % tints.length];
  return (
    <span
      className="inline-flex shrink-0 items-center justify-center rounded-full font-semibold"
      style={{
        width: size,
        height: size,
        background: tint,
        color: VP.ink,
        fontSize: size * 0.5,
      }}
    >
      {seed}
    </span>
  );
}

/** A grey bar standing in for a line of text too small to actually set. */
export function MiniBar({
  w,
  h = 5,
  tone = 0.1,
  className = "",
}: {
  w: number | string;
  h?: number;
  /** Alpha of the ink. Higher reads as a heading, lower as body. */
  tone?: number;
  className?: string;
}) {
  return (
    <span
      className={`block rounded-full ${className}`}
      style={{
        width: typeof w === "number" ? `${w}px` : w,
        height: h,
        background: `rgba(9, 9, 11, ${tone})`,
      }}
    />
  );
}

/**
 * The base transition for every looping vignette: slow, gentle, and long
 * enough between repeats that a visitor who is READING the card is not being
 * pulled back to the picture every second.
 */
export const LOOP = {
  duration: 1.1,
  repeat: Infinity,
  repeatDelay: 2.6,
  ease: [0.22, 1, 0.36, 1] as const,
};
