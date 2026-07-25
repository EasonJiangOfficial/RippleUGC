import React from "react";
import { cn } from "@/lib/utils";

/**
 * The small uppercase pill used to tag a row with a derived attribute.
 *
 * Extracted verbatim from the admin Manage tab, where the user rows carried
 * three hand-rolled inline `<span>`s (Community / Brand / Staff) with the same
 * class string repeated each time. The consolidated creators hub needed the
 * SAME treatment on creator rows, so rather than write a second chip the
 * original markup became this component and the Manage tab now renders it too
 * — one chip, two surfaces.
 *
 * NOT the same thing as `components/ui/Badge.tsx`, which is a larger bordered
 * `text-xs` badge used for status callouts. This one is the dense
 * `text-[10px]` inline tag that sits INSIDE a row next to a name.
 */
export type AffiliationTone =
  | "deep"
  | "accent"
  | "warn"
  | "danger"
  | "neutral";

/**
 * Tone → classes. The first three values are the Manage tab's original three
 * pill colours, unchanged, so that surface looks byte-identical after the
 * extraction: `deep` was Community, `accent` was Brand, `warn` was Staff.
 */
const TONES: Record<AffiliationTone, string> = {
  deep: "bg-blue-700/15 text-blue-700 dark:text-blue-300",
  accent: "bg-blue-500/15 text-blue-600 dark:text-blue-300",
  warn: "bg-amber-500/15 text-amber-600 dark:text-amber-300",
  danger: "bg-red-500/15 text-red-600 dark:text-red-300",
  neutral: "bg-zinc-500/15 text-themed-muted",
};

export interface AffiliationTagProps
  extends React.HTMLAttributes<HTMLSpanElement> {
  tone?: AffiliationTone;
}

export function AffiliationTag({
  tone = "deep",
  className,
  children,
  ...props
}: AffiliationTagProps) {
  return (
    <span
      className={cn(
        "shrink-0 px-1.5 py-0.5 rounded-full text-[10px] font-medium uppercase tracking-wide",
        TONES[tone],
        className,
      )}
      {...props}
    >
      {children}
    </span>
  );
}
