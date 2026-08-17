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

/**
 * Palette consolidation (redesign finishing round item 3): every DECORATIVE
 * section identity is a shade of the brand blue. `amber`/`emerald` were only
 * ever used as decorative per-section labels ("Ultra managed" cards picking
 * a different color for variety, never an actual warning/success message),
 * so both now remap to blue alongside the legacy `violet`/`cyan` values.
 * `red` stays reserved as the genuine semantic-danger slot. The legacy union
 * members are kept so existing callsites compile without a rename.
 */
export type AdminSectionAccent =
  | "blue"
  | "amber"
  | "emerald"
  | "red"
  | "violet"
  | "cyan";

const ACCENT: Record<
  "blue" | "red",
  { text: string; iconBg: string; icon: string; dot: string }
> = {
  blue: {
    text: "text-[var(--link)]",
    iconBg: "bg-[color-mix(in_srgb,var(--link)_10%,transparent)]",
    icon: "text-[var(--link)]",
    dot: "bg-[var(--accent-fill)]",
  },
  red: {
    text: "text-[var(--color-danger)]",
    iconBg: "bg-[color-mix(in_srgb,var(--color-danger)_10%,transparent)]",
    icon: "text-[var(--color-danger)] dark:text-[var(--color-danger)]",
    dot: "bg-[var(--danger-fill)]",
  },
};

/** Remap any accent to its on-palette equivalent (only `red` stays distinct). */
function resolveAccent(accent: AdminSectionAccent): "blue" | "red" {
  if (accent === "red") return "red";
  return "blue";
}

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
  const a = ACCENT[resolveAccent(accent)];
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
