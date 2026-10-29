"use client";

/**
 * EmptyState — the display surface (Ripple V2.1 · Signal · Grid · Klein).
 *
 * Promoted from `components/inspiration/EmptyState` (it was already generic,
 * with five cross-section importers). No re-export shim was left behind — the
 * old path is gone and every importer now points here.
 *
 * The spec makes the empty state the ONE poster moment in the workspace:
 * "display surface — #0C1428 fill + graticule + the signal trace as a readout
 * band along the bottom + display-2 headline + one Klein primary (with the
 * lifted border — Klein fill is 1.71:1 against the display fill, so the border
 * defines the shape)". That is what this renders, and it is why decoration is
 * legal here and nowhere else in working UI.
 *
 * Two rules it has to obey, both audited by e2e/visual/design-language-audit.mjs:
 *
 *   1. Sub-display text never sits on the graticule unshielded. The headline is
 *      display-2 (≥34px computed, above the 32px display floor) so it may sit on
 *      the grid; the description gets a `.shield` plate (opaque `--loud` inside
 *      `.surface-display`) and the CTA's own fill shields its label.
 *   2. Motion is an event, never an ambience. The trace is a STATIC polyline —
 *      a diagram, not a loop. The old `pulsing` prop (a framer-motion
 *      `repeat: Infinity` glow, one call site) is retired with the framer
 *      dependency it needed.
 *
 * The trace colour is `var(--loud-link)`, not `var(--link)`: the display fill
 * is the SAME in both themes ("an instrument screen does not change with the
 * room lights"), and Day's `--link` (#0B62C4) measures 3.10:1 on it —
 * invisible. `--loud-link` is the lifted Klein in BOTH themes, 6.69:1 there.
 * It used to be a `#7C96FF` literal in this file and six others; the token in
 * app/globals.css is now the single place that value lives.
 */

import type { ComponentType, SVGProps } from "react";
import Link from "next/link";
import { cn } from "@/lib/utils";

/**
 * The motif: one impulse at the centre, a wave train whose amplitude decays
 * exponentially to both sides. Same parameters as the specimen's readout band
 * (`app/review/harness/design-language`). Evaluated once at module load — it
 * is a constant, not per-render work.
 */
function wavePoints(w: number, h: number, amp: number, lambda: number, tau: number): string {
  const cx = w / 2;
  const cy = h / 2;
  const pts: string[] = [];
  for (let x = 0; x <= w; x += 4) {
    const d = x - cx;
    const y = cy - amp * Math.exp(-Math.abs(d) / tau) * Math.cos((2 * Math.PI * d) / lambda);
    pts.push(`${x},${y.toFixed(2)}`);
  }
  return pts.join(" ");
}

const TRACE_W = 800;
const TRACE_H = 120;
const TRACE_POINTS = wavePoints(TRACE_W, TRACE_H, 38, 56, 170);

export interface EmptyStateProps {
  /** Lucide (or any) icon component, above the headline. */
  icon?: ComponentType<SVGProps<SVGSVGElement>>;
  title: string;
  /** Body copy under the headline. Omitted: the headline stands alone. */
  description?: string;
  /** Optional CTA — the one Klein primary this surface is allowed. */
  action?: { label: string; href: string };
  className?: string;
}

export function EmptyState({
  icon: Icon,
  title,
  description,
  action,
  className,
}: EmptyStateProps) {
  return (
    <div
      className={cn(
        "surface-display graticule relative overflow-hidden",
        "border border-[var(--loud-hairline)] px-6 pb-28 pt-14 text-center",
        className,
      )}
    >
      {/* The readout band. It runs along the bottom of the panel and never
          behind the copy, so nothing has to cut it. */}
      <svg
        viewBox={`0 0 ${TRACE_W} ${TRACE_H}`}
        preserveAspectRatio="none"
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 bottom-0 h-[100px] w-full opacity-70"
      >
        <line
          x1={0}
          y1={TRACE_H / 2}
          x2={TRACE_W}
          y2={TRACE_H / 2}
          stroke="var(--loud-hairline)"
          strokeWidth={1}
          vectorEffect="non-scaling-stroke"
        />
        <polyline
          points={TRACE_POINTS}
          fill="none"
          stroke="var(--loud-link)"
          strokeWidth={1.5}
          vectorEffect="non-scaling-stroke"
        />
      </svg>

      <div className="relative mx-auto flex max-w-md flex-col items-center">
        {Icon && (
          <Icon className="mb-5 h-6 w-6 text-[var(--loud-muted)]" aria-hidden="true" />
        )}
        <h3 className="text-display-2 text-[var(--loud-text)]">{title}</h3>
        {/* .shield — an opaque plate in the surface's own fill, so the grid
            never runs beneath body copy. */}
        {description && (
          <p className="shield mt-4 px-3 py-2 text-body text-[var(--loud-muted)]">
            {description}
          </p>
        )}
        {action && (
          <Link
            href={action.href}
            className={cn(
              "mt-7 inline-flex h-9 items-center justify-center px-4",
              "border border-[var(--loud-border)] bg-[var(--accent-fill)]",
              // `text-control` (12px), not `text-body-sm` (13px): this Link
              // IS a button — h-9 px-4 is `Button`'s `md` geometry — and a
              // control takes the control step.
              "text-control font-medium text-[var(--accent-fill-label)]",
              "transition-colors duration-state ease-state hover:border-[var(--loud-link)]",
              "focus-visible:outline-[var(--loud-link)]",
            )}
          >
            {action.label}
          </Link>
        )}
      </div>
    </div>
  );
}
