"use client";

/**
 * Brand-side editorial primitives — the SAME visual language as the community
 * dashboard (app/community/dashboard/charts/chart-kit.tsx + TrendsSection's
 * SectionHeading), reused here so the brand dashboard/creators pages read as
 * one cohesive, elevated design system rather than a separate flat surface.
 *
 * Client-safe: imports only framer-motion/lucide + the client-safe chart-kit
 * formatters/tokens. NEVER pulls a server barrel into the browser bundle.
 */
import type { ReactNode, ComponentType } from "react";
import { motion } from "framer-motion";

// ───────────────────────────── SectionHeading ───────────────────────────

interface BrandSectionHeadingProps {
  eyebrow: string;
  title: string;
  /** Optional right-aligned control (e.g. a Refresh button). */
  action?: ReactNode;
}

/**
 * Section band header: a small uppercase kicker stacked above the title.
 *
 * RIPPLE x LINEAR redesign: the rule and the kicker were both painted in the
 * accent (the kicker in a raw Tailwind blue that never flipped with the
 * theme), which made a decorative section label louder than the page's real
 * button. Byte-identical to the Trends and Overview band headings now, so
 * every band on every org page reads as one system.
 */
export function BrandSectionHeading({
  eyebrow,
  title,
  action,
}: BrandSectionHeadingProps) {
  return (
    <div className="flex items-center gap-3">
      <span
        aria-hidden
        className="h-8 w-1 rounded-full"
        style={{ background: "var(--border-strong)" }}
      />
      <div className="min-w-0">
        <p className="font-mono text-[11px] font-medium uppercase tracking-[0.16em] text-themed-dim">
          {eyebrow}
        </p>
        <h2 className="text-body-sm truncate text-themed">{title}</h2>
      </div>
      {action && <div className="ml-auto shrink-0">{action}</div>}
    </div>
  );
}

// ──────────────────────────────── KpiCard ───────────────────────────────

export interface BrandKpi {
  label: string;
  /** Pre-formatted focal value (e.g. "12.3K", "$4,210"). */
  value: string;
  icon: ComponentType<{ className?: string }>;
  /** Accent hue — pass a `--chart-*` var for palette consistency. */
  accent: string;
  /** Optional quiet caption under the number (e.g. "5 pending"). */
  caption?: string;
}

interface BrandKpiRowProps {
  kpis: BrandKpi[];
  /** Tailwind grid column classes; defaults to a responsive 1→4. */
  columnsClassName?: string;
}

/**
 * Hero KPI grid — a micro caps label, a neutral glyph and the number at the
 * 32px subheading role, on the shared `.chart-card` surface. Same construction
 * as the community HeroKpiRow so both apps share the metric-card vocabulary.
 */
export function BrandKpiRow({
  kpis,
  columnsClassName = "grid-cols-1 sm:grid-cols-2 xl:grid-cols-4",
}: BrandKpiRowProps) {
  return (
    <div className={`grid gap-4 ${columnsClassName}`}>
      {kpis.map((kpi, i) => {
        const Icon = kpi.icon;
        return (
          <motion.div
            key={kpi.label}
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{
              duration: 0.45,
              ease: [0.16, 1, 0.3, 1],
              delay: i * 0.07,
            }}
            className="chart-card relative flex flex-col overflow-hidden p-4 sm:p-5"
          >
            {/* RIPPLE x LINEAR redesign: the 3px accent bar across the top and
                the 32px tinted plate behind the glyph are the same two devices
                the Overview band shed (app/brand/dashboard/BrandOverviewSection).
                A KPI's identity is its label and its number, so this row now
                matches that one exactly. `kpi.accent` still names the series
                for callers; it no longer paints chrome. */}
            <div className="flex items-start justify-between gap-2">
              <p className="text-micro uppercase text-themed-muted">
                {kpi.label}
              </p>
              <Icon className="h-3.5 w-3.5 shrink-0 text-themed-dim" aria-hidden />
            </div>

            <p className="nums text-heading-2 mt-2.5 text-themed">
              {kpi.value}
            </p>

            {kpi.caption && (
              <p className="text-label mt-2.5 text-themed-dim">{kpi.caption}</p>
            )}
          </motion.div>
        );
      })}
    </div>
  );
}
