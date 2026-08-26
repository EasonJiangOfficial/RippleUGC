"use client";

import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * AdminSectionHeader — the title block that opens every admin section.
 *
 * RIPPLE x LINEAR redesign (docs/design/RIPPLE-LINEAR-SPEC.md).
 *
 * What it was: a 40px tinted colour plate holding a 20px glyph, a coloured
 * eyebrow with a coloured dot in front of it, and a title whose <em> word
 * switched to a serif display italic. Four decorative devices carrying one
 * line of text. Spec §8 asks for the opposite (nothing decorative that does
 * not carry information) and §6 reserves a chromatic fill for the one action
 * on the view, which a heading is not.
 *
 * What it is: a 14px neutral glyph, a micro uppercase eyebrow, the title at
 * the 24px heading role, the description at 13px muted. The section still
 * reads as a section; it stops competing with the controls beside it. The
 * `accent` prop stays in the signature because 13 call sites pass it, but
 * only `red` still changes anything, and only the eyebrow ink — a genuine
 * "this section is about failures" signal, not decoration.
 */

export type AdminSectionAccent =
  | "blue"
  | "amber"
  | "emerald"
  | "red"
  | "violet"
  | "cyan";

interface AdminSectionHeaderProps {
  eyebrow: string;
  /** Section title. `<em>` inside it is emphasis, not a second typeface. */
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
  const danger = accent === "red";
  return (
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div className="min-w-0 space-y-1.5">
        <p
          className={cn(
            "text-micro flex items-center gap-1.5 uppercase",
            danger ? "text-[var(--color-danger)]" : "text-themed-dim",
          )}
        >
          <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden />
          {eyebrow}
        </p>
        <h2 className="text-heading-3 text-themed [&_em]:font-medium [&_em]:not-italic">
          {title}
        </h2>
        {description && (
          <p className="text-caption max-w-2xl leading-[1.5] text-themed-muted">
            {description}
          </p>
        )}
      </div>
      {meta && <div className="shrink-0">{meta}</div>}
    </div>
  );
}
