"use client";

import React from "react";
import { cn } from "@/lib/utils";
import { motion, HTMLMotionProps } from "framer-motion";
import { useImpersonation } from "@/components/ImpersonationBanner";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "primary" | "secondary" | "ghost" | "danger";
  size?: "sm" | "md" | "lg" | "icon";
  isLoading?: boolean;
  /** Opt out only for controls that are explicitly safe in read-only view. */
  allowDuringImpersonation?: boolean;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant = "primary", size = "md", isLoading, children, disabled, allowDuringImpersonation = false, title, ...props }, ref) => {
    const { readOnly } = useImpersonation();
    const readOnlyDisabled = readOnly && !allowDuringImpersonation;
    const isPrimary = variant === "primary";
    const isSecondary = variant === "secondary";
    const isGhost = variant === "ghost";
    const isDanger = variant === "danger";

    // whitespace-nowrap: every size is a FIXED height (h-8/h-9/h-11), so a
    // label that wraps to two lines overflows the button (the squished
    // "Join / Brand/Community" look at narrow widths). Keep labels on one line;
    // callers that need wrapping can override via className.
    const baseStyles = "inline-flex items-center justify-center whitespace-nowrap font-medium transition-all focus:outline-none focus:ring-2 focus:ring-[color-mix(in_srgb,var(--link)_20%,transparent)] disabled:pointer-events-none";

    const variants = {
      // Text color comes from glass-button-primary's theme-aware
      // color rule (--color-primary-foreground) — do NOT hardcode
      // text-white here, it wins the cascade over the class and breaks
      // contrast on light/cream brand primaries (community report).
      primary: "glass-button-primary font-semibold disabled:opacity-50",
      secondary: "glass-button text-themed hover:text-themed disabled:opacity-50",
      ghost: "text-themed-muted hover:text-themed bg-themed-hover rounded-xl disabled:opacity-50",
      danger:
        "bg-[color-mix(in_srgb,var(--color-danger)_15%,transparent)] hover:bg-[color-mix(in_srgb,var(--color-danger)_25%,transparent)] text-[var(--color-danger)] border border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] rounded-xl disabled:opacity-50",
    };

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
     */
    const sizes = {
      sm: "h-8 px-3 text-control",
      md: "h-9 px-4 text-control",
      lg: "h-11 px-6 text-control",
      icon: "h-9 w-9 text-control",
    };

    return (
      <button
        ref={ref}
        className={cn(baseStyles, variants[variant], sizes[size], className)}
        disabled={disabled || isLoading || readOnlyDisabled}
        title={
          readOnlyDisabled
            ? "Disabled while viewing as a member"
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
