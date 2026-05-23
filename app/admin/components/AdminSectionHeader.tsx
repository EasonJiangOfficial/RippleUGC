"use client";

import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * AdminSectionHeader — admin-page equivalent of the Inspiration
 * `SectionHeader`. Gives each section a distinct identity via an
 * accent-colored eyebrow + tinted icon chip while keeping the
 * title / description rhythm consistent across every admin tab.
 *
 * See docs/DESIGN_SYSTEM.md → "Section Header Pattern".
 */

export type AdminSectionAccent =
  | "blue"
  | "amber"
  | "emerald"
  | "violet"
  | "red"
  | "cyan";

const ACCENT: Record<
  AdminSectionAccent,
  { text: string; iconBg: string; icon: string; dot: string }
> = {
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
  emerald: {
    text: "text-emerald-600 dark:text-emerald-400",
    iconBg: "bg-emerald-500/10",
    icon: "text-emerald-600 dark:text-emerald-400",
    dot: "bg-emerald-500",
  },
  violet: {
    text: "text-violet-600 dark:text-violet-400",
    iconBg: "bg-violet-500/10",
    icon: "text-violet-600 dark:text-violet-400",
    dot: "bg-violet-500",
  },
  red: {
    text: "text-red-600 dark:text-red-400",
    iconBg: "bg-red-500/10",
    icon: "text-red-500 dark:text-red-400",
    dot: "bg-red-500",
  },
  cyan: {
    text: "text-cyan-600 dark:text-cyan-400",
    iconBg: "bg-cyan-500/10",
    icon: "text-cyan-600 dark:text-cyan-400",
    dot: "bg-cyan-500",
  },
};

interface AdminSectionHeaderProps {
  eyebrow: string;
  /** Section title. Wrap one word in <em> for the display-font emphasis. */
  title: React.ReactNode;
  description?: string;
  icon: LucideIcon;
  accent: AdminSectionAccent;
  /** Right-aligned slot for controls (toggles, refresh, range pickers, etc). */
  meta?: React.ReactNode;
}

export function AdminSectionHeader({
  eyebrow,
  title,
  description,
  icon: Icon,
  accent,
  meta,
}: AdminSectionHeaderProps) {
  const a = ACCENT[accent];
  return (
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div className="flex min-w-0 items-start gap-3.5">
        <span
          className={cn(
            "mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl",
            a.iconBg,
          )}
          aria-hidden
        >
          <Icon className={cn("h-5 w-5", a.icon)} />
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
          {description && (
            <p className="max-w-2xl text-sm leading-relaxed text-themed-muted">
              {description}
            </p>
          )}
        </div>
      </div>
      {meta && <div className="shrink-0">{meta}</div>}
    </div>
  );
}
