"use client";

/**
 * StatCard — the one metric tile (Ripple V2.1 · Signal · Grid · Klein).
 *
 * Generalised from `components/workspace/dashboard/WorkspaceOverviewTiles`
 * after reading the three other hand-rolled implementations it has to
 * replace, so the prop set is the union of what those four callers actually
 * pass — nothing speculative:
 *
 *   • workspace/dashboard/WorkspaceOverviewTiles — icon LEFT of a label/value
 *     pair, inside an already-framed divided strip → `layout="row"` + `bare`,
 *     plus a `loading` skeleton.
 *   • app/admin/components/AdminUI — micro-caps label with the icon opposite,
 *     the figure set large → the default `layout="stack"`. (Its
 *     `suffix` prop has ZERO call sites repo-wide and is not carried over;
 *     `value` takes a ReactNode, which covers it if it ever comes back.)
 *   • app/(dashboard)/referrals — same stack, plus a secondary line → `sub`.
 *   • app/communities/[id] — `layout="row"` with a status-tinted icon → `tone`.
 *
 * No caller is migrated by this unit (plan Wave 0: primitives ship first,
 * adoption is Waves 3–6).
 *
 * V2.1 notes: flat card, hairline border, radius 0 (global `--radius`), the
 * figure always Inter + tabular numerals (never mono). `tone` tints ONLY the icon and only with real
 * status meaning — a grid of these stays quiet, and Klein is not spent on
 * decoration. The loading placeholder is deliberately STATIC: motion is an
 * event, never an ambience, and `animate-pulse` is an infinite loop the
 * design-language audit fails on.
 */

import type { ComponentType, ReactNode, SVGProps } from "react";
import { cn } from "@/lib/utils";

export type StatTone = "neutral" | "accent" | "ok" | "warn" | "danger";

const TONE_CLASS: Record<StatTone, string> = {
  neutral: "text-themed-dim",
  accent: "text-[var(--color-primary)]",
  ok: "text-[var(--color-success)]",
  warn: "text-[var(--color-warning)]",
  danger: "text-[var(--color-danger)]",
};

/** Icon tint for a tone. Unknown/absent tone falls back to neutral ink. */
export function statToneClass(tone?: StatTone): string {
  return (tone && TONE_CLASS[tone]) || TONE_CLASS.neutral;
}

export interface StatCardProps {
  label: string;
  value: ReactNode;
  /** Lucide (or any) icon component. Optional — a bare figure is legal. */
  icon?: ComponentType<SVGProps<SVGSVGElement>>;
  /** Secondary line under the figure, e.g. "Ready to withdraw". */
  sub?: string;
  /** Status tint for the icon. Default neutral. */
  tone?: StatTone;
  /** "stack" (default) = label over a large figure. "row" = icon beside a compact pair. */
  layout?: "stack" | "row";
  /** Drop the card frame — for tiles inside an already-framed divided strip. */
  bare?: boolean;
  loading?: boolean;
  className?: string;
}

const LABEL_CLASS = "text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted";

export function StatCard({
  label,
  value,
  icon: Icon,
  sub,
  tone,
  layout = "stack",
  bare = false,
  loading = false,
  className,
}: StatCardProps) {
  const frame = cn(
    // `bare` still drops the standalone card frame (a strip-of-tiles caller
    // owns the outer border), but needs its OWN opaque fill: the strip draws
    // its dividers as a hairline background behind gap-separated cells, which
    // only reads as a divider if each cell is opaque over it.
    bare ? "bg-[var(--surface)] p-4" : "border border-[var(--hairline)] bg-[var(--surface)] p-5",
    className,
  );

  if (loading) {
    return (
      <div className={frame} aria-busy="true" aria-label={label}>
        <div className="h-3 w-16 bg-[var(--surface-secondary)]" />
        <div className={cn("w-20 bg-[var(--surface-secondary)]", layout === "row" ? "mt-2 h-5" : "mt-3 h-7")} />
      </div>
    );
  }

  if (layout === "row") {
    return (
      <div className={cn(frame, "flex items-center gap-3")}>
        {Icon && <Icon className={cn("h-4 w-4 shrink-0", statToneClass(tone))} aria-hidden="true" />}
        <div className="min-w-0">
          {/* Wrap, never truncate — a long label like "Completed this week"
              stays fully legible at every width. */}
          <p className={LABEL_CLASS}>{label}</p>
          <p className="mt-1 text-[20px] font-semibold leading-none tabular-nums text-themed">
            {value}
          </p>
          {sub && <p className="mt-1 text-body-sm text-themed-muted">{sub}</p>}
        </div>
      </div>
    );
  }

  return (
    <div className={frame}>
      <div className="flex items-start justify-between gap-3">
        <span className={LABEL_CLASS}>{label}</span>
        {Icon && <Icon className={cn("h-4 w-4 shrink-0", statToneClass(tone))} aria-hidden="true" />}
      </div>
      <p className="mt-3 text-[28px] font-semibold leading-none tabular-nums tracking-tight text-themed">
        {value}
      </p>
      {sub && <p className="mt-2 text-body-sm text-themed-muted">{sub}</p>}
    </div>
  );
}
