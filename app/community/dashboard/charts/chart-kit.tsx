"use client";

/**
 * Shared chart primitives + theme tokens for the community-leader dashboard
 * visuals. Pure client-safe module: imports ONLY recharts/lucide/framer-motion +
 * client-safe types from `@/lib/community/dashboard-types` (NEVER the
 * `@/lib/community` barrel, which drags Prisma/ioredis into the browser bundle
 * and breaks `next build`).
 *
 * Every visual reuses these so the 16 charts stay visually consistent:
 *  - `PLATFORM_COLORS` / `PLATFORM_LABELS` — brand palette for IG/TikTok/YouTube
 *  - `SEQUENTIAL` — categorical palette for campaign/brand bars
 *  - `fmtCompact` / `fmtCurrency` / `fmtPct` — readable axis + tooltip labels
 *  - `chartTooltipStyle` / `axisTick` — themed recharts props (CSS-var driven)
 *  - `ChartCard` — the titled GlassCard shell (mirrors CommunityCharts.tsx)
 *  - `ChartEmpty` — tasteful empty state inside a chart body
 *  - `Avatar` / `DeltaPill` / `RankedRow` — list-visual building blocks
 */
import type { ReactNode, ComponentType } from "react";
import { motion } from "framer-motion";
import {
  PieChart,
  Pie,
  Cell,
  Tooltip,
  ResponsiveContainer,
} from "recharts";
import { GlassCard } from "@/components/ui/GlassCard";
import type {
  DashboardPlatform,
  KpiDelta,
  MomentumRow,
} from "@/lib/community/dashboard-types";

// ───────────────────────────── palette ──────────────────────────────────

/** Brand colors for the per-platform splits (visuals 1, 14). */
export const PLATFORM_COLORS: Record<DashboardPlatform, string> = {
  INSTAGRAM: "#E1306C",
  TIKTOK: "#25F4EE",
  YOUTUBE: "#FF0000",
} as const;

/** Human labels for the platform discriminator. */
export const PLATFORM_LABELS: Record<DashboardPlatform, string> = {
  INSTAGRAM: "Instagram",
  TIKTOK: "TikTok",
  YOUTUBE: "YouTube",
} as const;

/** Stable platform render order (legends, stacks, donuts). */
export const PLATFORM_ORDER: readonly DashboardPlatform[] = [
  "INSTAGRAM",
  "TIKTOK",
  "YOUTUBE",
];

/**
 * Categorical sequential palette for non-platform bars (campaigns, brands,
 * histogram buckets). Themed-neutral hues that read in both light + dark mode.
 */
export const SEQUENTIAL: readonly string[] = [
  "#6366F1", // indigo
  "#06B6D4", // cyan
  "#8B5CF6", // violet
  "#10B981", // emerald
  "#F59E0B", // amber
  "#EC4899", // pink
  "#14B8A6", // teal
  "#F43F5E", // rose
];

/** Semantic accent colors reused across single-series charts. */
export const ACCENT = {
  views: "#06B6D4",
  videos: "#8B5CF6",
  earnings: "#10B981",
  members: "#6366F1",
  positive: "#10B981",
  negative: "#F43F5E",
} as const;

/** Pick a sequential color by index (wraps). */
export function seqColor(i: number): string {
  return SEQUENTIAL[i % SEQUENTIAL.length];
}

// ──────────────────────────── formatters ────────────────────────────────

/** Compact integer formatter (12345 → "12.3K"). */
export function fmtCompact(n: number): string {
  const v = Number(n ?? 0);
  if (!Number.isFinite(v)) return "0";
  const abs = Math.abs(v);
  if (abs >= 1_000_000) return `${(v / 1_000_000).toFixed(1)}M`;
  if (abs >= 1_000) return `${(v / 1_000).toFixed(1)}K`;
  return String(Math.round(v));
}

/** Whole-dollar currency ($1,234). */
export function fmtCurrency(n: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(Number(n ?? 0));
}

/** Compact currency for axes ($12.3K). */
export function fmtCurrencyCompact(n: number): string {
  const v = Number(n ?? 0);
  const abs = Math.abs(v);
  if (abs >= 1_000_000) return `$${(v / 1_000_000).toFixed(1)}M`;
  if (abs >= 1_000) return `$${(v / 1_000).toFixed(1)}K`;
  return `$${Math.round(v)}`;
}

/** Fraction (0–1+) → percent string with one decimal ("4.2%"). */
export function fmtRatePct(rate: number): string {
  return `${(Number(rate ?? 0) * 100).toFixed(1)}%`;
}

/** Already-percent value (0–100) → "12%" (no decimals). */
export function fmtPct(pct: number): string {
  return `${Math.round(Number(pct ?? 0))}%`;
}

/** "YYYY-MM-DD" (UTC) → "Mon D" short label without timezone drift. */
export function fmtDayShort(iso: string): string {
  const [y, m, d] = iso.split("-").map((s) => Number(s));
  if (!y || !m || !d) return iso;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

/** ISO datetime → "Mon D" short label. */
export function fmtIsoDayShort(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return "";
  return dt.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

/** Sensible x-axis label density for a series of `len` points. */
export function axisInterval(len: number): number {
  return Math.max(0, Math.floor(len / 6));
}

// ──────────────────────────── recharts theme ────────────────────────────

/** Themed tooltip surface shared by every chart. */
export const chartTooltipStyle = {
  background: "var(--surface)",
  border: "1px solid var(--glass-border)",
  borderRadius: 10,
  fontSize: 12,
  color: "var(--glass-text)",
  boxShadow: "0 8px 24px rgba(0,0,0,0.12)",
} as const;

/** Themed tick style for axes. */
export const axisTick = { fill: "var(--glass-text-dim)", fontSize: 11 } as const;

/** Shared grid stroke. */
export const GRID_STROKE = "var(--glass-border)";

// ───────────────────────────── ChartCard ────────────────────────────────

interface ChartCardProps {
  title: string;
  subtitle?: string;
  icon: ComponentType<{ className?: string }>;
  iconColor?: string;
  /** Optional right-aligned slot (e.g. a metric toggle). */
  action?: ReactNode;
  /** Chart body height. Default 240px. `"auto"` lets content size itself. */
  height?: number | "auto";
  delay?: number;
  className?: string;
  children: ReactNode;
}

/**
 * The titled card shell every visual sits in — mirrors the `ChartCard` in
 * `CommunityCharts.tsx` (icon + title + subtitle header, fixed-height body) with
 * an optional `action` slot and flexible body height for list-style visuals.
 */
export function ChartCard({
  title,
  subtitle,
  icon: Icon,
  iconColor = "text-blue-500 dark:text-blue-400",
  action,
  height = 240,
  delay = 0,
  className,
  children,
}: ChartCardProps) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.35, ease: "easeOut", delay }}
      className={className}
    >
      <GlassCard className="h-full">
        <div className="flex items-center gap-3 mb-4 pb-4 border-b border-themed">
          <Icon className={`h-5 w-5 shrink-0 ${iconColor}`} />
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-themed truncate">
              {title}
            </h2>
            {subtitle && (
              <p className="text-xs text-themed-dim mt-0.5 truncate">
                {subtitle}
              </p>
            )}
          </div>
          {action && <div className="ml-auto shrink-0">{action}</div>}
        </div>
        {height === "auto" ? (
          <div>{children}</div>
        ) : (
          <div style={{ height }}>{children}</div>
        )}
      </GlassCard>
    </motion.div>
  );
}

// ─────────────────────────────── empty state ────────────────────────────

interface ChartEmptyProps {
  icon: ComponentType<{ className?: string }>;
  message: string;
  hint?: string;
}

/** Centered empty state used inside a chart body when there's no data yet. */
export function ChartEmpty({ icon: Icon, message, hint }: ChartEmptyProps) {
  return (
    <div className="flex h-full min-h-[160px] flex-col items-center justify-center text-center px-4">
      <Icon className="h-9 w-9 text-themed-dim mb-3" />
      <p className="text-sm text-themed-muted">{message}</p>
      {hint && <p className="text-xs text-themed-dim mt-1">{hint}</p>}
    </div>
  );
}

// ──────────────────────────────── Avatar ────────────────────────────────

interface AvatarProps {
  name: string | null;
  image: string | null;
  size?: number;
}

/** Member avatar with letter fallback — mirrors the table/leaderboard style. */
export function Avatar({ name, image, size = 32 }: AvatarProps) {
  const dim = { width: size, height: size };
  if (image) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={image}
        alt={name ?? "Member"}
        className="rounded-full object-cover shrink-0"
        style={dim}
      />
    );
  }
  return (
    <div
      className="rounded-full surface-secondary flex items-center justify-center text-xs font-bold text-themed-muted shrink-0"
      style={dim}
    >
      {(name ?? "?")[0]?.toUpperCase()}
    </div>
  );
}

// ─────────────────────────────── DeltaPill ──────────────────────────────

interface DeltaPillProps {
  direction: KpiDelta["direction"] | MomentumRow["direction"];
  /** Rounded percent change; null → "New" (no prior baseline). */
  deltaPct: number | null;
  size?: "sm" | "md";
}

/**
 * ▲/▼/— pill for period-over-period deltas (hero KPIs, momentum). Green up, red
 * down, neutral flat; `null` deltaPct renders a "New" badge (no prior baseline).
 */
export function DeltaPill({ direction, deltaPct, size = "sm" }: DeltaPillProps) {
  const pad = size === "md" ? "px-2.5 py-1 text-sm" : "px-2 py-0.5 text-xs";

  if (deltaPct === null) {
    return (
      <span
        className={`inline-flex items-center gap-1 rounded-full font-medium ${pad} bg-blue-500/10 text-blue-600 dark:text-blue-400`}
      >
        New
      </span>
    );
  }

  const isUp = direction === "up";
  const isDown = direction === "down";
  const tone = isUp
    ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
    : isDown
      ? "bg-rose-500/10 text-rose-600 dark:text-rose-400"
      : "bg-[var(--surface-secondary)] text-themed-muted";
  const arrow = isUp ? "▲" : isDown ? "▼" : "—";

  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full font-medium tabular-nums ${pad} ${tone}`}
    >
      <span aria-hidden>{arrow}</span>
      {Math.abs(deltaPct)}%
    </span>
  );
}

// ──────────────────────────────── Donut ─────────────────────────────────

export interface DonutSlice {
  /** Stable key for the slice. */
  id: string;
  label: string;
  value: number;
  color: string;
}

interface DonutProps {
  slices: DonutSlice[];
  /** Big number rendered in the donut hole. */
  centerValue: string;
  /** Caption under the center value. */
  centerLabel: string;
  /** Tooltip value formatter. Defaults to compact integer. */
  valueFormatter?: (n: number) => string;
}

/**
 * Reusable donut with a labelled center + a side legend. Used by the
 * active-vs-dormant split (5) and views-by-platform (14). Renders nothing
 * meaningful when every slice is zero — callers show a `ChartEmpty` instead.
 */
export function Donut({
  slices,
  centerValue,
  centerLabel,
  valueFormatter = fmtCompact,
}: DonutProps) {
  const total = slices.reduce((sum, s) => sum + Math.max(0, s.value), 0);

  return (
    <div className="flex h-full items-center gap-4">
      <div className="relative h-full min-h-[160px] flex-1">
        <ResponsiveContainer width="100%" height="100%">
          <PieChart>
            <Pie
              data={slices}
              dataKey="value"
              nameKey="label"
              innerRadius="62%"
              outerRadius="92%"
              paddingAngle={slices.length > 1 ? 2 : 0}
              stroke="var(--surface)"
              strokeWidth={2}
              isAnimationActive
            >
              {slices.map((s) => (
                <Cell key={s.id} fill={s.color} />
              ))}
            </Pie>
            <Tooltip
              contentStyle={chartTooltipStyle}
              formatter={(v, name) => [valueFormatter(Number(v ?? 0)), name]}
            />
          </PieChart>
        </ResponsiveContainer>
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
          <span className="text-2xl font-bold text-themed tabular-nums">
            {centerValue}
          </span>
          <span className="text-[11px] text-themed-dim">{centerLabel}</span>
        </div>
      </div>
      <ul className="w-[42%] max-w-[180px] space-y-2">
        {slices.map((s) => {
          const pct = total > 0 ? Math.round((s.value / total) * 100) : 0;
          return (
            <li key={s.id} className="flex items-center gap-2 text-sm">
              <span
                aria-hidden
                className="h-2.5 w-2.5 shrink-0 rounded-full"
                style={{ background: s.color }}
              />
              <span className="min-w-0 flex-1 truncate text-themed-muted">
                {s.label}
              </span>
              <span className="tabular-nums font-medium text-themed">
                {valueFormatter(s.value)}
              </span>
              <span className="w-9 text-right tabular-nums text-xs text-themed-dim">
                {pct}%
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

// ─────────────────────────────── RankedBarList ──────────────────────────

export interface RankedBarItem {
  id: string;
  /** Leading label node (name, avatar+name, campaign chip…). */
  label: ReactNode;
  /** Numeric value driving the bar width + the trailing readout. */
  value: number;
  /** Pre-formatted trailing value (e.g. "12.3K", "4.2%"). */
  display: string;
  color: string;
}

interface RankedBarListProps {
  items: RankedBarItem[];
  /** Max rows to render. */
  limit?: number;
}

/**
 * Horizontal proportional-bar list — a compact, scannable ranking used for
 * engagement (6), avg-views (8), creators-per-campaign (10) and brand
 * breakdown (11). Bar widths are normalized to the max value in the set.
 */
export function RankedBarList({ items, limit = 8 }: RankedBarListProps) {
  const rows = items.slice(0, limit);
  const max = rows.reduce((m, r) => Math.max(m, r.value), 0) || 1;

  return (
    <ul className="space-y-3 overflow-y-auto pr-1" style={{ maxHeight: "100%" }}>
      {rows.map((row, i) => {
        const pct = Math.max(2, Math.round((row.value / max) * 100));
        return (
          <motion.li
            key={row.id}
            initial={{ opacity: 0, x: -6 }}
            animate={{ opacity: 1, x: 0 }}
            transition={{ delay: i * 0.03 }}
            className="space-y-1"
          >
            <div className="flex items-center justify-between gap-2 text-sm">
              <div className="min-w-0 flex-1 truncate text-themed-muted">
                {row.label}
              </div>
              <span className="shrink-0 tabular-nums font-semibold text-themed">
                {row.display}
              </span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-[var(--surface-secondary)]">
              <div
                className="h-full rounded-full"
                style={{ width: `${pct}%`, background: row.color }}
              />
            </div>
          </motion.li>
        );
      })}
    </ul>
  );
}
