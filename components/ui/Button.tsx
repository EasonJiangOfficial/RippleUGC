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

    // whitespace-nowrap: every size is a FIXED height (h-8/h-9/h-11), so a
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

    // RADIUS IS 8px ON EVERY VARIANT (docs/design/NOTION-LAYER.md "Radius":
    // buttons 8). `primary`/`secondary` already got it from `.glass-button`
    // / `.glass-button-primary` (`rounded-md`, app/globals.css); ghost and
    // danger carried `rounded-xl` = the 12px CARD radius, so one primitive
    // rendered two different corners depending on the variant. `rounded-control`
    // names the role so the next reader cannot pick the card radius by accident.
    const variants = {
      // Text color comes from glass-button-primary's theme-aware
      // color rule (--color-primary-foreground) — do NOT hardcode
      // text-white here, it wins the cascade over the class and breaks
      // contrast on light/cream brand primaries (community report).
      primary: "glass-button-primary font-semibold",
      secondary: "glass-button text-themed hover:text-themed",
      ghost: "text-themed-muted hover:text-themed bg-themed-hover rounded-control",
      danger:
        "bg-[color-mix(in_srgb,var(--color-danger)_15%,transparent)] hover:bg-[color-mix(in_srgb,var(--color-danger)_25%,transparent)] text-[var(--color-danger)] border border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] rounded-control",
    };

    /**
     * DISABLED IS A RECIPE, NOT A FADE (2026-08-14).
     *
     * Every variant used to end in `disabled:opacity-50`. One opacity on the
     * whole element multiplies the FILL and the LABEL together, so the label
     * does not dim — it disappears. Measured on /review/harness/batch-plan,
     * the disabled "Continue" (the only forward action on that screen) came out
     * at 1.43:1 in Day and 1.78:1 in Night — label against its own faded fill,
     * not against the page ground. Every other muted string on the same page
     * measures ~5.5:1, so this was the disabled state, not a theme token.
     *
     * Instead: a FLAT fill (the same faint plate `.glass-button` already uses)
     * with the muted text token at FULL opacity — 6.9:1 light, 8.0:1 dark,
     * both clear of 4.5:1 — plus a border so the control still reads as a
     * control. `disabled:pointer-events-none` in baseStyles stays; note that
     * it also suppresses `cursor-not-allowed`, which is kept below for the
     * (rare) call site that overrides pointer-events back on.
     *
     * `!` is load-bearing on primary: `.light .glass-button-primary:disabled`
     * (app/globals.css) is a 2-class selector and outranks a plain
     * `disabled:*` utility. It is applied uniformly so all four variants land
     * on one recipe; tailwind-merge still lets a caller's own `disabled:*` in
     * `className` win, important or not, because it merges by group.
     */
    const disabledStyles =
      "disabled:cursor-not-allowed disabled:!bg-[var(--surface-secondary)] disabled:!text-[var(--glass-text-muted)] disabled:!border-[var(--glass-border)]";

    /**
     * LOADING IS NOT DISABLED (2026-08-14).
     *
     * `isLoading` still rides the `disabled` ATTRIBUTE below — that is what
     * blocks the second click, from the mouse and from the keyboard alike —
     * but it must not inherit the disabled LOOK. It used to: primary
     * "Save changes" measured 1.43:1 light / 1.78:1 dark mid-save, so a user
     * who had just clicked could not tell working from broken. The live fill
     * and label stay at full contrast and `aria-busy` carries the state.
     *
     * Only primary needs an explicit override: `.glass-button-primary:disabled`
     * in globals.css greys the fill on the attribute alone. `.glass-button`
     * has no `:disabled` rule, so secondary/ghost/danger simply get no
     * disabled recipe while loading.
     */
    const loadingStyles = isPrimary
      ? "disabled:!bg-[var(--color-primary)] disabled:!text-[var(--color-primary-foreground,#ffffff)] disabled:!border-transparent"
      : "";

    /**
     * THE TYPE SCALE, NOT RAW TAILWIND (owner 2026-08-08: "I dont like the
     * sizing on desktop compared to the title and subtitle").
     *
     * These were `text-sm` / `text-base` / `text-lg` — Tailwind's DEFAULT
     * 14 / 16 / 18px. 14px is `body`; 18px is `heading-3`. So the shared
     * button primitive rendered every control in the app at BODY size or
     * larger, and a control that sits at body size competes with the content
     * it acts on. The scale is heading-3 18 > body 14 > body-sm 13 >
     * control 12 > micro 11, and `control` (tailwind.config.ts § fontSize)
     * exists for exactly this: an interactive label, one step BELOW the
     * smallest content step.
     *
     * EVERY size takes `text-control`, on purpose. Prominence on a control is
     * carried by FILL, HEIGHT and PADDING — the scale has one control step,
     * not three, and a hero CTA that shouts in 18px type is the defect, not
     * the feature. Height/padding come down WITH the type so the label is not
     * swimming in an empty box:
     *
     *   sm    h-8  (32px) px-3 — the dense action: table rows, card headers,
     *                            toolbars. 260 of the app's 330 call sites.
     *                            Five call sites already hand-patched
     *                            `size="sm"` to `h-8 px-3 text-xs`; this makes
     *                            that the primitive's own answer.
     *   md    h-9  (36px) px-4 — the default. 36px is the standard control
     *                            height already documented in
     *                            components/shadcn/button.tsx § density.
     *   lg    h-11 (44px) px-6 — the hero/submit step, and 44px is the touch
     *                            target size (same file's `touch` variant).
     *                            Two real call sites, both full-width primary
     *                            submits in PlannerSlideout.
     *   icon  h-9 w-9         — a square that must line up beside an `md`
     *                            button, so it tracks md's height.
     *
     * TOUCH FLOOR, DESKTOP UNTOUCHED. The heights above are correct on a
     * mouse and WRONG under a finger — 32px `sm` renders "Claim this job",
     * "Claim this edit" and "Done: uploaded to READY" below the 44px target
     * on a phone. `[@media(pointer:coarse)]` is the right lever precisely
     * because no desktop viewport matches it at any width, so the owner's
     * 2026-08-08 scale above is untouched. `min-height` beats `height`, so
     * `h-8` + `min-h-11` renders 44px on touch and 32px everywhere else.
     * `icon` takes the width too, or the square becomes a 36x44 rectangle.
     */
    const sizes = {
      sm: "h-8 px-3 text-control [@media(pointer:coarse)]:min-h-11",
      md: "h-9 px-4 text-control [@media(pointer:coarse)]:min-h-11",
      lg: "h-11 px-6 text-control",
      icon: "h-9 w-9 text-control [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11",
    };

    return (
      <button
        ref={ref}
        className={cn(
          baseStyles,
          variants[variant],
          sizes[size],
          // V2's disabled/loading recipe (2026-08-14) — see the two block
          // comments above. Lost in the v2/catchup merge, which took
          // production's JSX wholesale and left these two consts unused.
          isLoading ? loadingStyles : disabledStyles,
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
            /* --text-muted, NOT --text-body: the typography guard reads the
               substring `text-body` in a className as the 16px SIZE class
               `.text-body`, which a control primitive may never carry. Muted
               is the original ink tier anyway (was neutral-600/neutral-300),
               and it clears AA on the disabled plate in both themes —
               4.54:1 Day, 6.06:1 Night. */
            "!opacity-100 !bg-[var(--field-disabled-bg)] !text-[var(--text-muted)] !border-transparent !shadow-none",
          className,
        )}
        disabled={disabled || isLoading || readOnlyDisabled || postingDisabled}
        // Redundant with the native `disabled` for a mouse, but it is what
        // carries the state to a screen reader consistently across the
        // non-button elements this pattern also covers.
        aria-busy={isLoading ? true : undefined}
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
