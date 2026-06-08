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
 * Section band header: a small uppercase kicker stacked above a confident
 * title with a short accent rule — mirrors the community dashboard bands so the
 * brand pages break into the same scannable, editorial sections.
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
        style={{ background: "var(--color-primary)" }}
      />
      <div className="min-w-0">
        <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-blue-600 dark:text-blue-400">
          {eyebrow}
        </p>
        <h2 className="truncate text-xl font-bold leading-tight tracking-tight text-themed">
          {title}
        </h2>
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
 * Hero KPI grid — large, visually dominant cards (accent hairline + soft corner
 * glow, eyebrow label, big tabular number). Same construction as the community
 * HeroKpiRow so both apps share the metric-card vocabulary.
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
            className="chart-card relative flex flex-col overflow-hidden p-5 sm:p-6"
          >
            {/* Accent hairline + soft corner glow for hierarchy. */}
            <span
              aria-hidden
              className="absolute inset-x-0 top-0 h-[3px]"
              style={{ background: kpi.accent }}
            />
            <span
              aria-hidden
              className="pointer-events-none absolute -right-10 -top-10 h-28 w-28 rounded-full opacity-[0.10] blur-2xl"
              style={{ background: kpi.accent }}
            />

            <div className="flex items-start justify-between">
              <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-dim">
                {kpi.label}
              </p>
              <span
                aria-hidden
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg"
                style={{
                  background: `color-mix(in srgb, ${kpi.accent} 14%, transparent)`,
                  color: kpi.accent,
                }}
              >
                <Icon className="h-[18px] w-[18px]" />
              </span>
            </div>

            <p className="nums mt-3 text-[34px] font-bold leading-none tracking-tight text-themed sm:text-[40px]">
              {kpi.value}
            </p>

            {kpi.caption && (
              <p className="mt-3 text-[11px] font-medium text-themed-dim">
                {kpi.caption}
              </p>
            )}
          </motion.div>
        );
      })}
    </div>
  );
}
