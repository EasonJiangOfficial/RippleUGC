"use client";

import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

/** Accent identity for an Inspiration section — drives the eyebrow + icon tint. */
export type SectionAccent = "orange" | "blue" | "amber" | "violet";

const ACCENT: Record<
  SectionAccent,
  { text: string; iconBg: string; icon: string; dot: string }
> = {
  orange: {
    text: "text-orange-600 dark:text-orange-400",
    iconBg: "bg-orange-500/10",
    icon: "text-orange-500 dark:text-orange-400",
    dot: "bg-orange-500",
  },
  blue: {
    text: "text-blue-600 dark:text-blue-400",
    iconBg: "bg-blue-500/10",
    icon: "text-blue-600 dark:text-blue-400",
    dot: "bg-blue-500",
  },
  amber: {
    text: "text-amber-600 dark:text-amber-400",
    iconBg: "bg-amber-500/10",
    icon: "text-amber-500 dark:text-amber-400",
    dot: "bg-amber-500",
  },
  violet: {
    text: "text-violet-600 dark:text-violet-400",
    iconBg: "bg-violet-500/10",
    icon: "text-violet-600 dark:text-violet-400",
    dot: "bg-violet-500",
  },
};

interface SectionHeaderProps {
  /** Short uppercase eyebrow label, e.g. "Live feed". */
  eyebrow: string;
  /** Section title. Wrap one word in <em> for the display-font emphasis. */
  title: React.ReactNode;
  /** One-line supporting copy. */
  description: string;
  icon: LucideIcon;
  accent: SectionAccent;
  /** Optional content rendered on the right (counts, refresh, etc.). */
  meta?: React.ReactNode;
}

/**
 * Unified section header for the Inspiration page. Gives every section a
 * distinct identity via an accent-colored eyebrow + tinted icon chip while
 * keeping the title/description rhythm consistent.
 */
export function SectionHeader({
  eyebrow,
  title,
  description,
  icon: Icon,
  accent,
  meta,
}: SectionHeaderProps) {
  const a = ACCENT[accent];
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="flex items-start gap-3.5 min-w-0">
        <span
          className={cn(
            "mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl",
            a.iconBg,
          )}
        >
          <Icon className={cn("h-5 w-5", a.icon)} aria-hidden />
        </span>
        <div className="min-w-0 space-y-1">
          <p
            className={cn(
              "flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.14em]",
              a.text,
            )}
          >
            <span className={cn("h-1.5 w-1.5 rounded-full", a.dot)} aria-hidden />
            {eyebrow}
          </p>
          <h2 className="text-xl font-semibold leading-tight text-themed [&_em]:font-display [&_em]:italic [&_em]:font-normal [&_em]:text-[1.08em]">
            {title}
          </h2>
          <p className="text-sm leading-relaxed text-themed-muted max-w-xl">
            {description}
          </p>
        </div>
      </div>
      {meta && <div className="shrink-0">{meta}</div>}
    </div>
  );
}
