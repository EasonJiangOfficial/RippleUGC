"use client";

/**
 * BrandOverviewSection — the range-filterable OVERVIEW band (owner: "make
 * them ALL changeable by time: days, weeks, months, custom, CYCLES").
 * Replaced the fixed all-time HeroKpiRow on the brand page first; the
 * community dashboard now renders the SAME band via `variant="community"`
 * (the brand-parity pass).
 *
 *   BRAND (default):
 *     Heading ("Overview") · [All time · Day · Week · Month · Cycle ▾ · Custom]
 *     → Videos · Views · Audience · Payouts tiles, each with per-platform
 *       IG/TT/YT (and, when non-zero, FB) chips under the number.
 *   COMMUNITY (`variant="community"`):
 *     Heading · [All time · Day · Week · Month · Custom] — NO Cycle tab (a
 *     pay-cycle window is a money construct)
 *     → Members · Videos · Views · Audience · Payouts tiles. Data comes from
 *       `GET /api/community/overview` (member-scoped). That route is
 *       `requireCommunityLeader`-gated and DOES carry a leader-only `payouts`
 *       rollup (total earned by the members) — money never reaches the
 *       member-facing lens, but the leader dashboard shows the SAME Payouts
 *       tile the brand does, with the SAME missing-data behavior ($0, never a
 *       vanished tile — see TILE_COUNT).
 *
 * Data comes from `GET /api/brand/overview` (brand-scoped server-side) on the
 * brand variant. No CPM tile by owner decision — CPM lives inside the payout
 * CALCULATIONS (the CPM payment component), not as a headline stat. Deltas
 * (▲/▼ vs the prior equal window) render ONLY for the trailing day/week/month
 * ranges — all-time/custom/cycle have no meaningful prior period, so those
 * show a static caption instead.
 *
 * "Cycle ▾" (brand only) lists the brand's pay cycles (current OPEN first,
 * then recent past ones, labeled by date range) and scopes every ranged
 * number to the selected cycle's bounds. Selector mechanics mirror
 * BrandTopVideosSection's RangeTabs + CustomRangePicker (monotonic request-id
 * guard, custom needs both dates).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { motion } from "framer-motion";
import {
  Video,
  Eye,
  Users,
  UsersRound,
  Wallet,
  ChevronDown,
  AlertOctagon,
  RefreshCw,
} from "lucide-react";
import type { ComponentType } from "react";
import { MeaningIcon } from "@/components/ui/MeaningIcon";
import type { IconMeaning } from "@/lib/design/icon-meaning";
import {
  TikTokIcon,
  InstagramIcon,
  YouTubeIcon,
  FacebookIcon,
} from "@/components/ui/PlatformIcon";
import {
  DeltaPill,
  fmtCompact,
  fmtCurrency,
} from "@/app/community/dashboard/charts/chart-kit";
import type {
  BrandOverviewData,
  BrandOverviewPeriod,
  BrandOverviewRange,
  OverviewCycleOption,
  OverviewPayouts,
  OverviewPlatformSplit,
} from "@/lib/brand/overview-types";

/** Which org lens the band renders — picks endpoint, tabs and tiles. */
export type OverviewVariant = "brand" | "community";

/**
 * How many tiles each lens renders — the SINGLE source of truth the loading
 * skeleton count AND the xl column count both derive from.
 *
 * Every tile is rendered UNCONDITIONALLY for its variant (a missing optional
 * payload key degrades to a zero value, it never drops the tile): brand =
 * Videos · Views · Audience · Payouts; community = Members · Videos · Views ·
 * Audience · Payouts. Keeping the three numbers tied together is what stops
 * the band from drawing N skeletons and then settling into N-1 tiles inside an
 * N-column grid (the empty trailing column bug).
 */
const TILE_COUNT: Readonly<Record<OverviewVariant, number>> = {
  brand: 4,
  community: 5,
};

/** Tailwind xl column class per lens — must stay in lockstep with
 *  {@link TILE_COUNT} (the literals are static so Tailwind can see them). */
const GRID_COLS: Readonly<Record<OverviewVariant, string>> = {
  brand: "xl:grid-cols-4",
  community: "xl:grid-cols-5",
};

/**
 * Internal payload shape covering BOTH lenses: the brand response carries
 * `payouts`/`cycles`/`cycleId`; the community response (money-free) carries
 * `members` instead. Tiles/tabs render strictly off the variant, so a missing
 * optional key is never dereferenced.
 */
interface OverviewPayload {
  range: BrandOverviewRange;
  start: string | null;
  end: string | null;
  videos: { total: number; byPlatform: OverviewPlatformSplit };
  views: { total: number; byPlatform: OverviewPlatformSplit };
  audience: { total: number; byPlatform: OverviewPlatformSplit };
  deltas: BrandOverviewData["deltas"];
  cycleId?: string | null;
  payouts?: OverviewPayouts;
  cycles?: OverviewCycleOption[];
  members?: { total: number };
}

// ───────────────────────────── range selector ─────────────────────────────

/** Plain (non-dropdown) range tabs, in display order. */
const RANGE_TABS: ReadonlyArray<{ value: BrandOverviewRange; label: string }> = [
  { value: "all", label: "All time" },
  { value: "day", label: "Day" },
  { value: "week", label: "Week" },
  { value: "month", label: "Month" },
];

/** Comparison caption under a delta pill, per trailing range. */
const DELTA_CAPTION: Partial<Record<BrandOverviewRange, string>> = {
  day: "vs. prior 24 hours",
  week: "vs. prior 7 days",
  month: "vs. prior 30 days",
};

/** "Jun 1 – Jun 14, 2026" label for a pay cycle's period. */
function fmtCycleLabel(startIso: string, endIso: string): string {
  const fmt = (iso: string, withYear: boolean) =>
    new Date(iso).toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
      ...(withYear ? { year: "numeric" } : {}),
      timeZone: "UTC",
    });
  return `${fmt(startIso, false)} to ${fmt(endIso, true)}`;
}

interface RangeSelectorProps {
  range: BrandOverviewRange;
  onRange: (r: BrandOverviewRange) => void;
  cycles: readonly OverviewCycleOption[];
  cycleId: string | null;
  onCycle: (id: string) => void;
  disabled?: boolean;
  /** Render the "Cycle ▾" pay-cycle tab (brand only — a pay cycle is a money
   *  construct, so the community variant never offers it). */
  showCycle?: boolean;
}

/**
 * Segmented "All time · Day · Week · Month · [Cycle ▾ ·] Custom" control. The
 * Cycle tab (brand only) opens a dropdown of the brand's pay cycles (current
 * first, labeled by date range); picking one activates the cycle range.
 * Styled after the BrandTopVideosSection RangeTabs.
 */
function RangeSelector({
  range,
  onRange,
  cycles,
  cycleId,
  onCycle,
  disabled,
  showCycle = true,
}: RangeSelectorProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

  // Close the cycle menu on any outside press.
  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenuOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [menuOpen]);

  const tabCls = (active: boolean) =>
    `rounded-md px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)] ${
      active
        ? "bg-[var(--surface)] text-themed shadow-sm"
        : "text-themed-muted hover:text-themed"
    }`;

  return (
    <div
      role="group"
      aria-label="Overview range"
      className={`flex flex-wrap items-center gap-1 rounded-lg surface-secondary p-0.5 transition-opacity ${
        disabled ? "pointer-events-none opacity-60" : ""
      }`}
    >
      {RANGE_TABS.map((t) => (
        <button
          key={t.value}
          type="button"
          aria-pressed={range === t.value}
          onClick={() => onRange(t.value)}
          className={tabCls(range === t.value)}
        >
          {t.label}
        </button>
      ))}

      {/* Cycle ▾ — dropdown of the brand's pay cycles (current first).
          Brand-only: the community variant hides the tab entirely. */}
      {showCycle && (
      <div className="relative" ref={menuRef}>
        <button
          type="button"
          aria-pressed={range === "cycle"}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen((open) => !open)}
          className={`inline-flex items-center gap-1 ${tabCls(range === "cycle")}`}
        >
          Cycle
          <ChevronDown className="h-3 w-3" aria-hidden />
        </button>
        {menuOpen && (
          <div
            role="menu"
            aria-label="Pay cycles"
            className="absolute right-0 top-full z-20 mt-1 max-h-72 w-60 overflow-y-auto rounded-lg border border-themed bg-[var(--surface)] p-1 shadow-lg"
          >
            {cycles.length === 0 ? (
              <p className="px-2.5 py-2 text-xs text-themed-dim">
                No pay cycles yet
              </p>
            ) : (
              cycles.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    onCycle(c.id);
                    setMenuOpen(false);
                  }}
                  className={`flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-[var(--surface-hover)] ${
                    range === "cycle" && cycleId === c.id
                      ? "font-semibold text-themed"
                      : "text-themed-muted"
                  }`}
                >
                  <span className="min-w-0">
                    <span className="block truncate nums">
                      {fmtCycleLabel(c.periodStart, c.periodEnd)}
                    </span>
                    {c.campaignName && (
                      <span className="block truncate text-[10px] text-themed-dim">
                        {c.campaignName}
                      </span>
                    )}
                  </span>
                  {c.status === "OPEN" && (
                    <span className="shrink-0 rounded-full bg-[color-mix(in_srgb,var(--color-success)_12%,transparent)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--color-success)]">
                      Current
                    </span>
                  )}
                </button>
              ))
            )}
          </div>
        )}
      </div>
      )}

      <button
        type="button"
        aria-pressed={range === "custom"}
        onClick={() => onRange("custom")}
        className={tabCls(range === "custom")}
      >
        Custom
      </button>
    </div>
  );
}

interface CustomRangePickerProps {
  start: string;
  end: string;
  onStart: (v: string) => void;
  onEnd: (v: string) => void;
  disabled?: boolean;
}

/** Native start–end date inputs shown only when the `custom` tab is active. */
function CustomRangePicker({
  start,
  end,
  onStart,
  onEnd,
  disabled,
}: CustomRangePickerProps) {
  const inputCls =
    "rounded-md border border-themed bg-[var(--surface-secondary)] px-2 py-1 text-xs text-themed focus:outline-none focus:ring-1 focus:ring-[var(--ring)] disabled:opacity-60";
  return (
    <div className="flex flex-wrap items-center gap-2">
      <label className="flex items-center gap-1.5 text-xs text-themed-dim">
        <span>From</span>
        <input
          type="date"
          aria-label="Overview custom range start"
          value={start}
          max={end || undefined}
          disabled={disabled}
          onChange={(e) => onStart(e.target.value)}
          className={inputCls}
        />
      </label>
      <label className="flex items-center gap-1.5 text-xs text-themed-dim">
        <span>To</span>
        <input
          type="date"
          aria-label="Overview custom range end"
          value={end}
          min={start || undefined}
          disabled={disabled}
          onChange={(e) => onEnd(e.target.value)}
          className={inputCls}
        />
      </label>
    </div>
  );
}

// ─────────────────────────────── tiles ────────────────────────────────────

/** One IG/TT/YT(/FB) chip row under a tile's headline number. The Facebook
 *  chip appears only when its value is non-zero (an older payload may omit
 *  the key entirely), so FB-less brands see the exact pre-FB chip row. */
function PlatformChips({
  split,
  format = fmtCompact,
}: {
  split: OverviewPlatformSplit;
  format?: (n: number) => string;
}) {
  const chipCls =
    "inline-flex items-center gap-1 rounded-full surface-secondary px-2 py-0.5 text-[11px] font-medium text-themed-muted nums";
  const iconCls = "h-3 w-3";
  const facebook = split.FACEBOOK ?? 0;
  return (
    <div className="mt-3 flex flex-wrap items-center gap-1.5">
      <span className={chipCls} aria-label={`Instagram ${format(split.INSTAGRAM)}`}>
        <InstagramIcon className={`${iconCls} text-instagram`} />
        {format(split.INSTAGRAM)}
      </span>
      <span className={chipCls} aria-label={`TikTok ${format(split.TIKTOK)}`}>
        <TikTokIcon
          className={`${iconCls} text-[var(--color-tiktok-accent)]`}
        />
        {format(split.TIKTOK)}
      </span>
      <span className={chipCls} aria-label={`YouTube ${format(split.YOUTUBE)}`}>
        <YouTubeIcon className={`${iconCls} text-[var(--color-danger)]`} />
        {format(split.YOUTUBE)}
      </span>
      {facebook > 0 && (
        <span className={chipCls} aria-label={`Facebook ${format(facebook)}`}>
          <FacebookIcon
            className={`${iconCls} text-[var(--chart-facebook)]`}
          />
          {format(facebook)}
        </span>
      )}
    </div>
  );
}

interface OverviewTileProps {
  label: string;
  value: string;
  icon: ComponentType<{ className?: string }>;
  /** What this tile is ABOUT. Decides the icon colour — see
   *  docs/design/NOTION-LAYER.md, "Icon colour is identity". */
  meaning: IconMeaning;
  /** Mount-stagger index. */
  index: number;
  /** ▲/▼ delta (trailing ranges) — null renders the static caption instead. */
  delta: { deltaPct: number | null; direction: "up" | "down" | "flat" } | null;
  /** Static caption under a delta-less tile. */
  caption: string;
  /** Chips row (per-platform split or paid/pending). */
  children?: React.ReactNode;
  cardKey?: string;
}

/**
 * One Overview tile.
 *
 * RIPPLE x LINEAR redesign: this carried THREE decorative devices per tile —
 * a 3px coloured bar across the top, a blurred coloured glow blob behind the
 * corner, and a tinted icon chip — and each tile picked a DIFFERENT hue, so
 * the community band opened on four blues and a green. Spec §5 has no glows,
 * §6 keeps chromatic fill for the one action on the view, and §8 removes
 * ornament that carries nothing. A KPI's identity is its label and its number.
 *
 * `accent` named the series each tile belonged to but stopped painting
 * anything, because the hues were picked per-tile and the community band
 * opened on four blues and a green — variety, carrying nothing.
 *
 * It is now `meaning`, and colour comes back in the one place it earns its
 * keep: the corner glyph, at the same 3.5 size, from the shared map. No bar,
 * no glow, no chip. Members and Audience are BOTH `people` and therefore the
 * same colour — under the old prop they were deliberately given different
 * hues so the roster tile would not "spend" the members hue twice, which is
 * exactly the rotation the map exists to stop.
 */
function OverviewTile({
  label,
  value,
  icon: Icon,
  meaning,
  index,
  delta,
  caption,
  children,
  cardKey,
}: OverviewTileProps) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 16 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{
        duration: 0.45,
        ease: [0.16, 1, 0.3, 1],
        delay: index * 0.07,
      }}
      data-testid="overview-tile"
      data-dashboard-card={cardKey}
      className="chart-card relative flex flex-col overflow-hidden p-4 sm:p-5"
    >
      <div className="flex items-start justify-between gap-2">
        <p className="text-micro uppercase text-themed-muted">{label}</p>
        <MeaningIcon meaning={meaning} icon={Icon} className="h-3.5 w-3.5" />
      </div>

      <p className="nums text-heading-2 mt-2.5 text-themed">{value}</p>

      {children}

      <div className="mt-2.5 flex items-center gap-2">
        {delta ? (
          <>
            <DeltaPill direction={delta.direction} deltaPct={delta.deltaPct} />
            <span className="text-label text-themed-dim">
              {delta.deltaPct === null ? "new this period" : caption}
            </span>
          </>
        ) : (
          <span className="text-label text-themed-dim">{caption}</span>
        )}
      </div>
    </motion.div>
  );
}

// ─────────────────────────────── section ──────────────────────────────────

interface BrandOverviewSectionProps {
  /**
   * Org lens. `"brand"` (default — existing behavior, byte-identical) fetches
   * `/api/brand/overview` and renders Videos · Views · Audience · Payouts with
   * the Cycle ▾ tab. `"community"` fetches the leader-gated
   * `/api/community/overview` and renders Members · Videos · Views · Audience ·
   * Payouts with no Cycle tab (a pay CYCLE is a money construct the community
   * lens never offers — the leader-only payouts TOTAL still renders, exactly
   * like the brand's).
   */
  variant?: OverviewVariant;
  /** Emits the active, complete period whenever this component fires a fetch. */
  onPeriodChange?: (period: BrandOverviewPeriod) => void;
  /** Org-hidden overview tiles. Off omits that tile; siblings reflow. */
  hiddenCards?: ReadonlySet<string> | readonly string[];
}

function overviewGridClass(count: number): string {
  if (count <= 1) return "xl:grid-cols-1";
  if (count === 2) return "xl:grid-cols-2";
  if (count === 3) return "xl:grid-cols-3";
  if (count === 4) return "xl:grid-cols-4";
  return "xl:grid-cols-5";
}

export function BrandOverviewSection({
  variant = "brand",
  onPeriodChange,
  hiddenCards,
}: BrandOverviewSectionProps = {}) {
  const isCommunity = variant === "community";
  const hidden = hiddenCards instanceof Set
    ? hiddenCards
    : new Set(hiddenCards ?? []);
  const showMembers = isCommunity && !hidden.has("heroMembers");
  const showVideos = !hidden.has("heroVideos");
  const showViews = !hidden.has("heroViews");
  const showAudience = !hidden.has("overviewAudience");
  const showPayouts = !hidden.has("overviewPayouts");
  const visibleTileCount =
    Number(showMembers) +
    Number(showVideos) +
    Number(showViews) +
    Number(showAudience) +
    Number(showPayouts);
  const endpoint = isCommunity
    ? "/api/community/overview"
    : "/api/brand/overview";
  const [range, setRange] = useState<BrandOverviewRange>("all");
  const [cycleId, setCycleId] = useState<string | null>(null);
  const [customStart, setCustomStart] = useState("");
  const [customEnd, setCustomEnd] = useState("");
  const [data, setData] = useState<OverviewPayload | null>(null);
  // The range the current `data` payload was fetched for — captions and pills
  // must describe the numbers on screen, not the freshly clicked tab.
  const [dataRange, setDataRange] = useState<BrandOverviewRange>("all");
  const [error, setError] = useState("");
  const [isLoading, setIsLoading] = useState(true);
  // Monotonic request id — a slow earlier range fetch can't overwrite a newer
  // one (rapid tab toggling): only the latest request applies its result.
  const requestIdRef = useRef(0);

  const customReady = Boolean(customStart && customEnd);
  // The selected range can't fetch yet (custom missing a date, cycle unpicked)
  // — the tiles still show the prior range, so they must read as stale.
  const awaitingInput =
    (range === "custom" && !customReady) || (range === "cycle" && !cycleId);

  /** Fetch the overview for the active range (no-op until the range's inputs
   *  are complete: custom needs both dates, cycle needs a picked cycle). */
  const load = useCallback(async () => {
    if (range === "custom" && !customReady) return;
    if (range === "cycle" && !cycleId) return;
    const reqId = ++requestIdRef.current;
    setIsLoading(true);
    try {
      const params = new URLSearchParams({ range });
      const period: BrandOverviewPeriod =
        range === "custom"
          ? { range, start: customStart, end: customEnd, cycleId: null }
          : range === "cycle"
            ? { range, start: "", end: "", cycleId }
            : { range, start: "", end: "", cycleId: null };
      if (range === "custom") {
        params.set("start", customStart);
        params.set("end", customEnd);
      }
      if (range === "cycle" && cycleId) {
        params.set("cycleId", cycleId);
      }
      onPeriodChange?.(period);
      const res = await fetch(`${endpoint}?${params.toString()}`);
      if (!res.ok) {
        const body = await res
          .json()
          .catch(() => ({ error: "Request failed" }));
        throw new Error(body.error ?? `HTTP ${res.status}`);
      }
      const json: OverviewPayload = await res.json();
      if (reqId !== requestIdRef.current) return; // superseded by a newer load
      setData(json);
      setDataRange(range);
      setError("");
    } catch (err: unknown) {
      if (reqId !== requestIdRef.current) return; // stale failure — ignore
      setError(err instanceof Error ? err.message : "Failed to load overview");
    } finally {
      if (reqId === requestIdRef.current) setIsLoading(false);
    }
  }, [
    endpoint,
    range,
    cycleId,
    customReady,
    customStart,
    customEnd,
    onPeriodChange,
  ]);

  // Mount + every (complete) range change.
  useEffect(() => {
    void load();
  }, [load]);

  // The cycles list rides along on every response, so the dropdown stays
  // populated across range switches (and through a custom-incomplete state).
  const cycles = data?.cycles ?? [];

  const selector = (
    <RangeSelector
      range={range}
      onRange={setRange}
      cycles={cycles}
      cycleId={cycleId}
      onCycle={(id) => {
        setCycleId(id);
        setRange("cycle");
      }}
      disabled={isLoading && data !== null}
      // Money-free community lens: no pay-cycle tab.
      showCycle={!isCommunity}
    />
  );

  // Captions follow the range the data was FETCHED for — while a new range's
  // fetch is in flight (or its inputs are incomplete) the old payload stays on
  // screen, so its captions must keep describing the old range.
  const deltaCaption = DELTA_CAPTION[dataRange] ?? "";

  return (
    <section className="space-y-4">
      {/* Heading + range selector (reference: "Overview" row with the
          All Time · Current Cycle ▾ · Custom control on the right). */}
      {/* The rule and the eyebrow were BOTH painted in the accent, which made
          a decorative section header louder than the page's real button.
          Neutral hairline + muted mono caps — byte-identical to the Trends
          band's heading below it (charts/TrendsSection), so the two bands
          read as one system. */}
      <div className="flex flex-wrap items-center gap-3">
        <span
          aria-hidden
          className="h-8 w-1 rounded-full"
          style={{ background: "var(--border-strong)" }}
        />
        <div>
          <p className="font-mono text-[11px] font-medium uppercase tracking-[0.16em] text-themed-dim">
            Overview
          </p>
          <h2 className="text-body-sm text-themed">
            {isCommunity ? "Community at a glance" : "UGC Deal at a glance"}
          </h2>
        </div>
        <div className="ml-auto shrink-0">{selector}</div>
      </div>

      {range === "custom" && (
        <div>
          <CustomRangePicker
            start={customStart}
            end={customEnd}
            onStart={setCustomStart}
            onEnd={setCustomEnd}
            disabled={isLoading && data !== null}
          />
          {!customReady && (
            <p className="mt-2 text-xs text-themed-dim">
              Pick a start and end date to see metrics for that range.
            </p>
          )}
        </div>
      )}

      {error ? (
        <div className="chart-card flex flex-col items-center justify-center p-8 text-center">
          <AlertOctagon className="mb-2 h-6 w-6 text-[var(--color-danger)]" />
          <p className="text-sm text-themed-muted">{error}</p>
          <button
            type="button"
            onClick={() => void load()}
            className="mt-3 inline-flex items-center gap-2 rounded-md surface-secondary px-3 py-1.5 text-xs font-medium text-themed hover:bg-[var(--surface-hover)]"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Retry
          </button>
        </div>
      ) : !data ? (
        <div
          aria-busy="true"
          aria-label="Loading overview"
          className={`grid grid-cols-1 gap-4 sm:grid-cols-2 ${overviewGridClass(visibleTileCount)}`}
        >
          {/* One skeleton per visible tile so hide+reflow cannot leave a
              trailing empty column. */}
          {Array.from({ length: visibleTileCount }).map((_, i) => (
            <div
              key={i}
              data-testid="overview-skeleton"
              className="chart-card skeleton-shimmer h-[150px]"
            />
          ))}
        </div>
      ) : (
        <div
          aria-busy={isLoading || awaitingInput}
          className={`grid grid-cols-1 gap-4 transition-opacity sm:grid-cols-2 ${
            overviewGridClass(visibleTileCount)
          } ${isLoading || awaitingInput ? "opacity-60" : ""}`}
        >
          {/* COMMUNITY-only lead tile: the roster headline (a point-in-time
              snapshot — membership isn't range-filtered here, so no delta).
              It is the 5th tile the community lens adds on top of the brand's
              four (hence TILE_COUNT.community === 5). */}
          {showMembers && (
            <OverviewTile
              label="Members"
              value={fmtCompact(data.members?.total ?? 0)}
              icon={Users}
              meaning="people"
              index={0}
              delta={null}
              caption="current roster"
              cardKey="heroMembers"
            />
          )}

          {showVideos && (
          <OverviewTile
            label="Videos"
            value={fmtCompact(data.videos.total)}
            icon={Video}
            meaning="content"
            index={isCommunity ? 1 : 0}
            delta={data.deltas?.videos ?? null}
            caption={data.deltas ? deltaCaption : "posted in range"}
            cardKey="heroVideos"
          >
            <PlatformChips split={data.videos.byPlatform} />
          </OverviewTile>
          )}

          {showViews && (
          <OverviewTile
            label="Views"
            value={fmtCompact(data.views.total)}
            icon={Eye}
            meaning="performance"
            index={isCommunity ? 2 : 1}
            delta={data.deltas?.views ?? null}
            caption={data.deltas ? deltaCaption : "total reach in range"}
            cardKey="heroViews"
          >
            <PlatformChips split={data.views.byPlatform} />
          </OverviewTile>
          )}

          {/* Audience is a point-in-time snapshot (follower history isn't
              stored) — same number on every range, so no delta. */}
          {showAudience && (
          <OverviewTile
            label="Audience"
            value={fmtCompact(data.audience.total)}
            icon={isCommunity ? UsersRound : Users}
            // Members and Audience are both PEOPLE, so they wear the same
            // colour in both lenses. The old prop split them purely to avoid
            // repeating a hue, which is the rotation the map forbids.
            meaning="people"
            index={isCommunity ? 3 : 2}
            delta={null}
            caption="current followers"
            cardKey="overviewAudience"
          >
            <PlatformChips split={data.audience.byPlatform} />
          </OverviewTile>
          )}

          {/* Payouts — ONE tile for BOTH lenses (it used to be two forks that
              behaved differently on a payload with no `payouts`: brand showed
              $0, community DROPPED the tile and left a hole in the 5-column
              grid the skeleton had already filled). Both now render the zero
              tile: the number is genuinely $0 (nothing paid / nothing earned),
              and a stable tile count is what keeps the band from re-flowing
              between the skeleton and the settled state.
              Community: leader-only — that route is requireCommunityLeader-
              gated and the member-facing lens never renders this section. */}
          {showPayouts && (
          <OverviewTile
            label="Payouts"
            value={fmtCurrency(data.payouts?.total ?? 0)}
            icon={Wallet}
            meaning="money"
            index={isCommunity ? 4 : 3}
            delta={null}
            caption={
              isCommunity ? "total earned by members" : "paid + pending in range"
            }
            cardKey="overviewPayouts"
          >
            {/* Payments are per-creator, not per-platform — the split here is
                settlement state instead of platform chips. */}
            <div className="mt-3 flex flex-wrap items-center gap-1.5">
              <span className="inline-flex items-center gap-1 rounded-full bg-[color-mix(in_srgb,var(--color-success)_12%,transparent)] px-2 py-0.5 text-[11px] font-medium text-[var(--color-success)] nums">
                Paid {fmtCurrency(data.payouts?.paid ?? 0)}
              </span>
              <span className="inline-flex items-center gap-1 rounded-full bg-[color-mix(in_srgb,var(--color-warning)_12%,transparent)] px-2 py-0.5 text-[11px] font-medium text-[var(--color-warning)] nums">
                Pending {fmtCurrency(data.payouts?.pending ?? 0)}
              </span>
            </div>
          </OverviewTile>
          )}
        </div>
      )}
    </section>
  );
}
