"use client";

import React from "react";
import { cn } from "@/lib/utils";
import { motion, HTMLMotionProps } from "framer-motion";
import { useImpersonation } from "@/components/ImpersonationBanner";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { usePostingPaused } from "@/components/PostingPausedGate";
import { POSTING_PAUSED_MESSAGE } from "@/lib/posting/maintenance";

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "primary" | "secondary" | "ghost" | "danger";
  size?: "sm" | "md" | "lg" | "icon";
  isLoading?: boolean;
  /** Opt out only for controls that are explicitly safe in read-only view. */
  allowDuringImpersonation?: boolean;
  /**
   * Opt IN for a control that commits a post to publication (schedule, post
   * now, approve, retry a target). While `POSTING_PAUSED=true` the button is
   * really disabled, carries `aria-disabled` and explains itself, instead of
   * letting the creator click into a 503. Planning controls must NOT set it:
   * the server still accepts every planning write while posting is paused.
   * Pair it with `<PostingPausedNote />` so the reason is visible, not just a
   * tooltip. See components/PostingPausedGate.tsx.
   */
  requiresPosting?: boolean;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant = "primary", size = "md", isLoading, children, disabled, allowDuringImpersonation = false, requiresPosting = false, title, ...props }, ref) => {
    const { readOnly } = useImpersonation();
    const readOnlyDisabled = readOnly && !allowDuringImpersonation;
    // Posting maintenance mode. Fails OPEN: usePostingPaused() defaults to
    // false outside the provider, so an unwrapped tree keeps working and the
    // server 503 stays the real fence.
    const postingPaused = usePostingPaused();
    const postingDisabled = requiresPosting && postingPaused;
    const isPrimary = variant === "primary";
    const isSecondary = variant === "secondary";
    const isGhost = variant === "ghost";
    const isDanger = variant === "danger";

    // whitespace-nowrap: every size is a FIXED height (h-9/h-11/h-14), so a
    // label that wraps to two lines overflows the button (the squished
    // "Join / Brand/Community" look at narrow widths). Keep labels on one line;
    // callers that need wrapping can override via className.
    // THE contract base string (docs/design/RIPPLE-LINEAR-SPEC.md §6). 111
    // files import this button, so this one line is what the whole product
    // inherits. Three things it had to fix:
    //  - `focus:` painted a ring under the mouse cursor on every click. Focus
    //    rings are for keyboards, so it is `focus-visible:` now.
    //  - `ring-blue-500/20` was a hardcoded #3b82f6 (the blue retired in
    //    gauntlet round 3) at 20% alpha — a wash, not a ring, and invisible
    //    in dark on the filled primary. It is `ring-ring` (= --color-primary,
    //    #0a66ed) at 2px with a 1px offset: the same detached halo the
    //    sidebar nav uses. Two focus idioms in the product, not seven.
    //    The offset is 2px, not the shadcn kit's 1px: the primary variant is
    //    a BLUE fill, so a blue ring 1px away from it reads as "the button
    //    got slightly bigger". 2px of page background between the two is
    //    what makes the halo detach and is what idiom 1 specifies.
    //  - `transition-all` with no duration resolved to Tailwind's 150ms
    //    cubic-bezier default, not the 200ms `ease` the language is built on.
    const baseStyles =
      "inline-flex items-center justify-center whitespace-nowrap font-medium transition-all duration-state ease-state focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)] disabled:pointer-events-none";

    const variants = {
      // Text color comes from glass-button-primary's theme-aware
      // color rule (--color-primary-foreground) — do NOT hardcode
      // text-white here, it wins the cascade over the class and breaks
      // contrast on light/cream brand primaries (community report).
      primary: "glass-button-primary font-semibold disabled:opacity-50",
      secondary: "glass-button text-themed hover:text-themed disabled:opacity-50",
      ghost: "text-themed-muted hover:text-themed bg-themed-hover rounded-xl disabled:opacity-50",
      danger: "bg-red-500/15 hover:bg-red-500/25 text-red-500 dark:text-red-200 border border-red-500/30 rounded-xl disabled:opacity-50",
    };

    const sizes = {
      sm: "h-9 px-4 text-sm",
      md: "h-11 px-6 text-base",
      lg: "h-14 px-8 text-lg",
      icon: "h-11 w-11",
    };

    return (
      <button
        ref={ref}
        className={cn(
          baseStyles,
          variants[variant],
          sizes[size],
          // A disabled control nobody can read is a different bug, and
          // fading is exactly how that happens: the primary variant is white
          // on blue, so ANY opacity drop washes the label toward the page
          // background. Verified unreadable at 70% in the visual harness.
          // So do not fade at all. Swap in a flat neutral plate with a
          // deliberately legible label, which reads as unavailable without
          // going invisible, and holds up in both themes. `!` is needed
          // because glass-button-primary sets its colours from a stylesheet
          // rule that outranks a plain utility class.
          postingDisabled &&
            "!opacity-100 !bg-neutral-200 !text-neutral-600 !border-transparent !shadow-none dark:!bg-neutral-700 dark:!text-neutral-300",
          className,
        )}
        disabled={disabled || isLoading || readOnlyDisabled || postingDisabled}
        // Redundant with the native `disabled` for a mouse, but it is what
        // carries the state to a screen reader consistently across the
        // non-button elements this pattern also covers.
        aria-disabled={postingDisabled ? true : undefined}
        data-posting-paused={postingDisabled ? "true" : undefined}
        title={
          readOnlyDisabled
            ? "Disabled while viewing as a member"
            : postingDisabled
              ? POSTING_PAUSED_MESSAGE
              : title
        }
        {...props}
      >
        {isLoading && (
          <RippleLoader variant="inline" hideLabel color="current" label="Loading" className="mr-2" />
        )}
        {children}
      </button>
    );
  }
);

Button.displayName = "Button";
