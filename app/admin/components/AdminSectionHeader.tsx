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
 * ever used as decorative per-section labels ("Managed creators" cards picking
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

/**
 * V2.1: the whole identity is ONE ink. There is no icon chip and no tinted
 * plate any more — an eyebrow can be Klein (the section is ordinary) or crimson
 * (the section is genuinely dangerous), and that is the entire scale.
 */
const ACCENT: Record<"blue" | "red", string> = {
  blue: "text-[var(--color-primary)]",
  red: "text-[var(--color-danger)]",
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
  const ink = ACCENT[resolveAccent(accent)];
  return (
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div className="min-w-0">
        <p className={cn("flex items-center gap-1.5 font-mono text-micro uppercase", ink)}>
          <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden />
          {eyebrow}
        </p>
        {/* <em> used to buy a serif-italic word. That face is on the V2 kill
            list, so emphasis is neutralised here rather than at 40 call
            sites — the title reads as one line of type. */}
        <h2 className="mt-1.5 text-heading-3 text-themed [&_em]:font-normal [&_em]:not-italic">
          {title}
        </h2>
        {description && (
          <p className="mt-1 max-w-2xl text-body-sm text-themed-muted">
            {description}
          </p>
        )}
      </div>
      {meta && <div className="shrink-0">{meta}</div>}
    </div>
  );
}
