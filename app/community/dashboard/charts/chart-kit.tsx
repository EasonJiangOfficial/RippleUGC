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
 *  - `ChartCard` — the titled `.chart-card` shell (tinted icon + header + body)
 *  - `ChartEmpty` — tasteful empty state inside a chart body
 *  - `Avatar` / `DeltaPill` / `RankedRow` — list-visual building blocks
 */
import { isValidElement } from "react";
import type { ReactNode, ComponentType } from "react";
import { motion } from "framer-motion";
import {
  PieChart,
  Pie,
  Cell,
  Tooltip,
  ResponsiveContainer,
} from "recharts";
import type {
  DashboardPlatform,
  DashboardWindow,
  KpiDelta,
  MomentumRow,
} from "@/lib/community/dashboard-types";
import { Avatar as UiAvatar } from "@/components/ui/Avatar";
// The single compact-number implementation (pure module, no client boundary —
// see the re-export below).
import { fmtCompact } from "@/components/leaderboard/format";
import { formatCompactCount } from "@/lib/format-views";

// ───────────────────────────── palette ──────────────────────────────────
//
// One harmonized data-viz palette, defined ONCE in app/globals.css as
// `--chart-*` CSS variables and referenced here via `var()`. recharts accepts
// `var(...)` for SVG `fill`/`stroke`, so every visual is automatically
// theme-aware (light/dark) without per-chart color logic. Keeping the source of
// truth in CSS means the whole dashboard re-themes from one place.

/** Brand colors for the per-platform splits (visuals 1, 14). */
export const PLATFORM_COLORS: Record<DashboardPlatform, string> = {
  INSTAGRAM: "var(--chart-instagram)",
  TIKTOK: "var(--chart-tiktok)",
  YOUTUBE: "var(--chart-youtube)",
  FACEBOOK: "var(--chart-facebook)",
} as const;

/**
 * Human labels for the platform discriminator — RE-EXPORTED, not defined here.
 *
 * The map itself moved to the pure `@/lib/community/platform-labels` module so
 * that NON-chart surfaces (the creator-facing member view's own stats card)
 * can name a platform without importing this "use client" recharts bundle and
 * undoing their deliberate `dynamic(..., { ssr: false })` split. Every existing
 * `import { PLATFORM_LABELS } from "./chart-kit"` keeps working unchanged.
 *
 * Same arrangement, same reason, as `fmtCompact` just below. SERVER components
 * must import from the pure module directly.
 */
export { PLATFORM_LABELS } from "@/lib/community/platform-labels";

/** Stable platform render order (legends, stacks, donuts). */
export const PLATFORM_ORDER: readonly DashboardPlatform[] = [
  "INSTAGRAM",
  "TIKTOK",
  "YOUTUBE",
  "FACEBOOK",
];

/**
 * Categorical sequential palette for non-platform bars (campaigns, brands,
 * histogram buckets). The single `--chart-1..8` ramp — cool → warm — so
 * adjacent series stay distinct and the set re-themes for light/dark.
 */
export const SEQUENTIAL: readonly string[] = [
  "var(--chart-1)",
  "var(--chart-2)",
  "var(--chart-3)",
  "var(--chart-4)",
  "var(--chart-5)",
  "var(--chart-6)",
  "var(--chart-7)",
  "var(--chart-8)",
];

/** Semantic accent colors reused across single-series charts. */
export const ACCENT = {
  views: "var(--chart-views)",
  videos: "var(--chart-videos)",
  earnings: "var(--chart-earnings)",
  members: "var(--chart-members)",
  positive: "var(--chart-positive)",
  negative: "var(--chart-negative)",
} as const;

/** Pick a sequential color by index (wraps). */
export function seqColor(i: number): string {
  return SEQUENTIAL[i % SEQUENTIAL.length];
}

// ──────────────────────────── formatters ────────────────────────────────

/**
 * Compact integer formatter (12345 → "12.3K").
 *
 * ONE implementation, re-exported: this module had a byte-identical copy of
 * components/leaderboard/format.ts's `fmtCompact`, and the community creators
 * roster carried a THIRD (a local `formatNumber`). Every existing
 * `import { fmtCompact } from ".../chart-kit"` keeps working; surfaces that
 * only need the number formatter (and not this client/recharts module) import
 * the pure one directly.
 */
export { fmtCompact };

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
  // Sign stays INSIDE the `$` ("$-1.2K") — that is what this axis has always
  // rendered. Ladder, carry rule and B tier: formatCompactCount.
  if (abs >= 1_000) return `$${v < 0 ? "-" : ""}${formatCompactCount(abs)}`;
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
  borderRadius: "var(--radius-card)",
  padding: "8px 12px",
  fontSize: 12,
  color: "var(--glass-text)",
  boxShadow: "0 12px 32px -12px rgba(0,0,0,0.28)",
} as const;

/** Themed label style inside tooltips (the bold heading line). */
export const chartTooltipLabelStyle = {
  color: "var(--glass-text)",
  fontWeight: 600,
  marginBottom: 2,
} as const;

/** Themed item style inside tooltips (the per-series rows). */
export const chartTooltipItemStyle = {
  color: "var(--glass-text-muted)",
  fontSize: 12,
  padding: 0,
} as const;

/** Themed tick style for axes — quiet, tabular, low-contrast chrome. */
export const axisTick = {
  fill: "var(--chart-axis)",
  fontSize: 11,
  fontVariantNumeric: "tabular-nums",
} as const;

/** Shared grid stroke — a dedicated, fainter token than the card border. */
export const GRID_STROKE = "var(--chart-grid)";

// ───────────────────────────── ChartCard ────────────────────────────────

interface ChartCardProps {
  title: ReactNode;
  subtitle?: string;
  icon: ComponentType<{ className?: string }>;
  /** CSS color for the icon chip tint — pass a `--chart-*` var for consistency. */
  accent?: string;
  /** Optional right-aligned slot (e.g. a metric toggle). */
  action?: ReactNode;
  /**
   * Chart body height. Default 240px. `"auto"` lets content size itself.
   * A number is a MINIMUM, not a hard cap — see the body-wrapper comment
   * below for why.
   */
  height?: number | "auto";
  delay?: number;
  className?: string;
  /** Stable dashboard-card key — inventory + per-card hide. */
  cardKey?: string;
  children: ReactNode;
}

/**
 * The titled card shell every visual sits in: a small neutral glyph, title +
 * subtitle, then a fixed- or auto-height body on the `.chart-card` surface.
 *
 * RIPPLE x LINEAR redesign: the glyph used to sit on a 32px plate tinted with
 * the card's own `--chart-*` accent, so a 16-card analytics grid opened with
 * sixteen coloured squares before a single data point was read. Spec §8
 * removes ornament that carries nothing; the glyph itself stays because it
 * genuinely helps pick a card out of the grid. `accent` remains in the props
 * (call sites pass it, and it still names the card's series) but no longer
 * paints chrome.
 */
export function ChartCard({
  title,
  subtitle,
  icon: Icon,
  action,
  height = 240,
  delay = 0,
  className,
  cardKey,
  children,
}: ChartCardProps) {
  // A chart with nothing to plot must not reserve a screenful of scroll to say
  // so (owner: a ~630px card holding one line of text). When the WHOLE body is
  // a `ChartEmpty`, the card drops its minimum body height and stops stretching
  // to its grid row, collapsing to a compact strip. It still renders: the
  // creator needs to know the panel exists and why it has nothing.
  //
  // Detected from `children` synchronously, so there is no tall-then-short
  // reflow, and no call site has to opt in — every one of the empty states in
  // this family gets it. A body that only PARTLY empties (the cadence card,
  // whose calendar keeps rendering) is correctly not detected and stays tall.
  const collapsed = isValidElement(children) && children.type === ChartEmpty;
  // Reuse the EXISTING `"auto"` branch rather than adding a third mode: the
  // body wrapper's tree shape must never change between renders (see the long
  // note below), and "auto" is already the no-minimum path.
  const bodyHeight = collapsed ? "auto" : height;
  return (
    <motion.div
      initial={{ opacity: 0, y: 14 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.4, ease: [0.16, 1, 0.3, 1], delay }}
      className={
        collapsed
          // `h-full` is how the share-card band equalises a row; on a collapsed
          // card it would resolve against the (still stretched) grid area and
          // undo the collapse, so it is dropped alongside adding `self-start`.
          ? `self-start ${(className ?? "").replace(/\bh-full\b/g, "")}`
              .replace(/\s+/g, " ")
              .trim()
          : className
      }
      data-dashboard-card={cardKey}
      data-chart-collapsed={collapsed ? "true" : undefined}
    >
      <div className="chart-card flex h-full flex-col p-4 sm:p-5">
        {/* The action never shrinks below its content. A bare `min-w-0`
            squeezed the Latest posts deal filter to "A…" at 390 and stacked
            the donut tabs. Below sm the header WRAPS: when title + action do
            not fit, the action drops to its own row, so neither is cut.
            From sm up it stays one row and the action is capped at 60%, so
            the title truncates first but keeps its share. Icon and title are
            one group so a wrap can never strand the icon. */}
        <div className="mb-4 flex shrink-0 flex-wrap items-center gap-2 sm:flex-nowrap">
          <div className="flex min-w-0 flex-[1_1_auto] items-center gap-2">
            <Icon className="h-3.5 w-3.5 shrink-0 text-themed-dim" aria-hidden />
            <div className="min-w-0">
              <h3 className="text-body-sm truncate text-themed">{title}</h3>
              {subtitle && (
                <p className="text-label mt-0.5 truncate text-themed-dim">
                  {subtitle}
                </p>
              )}
            </div>
          </div>
          {action && (
            <div className="ml-auto min-w-0 max-w-full shrink-0 sm:max-w-[60%]">
              {action}
            </div>
          )}
        </div>
        {/* ONE code path for both height modes — never a branch that changes
            the wrapper depth. Callers may switch `height` between a number
            and "auto" at runtime (CadenceCard's Calendar↔Bars toggle), and a
            branch with different nesting would unmount/remount `children` on
            every toggle, destroying child state (the calendar's opened
            month — pinned by TrendsSection.test "toggling Calendar→Bars→
            Calendar PRESERVES the opened month"). */}
        {
          // `flex-1` + `minHeight` (NOT a fixed `height`): when this card
          // sits in a grid row next to a taller sibling (e.g. the Trends
          // band's Cadence card, whose Calendar view is naturally much
          // taller), CSS Grid's default stretch grows THIS card's outer
          // shell to match the row — but a hard-pixel body used to stay
          // frozen at its old size, leaving dead space below the chart
          // inside the now-taller card (owner: "the earnings card ends
          // early leaving a large dead gap"). `flex-1` on a `flex-col`
          // parent lets the body claim exactly the extra height the grid
          // gives it. `minHeight` keeps the pre-stretch size as a floor.
          //
          // The inner `absolute inset-0` wrapper is load-bearing: children
          // here are recharts `ResponsiveContainer height="100%"` trees, and
          // CSS resolves a child's percentage height against the parent's
          // `height` PROPERTY — which on this body is `auto` (min-height
          // doesn't participate). Percentage → auto → the chart measures 0
          // and renders nothing, even though the box itself is 240px tall
          // (owner: "why are these all empty?"). An absolutely-positioned
          // box sized by `inset-0` has a definite used height no matter how
          // the body got its size, so the percentage chain resolves both
          // when the grid stretches the card and when minHeight is the floor.
          //
          // In `height === "auto"` mode both divs are plain blocks (no
          // positioning) so the body grows with its content — only the
          // class/style props differ between modes, never the tree shape.
          <div
            className={
              bodyHeight === "auto" ? undefined : "relative min-h-0 flex-1"
            }
            style={
              bodyHeight === "auto" ? undefined : { minHeight: bodyHeight }
            }
          >
            <div
              className={bodyHeight === "auto" ? undefined : "absolute inset-0"}
            >
              {children}
            </div>
          </div>
        }
      </div>
    </motion.div>
  );
}

// ─────────────────────────────── empty state ────────────────────────────

interface ChartEmptyProps {
  /**
   * The card's own glyph. Accepted (every call site names it, and it documents
   * which series the state belongs to) but NOT rendered: `ChartCard` already
   * shows the identical icon two lines above, and spec §8 removes ornament
   * that repeats the label beside it. Leaving it unrendered also keeps this
   * component out of the way of the icon-colour system.
   */
  icon?: ComponentType<{ className?: string }>;
  /** One short line. Say WHICH dates when the dates are the reason. */
  message: string;
  /**
   * One supporting line: the fact behind the blank, then the next move. Every
   * call site should pass one. An empty state that does not explain itself
   * reads as a broken feature, which is exactly how this component earned its
   * rewrite (owner asked twice why a correct chart was blank).
   */
  hint?: string;
}

/**
 * Empty state for a chart body: a compact LEFT-ALIGNED strip, not a centred
 * poster.
 *
 * It used to be a 48px round glyph over centred text with a 160px floor, which
 * with the card chrome reserved most of a viewport to say nothing. The strip
 * carries the same two lines in roughly a tenth of the height, and `ChartCard`
 * collapses its shell around it (see `collapsed` there).
 *
 * Every colour is a token, so both themes flip together, and the state carries
 * no glyph of its own: the icon-colour system landing separately owns what
 * colour a money glyph is, and a hardcoded one here would fight it.
 */
export function ChartEmpty({ message, hint }: ChartEmptyProps) {
  return (
    <div className="min-w-0 py-1 text-left" data-chart-empty="true">
      <p className="text-body-sm text-themed-muted">{message}</p>
      {hint && (
        <p className="text-label mt-1 max-w-[56ch] leading-relaxed text-themed-dim">
          {hint}
        </p>
      )}
    </div>
  );
}

// ──────────────────────────────── Avatar ────────────────────────────────

interface AvatarProps {
  name: string | null;
  image: string | null;
  size?: number;
}

/**
 * Member avatar. This used to be a twelfth hand-rolled copy of the same
 * "image, else first initial on a grey circle" idiom; it now delegates to the
 * one `ui/Avatar` primitive (square plate, mono monogram, 1–2 letters). The
 * prop names stay `name`/`image` so the ~20 chart call sites are untouched.
 */
export function Avatar({ name, image, size = 32 }: AvatarProps) {
  return <UiAvatar name={name} src={image} size={size} />;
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
  // V2.1 § Status: "Never a filled pill. Tag variant: 1px current-color border,
  // 2px radius, transparent fill." So the tone drives the TEXT colour and the
  // border inherits it via `border-current`.
  const pad = size === "md" ? "px-2 py-0.5 text-body-sm" : "px-1.5 py-px text-micro";
  const base = `inline-flex items-center gap-1 rounded-sm border border-current bg-transparent font-mono uppercase tabular-nums ${pad}`;

  if (deltaPct === null) {
    return (
      <span
        className={`inline-flex items-center gap-1 rounded-full font-medium ${pad} bg-[color-mix(in_srgb,var(--color-primary)_12%,transparent)] text-[var(--color-primary)]`}
      >
        New
      </span>
    );
  }

  const isUp = direction === "up";
  const isDown = direction === "down";
  // --chart-positive / --chart-negative are the SEMANTIC trend tokens (green
  // up, red down) — deliberately not the Klein accent, which means action.
  const tone = isUp
    ? "bg-[color-mix(in_srgb,var(--color-success)_12%,transparent)] text-[var(--color-success)]"
    : isDown
      ? "bg-[color-mix(in_srgb,var(--color-danger)_12%,transparent)] text-[var(--color-danger)]"
      : "bg-[var(--surface-secondary)] text-themed-muted";
  const arrow = isUp ? "▲" : isDown ? "▼" : "-";

  return (
    <span className={`${base} ${tone}`}>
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
  /**
   * Hide the built-in legend (the donut then takes the full height).
   * Callers that need a different legend layout — e.g. the creator-share
   * cards' single-column dot legend — render their own below the donut.
   */
  hideLegend?: boolean;
}

/**
 * Reusable donut with a labelled center + a legend BELOW it — full-width
 * rows (swatch · label · value · %), never a side column. A side legend at
 * the platform-mix trio's column width (or at half-page width, before the
 * card reflows to 1-up) squeezed the label into a sliver and truncated every
 * platform name to its first letter ("I…", "T…", "Y…" — owner: "it's
 * getting cut off"). Stacking the legend under the chart gives every row the
 * card's FULL width, so "Instagram"/"TikTok"/"YouTube"/"Facebook" always
 * render whole, at any card width down to mobile. Used by the
 * active-vs-dormant split (5) and views-by-platform (14). Renders nothing
 * meaningful when every slice is zero — callers show a `ChartEmpty` instead.
 */
export function Donut({
  slices,
  centerValue,
  centerLabel,
  valueFormatter = fmtCompact,
  hideLegend = false,
}: DonutProps) {
  const total = slices.reduce((sum, s) => sum + Math.max(0, s.value), 0);

  return (
    <div className="flex h-full flex-col">
      <div className="relative min-h-[120px] flex-1">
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
              itemStyle={chartTooltipItemStyle}
              labelStyle={chartTooltipLabelStyle}
              formatter={(v, name) => [valueFormatter(Number(v ?? 0)), name]}
            />
          </PieChart>
        </ResponsiveContainer>
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
          <span className="nums text-[28px] font-bold leading-none tracking-tight text-themed">
            {centerValue}
          </span>
          <span className="mt-1 text-[10px] font-medium uppercase tracking-[0.12em] text-themed-dim">
            {centerLabel}
          </span>
        </div>
      </div>
      {!hideLegend && (
        <ul className="mt-3 shrink-0 space-y-1.5 border-t border-themed pt-3">
          {slices.map((s) => {
            const pct = total > 0 ? Math.round((s.value / total) * 100) : 0;
            return (
              // `flex-wrap` (NOT `truncate`) is the actual truncation fix: at
              // a squeezed card width (the trio at a narrow-but-still-lg
              // viewport, e.g. a sidebar-shrunk ~1024-1150px screen) the
              // name+value+% no longer fit one line — the value/% group
              // wraps to its own line instead of clipping the platform name.
              // The label is NEVER truncated, at any width.
              <li
                key={s.id}
                className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5 text-xs"
              >
                <span className="inline-flex min-w-0 items-center gap-2">
                  <span
                    aria-hidden
                    className="h-2 w-2 shrink-0 rounded-sm"
                    style={{ background: s.color }}
                  />
                  <span className="text-themed-muted">{s.label}</span>
                </span>
                <span className="nums inline-flex shrink-0 items-baseline gap-2">
                  <span className="font-semibold text-themed">
                    {valueFormatter(s.value)}
                  </span>
                  <span className="w-8 text-right text-themed-dim">
                    {pct}%
                  </span>
                </span>
              </li>
            );
          })}
        </ul>
      )}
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
    <ul className="space-y-3.5 overflow-y-auto pr-1" style={{ maxHeight: "100%" }}>
      {rows.map((row, i) => {
        const pct = Math.max(2, Math.round((row.value / max) * 100));
        return (
          <motion.li
            key={row.id}
            initial={{ opacity: 0, x: -6 }}
            animate={{ opacity: 1, x: 0 }}
            transition={{ delay: i * 0.04, ease: "easeOut" }}
            className="space-y-1.5"
          >
            <div className="flex items-center justify-between gap-2 text-sm">
              <div className="min-w-0 flex-1 truncate text-themed-muted">
                {row.label}
              </div>
              <span className="nums shrink-0 font-semibold text-themed">
                {row.display}
              </span>
            </div>
            {/* Square-ended bar: radius 0, no pills (visual spec § edge). */}
            <div className="h-1.5 w-full overflow-hidden bg-[var(--surface-secondary)]">
              <motion.div
                className="h-full"
                style={{ background: row.color }}
                initial={{ width: 0 }}
                animate={{ width: `${pct}%` }}
                transition={{
                  duration: 0.6,
                  delay: i * 0.04 + 0.1,
                  ease: [0.16, 1, 0.3, 1],
                }}
              />
            </div>
          </motion.li>
        );
      })}
    </ul>
  );
}

// ─────────────────────────────── WindowToggle ───────────────────────────

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  /** Lucide (or any) icon component, leading the label. */
  icon?: ComponentType<{ className?: string }>;
}

interface SegmentedGroupProps<T extends string> {
  label: string;
  value: T;
  onChange: (v: T) => void;
  options: readonly SegmentedOption<T>[];
  /** Dim + ignore clicks while a refetch is in flight. */
  disabled?: boolean;
  className?: string;
}

/**
 * The ONE segmented control for the chart bands. Three identical hand-rolled
 * copies of this existed (the 30d/90d trend range, the Trends cadence
 * Calendar/Bars switch, and the Campaigns views/earnings re-sort), each with
 * its own `surface-secondary p-0.5` tray and a `shadow-sm` active chip.
 *
 * ⚠️ THE 2026-08-26 CATCH-UP MERGE REGRESSED THIS, AND THIS RESTORES IT.
 * Generalising the three copies into one control was right; taking the V2.1
 * draft's LOOK with it was not. `origin/main`'s `WindowToggle` — the control
 * this replaced, and still the reference — renders the tray:
 *
 *     flex items-center gap-1 rounded-lg surface-secondary p-0.5
 *     active:  bg-[var(--surface)] text-themed shadow-sm
 *     idle:    text-themed-muted hover:text-themed
 *
 * The merge brought the V2.1 draft instead: a `--border-strong` frame,
 * hairline `divide-x`, radius 0, and the active segment filled with saturated
 * Klein. That is the same drift the owner reported on /campaigns/[id], and
 * production has since settled the question in two other places —
 * `SegmentedTabs` in components/dashboard/RangeControls.tsx (#1460) and
 * `AdminSegmented` in app/admin/components/AdminPrimitives.tsx (#1437) both
 * render the tray. A filter is not the one chromatic action on a view.
 *
 * Production's classes are restored verbatim; only `text-xs` becomes the named
 * `text-control` role (same 12px) that `typography-hierarchy` polices.
 *
 * Still deliberately NOT built on `ui/Tabs`: these are toggle BUTTONS
 * (`role="group"` + `aria-pressed`), not a tablist switching panels, and two
 * of the three need the `disabled` dim `ui/Tabs` has no prop for.
 */
export function SegmentedGroup<T extends string>({
  label,
  value,
  onChange,
  options,
  disabled,
  className = "",
}: SegmentedGroupProps<T>) {
  return (
    <div
      role="group"
      aria-label={label}
      className={`inline-flex items-center gap-1 rounded-lg surface-secondary p-0.5 transition-opacity duration-state ease-state ${
        disabled ? "pointer-events-none opacity-60" : ""
      } ${className}`}
    >
      {options.map((o) => {
        const Icon = o.icon;
        const active = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(o.value)}
            className={`nums inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-control font-medium transition-colors duration-state ease-state focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)] ${
              active
                ? "bg-[var(--surface)] text-themed shadow-sm"
                : "text-themed-muted hover:text-themed"
            }`}
          >
            {Icon && <Icon className="h-3.5 w-3.5" />}
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

const WINDOW_OPTIONS: readonly SegmentedOption<DashboardWindow>[] = [
  { value: "30d", label: "30d" },
  { value: "90d", label: "90d" },
];

interface WindowToggleProps {
  value: DashboardWindow;
  onChange: (w: DashboardWindow) => void;
  /** Dim + ignore clicks while a refetch is in flight. */
  disabled?: boolean;
}

/**
 * Segmented 30d/90d control that scopes the TIME-SERIES trend range. Lives on the
 * Trends section heading (not the page header) so its scope is self-evident — the
 * all-time hero KPIs and the all-time creators/campaigns/content bands are
 * intentionally NOT affected by it.
 *
 * Now just `SegmentedGroup` with the range options bound — the bespoke tray it
 * used to render is gone.
 */
export function WindowToggle({ value, onChange, disabled }: WindowToggleProps) {
  return (
    <div
      role="group"
      aria-label="Trend range"
      className={`flex items-center gap-1 rounded-lg surface-secondary p-0.5 transition-opacity ${
        disabled ? "pointer-events-none opacity-60" : ""
      }`}
    >
      {WINDOW_OPTIONS.map((w) => (
        <button
          key={w.value}
          type="button"
          aria-pressed={value === w.value}
          onClick={() => onChange(w.value)}
          className={`nums rounded-md px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)] ${
            value === w.value
              ? "bg-[var(--surface)] text-themed shadow-sm"
              : "text-themed-muted hover:text-themed"
          }`}
        >
          {w.label}
        </button>
      ))}
    </div>
  );
}
