"use client";

/**
 * ONE row of the app-shell banner stack.
 *
 * RIPPLE x LINEAR redesign (docs/design/RIPPLE-LINEAR-SPEC.md). Six different
 * banners can be mounted in the shell and, before this, each drew its own box:
 * four of them were `fixed inset-x-0 top-0` with hand-picked z-indexes, so a
 * second one did not stack under the first, it hid UNDER it — and all four sat
 * ON TOP of the sidebar header and the mobile menu button. The other two were
 * in flow. Five different Tailwind palette hues between them (amber, rose,
 * indigo, teal, sky), none of them tokens, so none of them flipped with the
 * theme or with a brand colour.
 *
 * This is the single row primitive they all render now. It is IN FLOW, so the
 * shell reserves the height instead of covering the nav, and the stack reads as
 * one strip rather than six unrelated boxes.
 *
 * TWO TREATMENTS, NOT FIVE HUES
 * ─────────────────────────────
 *   `identity` — "you are not yourself right now" (act-as / view-as / preview /
 *     student view). A tinted plate so it cannot be mistaken for page chrome.
 *   `notice`   — "something needs your attention" (posting paused, reconnect).
 *     The plain card surface, with only the 2px inset edge and the icon
 *     carrying the colour, so a notice never out-shouts an identity row.
 *   `tint`     — the SAME tinted plate as `identity`, for the rare notice that
 *     is meant to be seen at a glance rather than read (the platform-degraded
 *     advisory: owner 2026-09-01 asked for a coloured background there, and on
 *     a `notice` row the only colour is a 2px edge no one notices). It is a
 *     separate name from `identity` because the row is NOT an identity row —
 *     nobody is acting as anybody — and a future reader must not conclude that
 *     it is.
 *
 * Tone is the SEMANTIC trio plus the accent (spec §2) and nothing else:
 * danger for a session that can write as someone else, warning for read-only
 * sessions and for degraded service, the accent for an actionable notice.
 *
 * The 2px inset accent edge + hairline frame is this repo's existing footer-card
 * idiom (components/layout/JoinDiscordCard.tsx), reused rather than reinvented.
 *
 * MOBILE: `collapsible` clamps a long message to two lines below `sm` with a
 * Show more toggle. The full text is always in the DOM, so assistive tech and
 * the desktop layout are never given a shortened message — only the visual
 * height is capped, which is what stops three stacked notices becoming a wall
 * on a 390px screen.
 */

import { useState } from "react";
import { X } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

export type BannerTone = "danger" | "warning" | "accent";

const TONE_TOKEN: Record<BannerTone, string> = {
  danger: "var(--color-danger)",
  warning: "var(--color-warning)",
  accent: "var(--color-primary)",
};

/**
 * A control inside a banner row: the Exit button every identity banner carries.
 * Ghost, never a second filled accent (spec §6).
 *
 * `min-h-11` below `sm` is the 44px touch target. It is a real minimum height
 * rather than a `::after` hit-area expansion because two of these controls can
 * sit ~10px apart (the More toggle beside the dismiss X): overlapping invisible
 * hit boxes would hand the seam between them to whichever came last in the DOM,
 * which is exactly the mis-tap the rule exists to prevent. On a row whose text
 * already wraps to two lines this costs no height at all.
 */
export function BannerButton({
  className,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      {...props}
      className={cn(
        "relative inline-flex shrink-0 items-center gap-1.5 rounded-md border border-themed-strong",
        "bg-[var(--surface-secondary)] px-2 py-1 text-label font-medium text-themed",
        "transition-colors duration-state ease-state hover:bg-[var(--surface-hover)]",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)]",
        "disabled:cursor-not-allowed disabled:opacity-60",
        "min-h-11 sm:min-h-0",
        className,
      )}
    />
  );
}

export function BannerRow({
  tone,
  emphasis = "notice",
  icon: Icon,
  testId,
  collapsible = false,
  centered = false,
  onDismiss,
  dismissLabel,
  action,
  children,
}: {
  tone: BannerTone;
  emphasis?: "identity" | "notice" | "tint";
  icon: LucideIcon;
  testId?: string;
  /** Clamp the message to two lines below `sm`, with a Show more toggle. */
  collapsible?: boolean;
  /** Center announcement content independently of its dismiss control. */
  centered?: boolean;
  onDismiss?: () => void;
  dismissLabel?: string;
  /** Trailing control (an Exit button, a status pill). */
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const token = TONE_TOKEN[tone];

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid={testId}
      className="shrink-0 border-b border-themed"
      style={{
        // Tailwind 3.4 compiles `bg-[var(--x)]/NN` to ZERO CSS, so alpha on a
        // token can only come from color-mix (spec §7).
        background:
          emphasis === "notice"
            ? "var(--surface)"
            : `color-mix(in srgb, ${token} 13%, var(--surface))`,
        boxShadow: `inset 2px 0 0 ${token}`,
      }}
    >
      {/* sm:pr-14 keeps the right end of every row clear of the workspace
          shell's bell, which is `fixed right-3 top-2.5 z-40 hidden lg:block`
          (components/layout/WorkspaceShell.tsx, /editor and /va) and so floats
          over whichever row is at the top of the stack. Reserved on EVERY row
          (not just the first) so the rows can appear in any combination
          without one of them sliding under it. If that bell moves, move this
          with it. AppLayout's own bell is in flow BELOW the stack
          (GlobalNotificationBell.tsx), so it needs nothing here.

          Below `sm` nothing is pinned over the rows (that bell is lg-only), so
          a phone gets the 48px back: pr-2, and the X sits at the edge.

          `centered` below `sm`: the X is absolute in the top-right corner, in
          the same column as every sibling row's X, and pr-14 keeps the text out
          from under it. py-3 puts its 44px target's centre on the first line.
          It used to sit in a 48px band of its own above the message, an empty
          strip on every phone. */}
      <div className={cn("relative mx-auto flex max-w-[1600px] items-start gap-2.5", centered ? "py-3 pl-4 pr-14 sm:px-24 sm:py-2" : "py-2 pl-4 pr-2 sm:pr-14")}>
        <div className={centered ? "flex min-w-0 flex-1 items-start justify-center gap-2.5" : "contents"}>
        <Icon
          className="mt-[3px] h-3.5 w-3.5 shrink-0"
          style={{ color: token }}
          aria-hidden="true"
        />
        <p
          /* The MESSAGE, addressable on its own. A copy guard that reads the
             whole row reads the controls too, and then a control label sitting
             flush against the last word ("...Reconnect nowMore") looks exactly
             like a copy defect. */
          data-testid={testId ? `${testId}-message` : undefined}
          className={cn(
            "min-w-0 text-caption leading-snug text-themed-body",
            // Balanced lines on a phone, where a centred message wraps to
            // three or four and would otherwise end on one orphaned word.
            centered ? "text-center max-sm:text-balance" : "flex-1",
            collapsible && !expanded && "line-clamp-2 sm:line-clamp-none",
          )}
        >
          {children}
        </p>
        </div>
        {collapsible && (
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center px-1 text-label font-medium text-[var(--link)] underline underline-offset-2 sm:hidden"
          >
            {expanded ? "Less" : "More"}
          </button>
        )}
        {action}
        {onDismiss && (
          <button
            type="button"
            onClick={onDismiss}
            aria-label={dismissLabel}
            className={cn("inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-themed-dim transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] hover:text-themed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)] sm:h-6 sm:w-6", centered && "absolute right-2 top-0 sm:right-14 sm:top-1/2 sm:-translate-y-1/2")}
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
  );
}
