"use client";

/**
 * Brand dashboard — TOP CREATORS section.
 *
 * Ranks the brand's creators by VIEWS for a selectable Day / Week / Month / All
 * / Custom range, MIRRORING the Top-Videos controls: segmented range tabs, a
 * custom start–end date picker, and "Show more" offset pagination. Each "Show
 * more" appends the next batch via the server `nextOffset` cursor; a monotonic
 * request id guards against a slow earlier range resolving after a newer one
 * (rapid tab toggling).
 *
 * Brand-scoped end-to-end: the parent supplies a fetcher wired to
 * `/api/brand/top-creators`, which pins every post to this brand's campaign
 * accounts (#244). This component owns only its UI state + rendering.
 *
 * Client-safe: imports only React/lucide/framer-motion + client-safe types +
 * the chart-kit formatters (never the `@/lib/community` server barrel).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { motion } from "framer-motion";
import { Trophy, Loader2, Users } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import {
  TikTokIcon,
  InstagramIcon,
  YouTubeIcon,
} from "@/components/ui/PlatformIcon";
import type {
  TopCreator,
  TopCreatorsPage,
  TopVideosRange,
} from "@/lib/community/dashboard-types";
import { fmtCompact } from "@/app/community/dashboard/charts/chart-kit";

/**
 * Fetch one page of top creators. The PARENT owns the network call (it knows the
 * brand endpoint); this section only drives the range tabs / custom picker /
 * Show-more and renders the returned page.
 */
export type FetchTopCreators = (args: {
  range: TopVideosRange;
  start?: string;
  end?: string;
  offset: number;
}) => Promise<TopCreatorsPage>;

interface TopCreatorsSectionProps {
  fetchTopCreators: FetchTopCreators;
}

/** Range-tab presets, in display order. `custom` reveals the date-range picker. */
const RANGE_TABS: ReadonlyArray<{ value: TopVideosRange; label: string }> = [
  { value: "day", label: "Day" },
  { value: "week", label: "Week" },
  { value: "month", label: "Month" },
  { value: "all", label: "All time" },
  { value: "custom", label: "Custom" },
];

function RangeTabs({
  value,
  onChange,
  disabled,
}: {
  value: TopVideosRange;
  onChange: (r: TopVideosRange) => void;
  disabled?: boolean;
}) {
  return (
    <div
      role="group"
      aria-label="Top creators range"
      className={`flex flex-wrap items-center gap-1 rounded-lg surface-secondary p-0.5 transition-opacity ${
        disabled ? "pointer-events-none opacity-60" : ""
      }`}
    >
      {RANGE_TABS.map((t) => (
        <button
          key={t.value}
          type="button"
          aria-pressed={value === t.value}
          onClick={() => onChange(t.value)}
          className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
            value === t.value
              ? "bg-[var(--surface)] text-themed shadow-sm"
              : "text-themed-muted hover:text-themed"
          }`}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

function CustomRangePicker({
  start,
  end,
  onStart,
  onEnd,
  disabled,
}: {
  start: string;
  end: string;
  onStart: (v: string) => void;
  onEnd: (v: string) => void;
  disabled?: boolean;
}) {
  const inputCls =
    "rounded-md border border-themed bg-[var(--surface-secondary)] px-2 py-1 text-xs text-themed focus:outline-none focus:ring-1 focus:ring-blue-500 disabled:opacity-60";
  return (
    <div className="flex flex-wrap items-center gap-2">
      <label className="flex items-center gap-1.5 text-xs text-themed-dim">
        <span>From</span>
        <input
          type="date"
          aria-label="Custom range start"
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
          aria-label="Custom range end"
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

export function TopCreatorsSection({
  fetchTopCreators,
}: TopCreatorsSectionProps) {
  const [range, setRange] = useState<TopVideosRange>("all");
  const [customStart, setCustomStart] = useState("");
  const [customEnd, setCustomEnd] = useState("");
  const [creators, setCreators] = useState<TopCreator[]>([]);
  const [nextOffset, setNextOffset] = useState<number | null>(null);
  const [total, setTotal] = useState<number | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState("");
  const [appendError, setAppendError] = useState("");
  const requestIdRef = useRef(0);

  const customReady = Boolean(customStart && customEnd);

  /**
   * Load page 0 for the active range (replaces the list), or append the next
   * batch (`append: true`, uses the live cursor). Custom needs both dates.
   * Error handling splits by intent: an INITIAL load failing sets `error`
   * (full-card error + retry); an APPEND failing sets `appendError` (inline,
   * keeps the loaded list).
   */
  const load = useCallback(
    async (opts: { append: boolean }) => {
      if (range === "custom" && !customReady) return;
      const reqId = ++requestIdRef.current;
      const offset = opts.append ? nextOffset ?? 0 : 0;
      setIsLoading(true);
      if (opts.append) {
        setAppendError("");
      } else {
        setError("");
        setAppendError("");
      }
      try {
        const page = await fetchTopCreators({
          range,
          start: range === "custom" ? customStart : undefined,
          end: range === "custom" ? customEnd : undefined,
          offset,
        });
        if (reqId !== requestIdRef.current) return; // superseded by a newer load
        setCreators((prev) =>
          opts.append ? [...prev, ...page.creators] : page.creators,
        );
        setNextOffset(page.nextOffset);
        setTotal(page.total);
      } catch (err: unknown) {
        if (reqId !== requestIdRef.current) return;
        const message =
          err instanceof Error ? err.message : "Failed to load top creators";
        if (opts.append) setAppendError(message);
        else setError(message);
      } finally {
        if (reqId === requestIdRef.current) setIsLoading(false);
      }
    },
    [range, customReady, customStart, customEnd, nextOffset, fetchTopCreators],
  );

  // Refetch page 0 whenever the range (or a complete custom range) changes.
  useEffect(() => {
    if (range === "custom" && !customReady) return;
    void load({ append: false });
    // `load` intentionally omitted — refetch on range/custom-bounds change, not
    // on every cursor mutation (which `load` closes over).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [range, customStart, customEnd]);

  const showCount = creators.length;

  return (
    <motion.div
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.35, ease: "easeOut" }}
    >
      <GlassCard>
        <div className="mb-6 flex flex-wrap items-center gap-3 border-b border-themed pb-4">
          <Trophy className="h-5 w-5 text-amber-500 dark:text-amber-400" />
          <div>
            <h2 className="text-base font-semibold text-themed">Top Creators</h2>
            <p className="text-xs text-themed-dim">
              {total != null
                ? `Ranked by views · showing ${showCount} of ${total}`
                : "Ranked by views for the selected range"}
            </p>
          </div>
          <div className="ml-auto">
            <RangeTabs value={range} onChange={setRange} disabled={isLoading} />
          </div>
        </div>

        {range === "custom" && (
          <div className="mb-4">
            <CustomRangePicker
              start={customStart}
              end={customEnd}
              onStart={setCustomStart}
              onEnd={setCustomEnd}
              disabled={isLoading}
            />
            {!customReady && (
              <p className="mt-2 text-xs text-themed-dim">
                Pick a start and end date to see top creators for that range.
              </p>
            )}
          </div>
        )}

        {error ? (
          <div className="flex flex-col items-center justify-center py-10 text-center">
            <p className="text-sm text-themed-muted">{error}</p>
            <button
              type="button"
              onClick={() => void load({ append: false })}
              className="mt-3 rounded-md surface-secondary px-3 py-1.5 text-xs font-medium text-themed hover:bg-[var(--surface-hover)]"
            >
              Retry
            </button>
          </div>
        ) : creators.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-12 text-center">
            <Users className="mb-3 h-10 w-10 text-themed-dim" />
            <p className="text-sm text-themed-muted">
              {range === "custom" && !customReady
                ? "Choose a date range to rank your creators."
                : "No creator activity in this range. Try a wider range."}
            </p>
          </div>
        ) : (
          <>
            <ol className="space-y-2">
              {creators.map((c, i) => (
                <TopCreatorRow key={c.creatorId} creator={c} rank={i + 1} />
              ))}
            </ol>
            {appendError && (
              <div
                role="alert"
                className="mt-4 flex flex-wrap items-center justify-center gap-2 text-center"
              >
                <span className="text-xs text-themed-muted">{appendError}</span>
                <button
                  type="button"
                  onClick={() => void load({ append: true })}
                  disabled={isLoading}
                  className="rounded-md surface-secondary px-2.5 py-1 text-xs font-medium text-themed hover:bg-[var(--surface-hover)] disabled:opacity-60"
                >
                  Retry
                </button>
              </div>
            )}
            {nextOffset != null && (
              <div className="mt-4 flex justify-center">
                <button
                  type="button"
                  onClick={() => void load({ append: true })}
                  disabled={isLoading}
                  className="inline-flex items-center gap-2 rounded-lg surface-secondary px-4 py-2 text-sm font-medium text-themed transition-colors hover:bg-[var(--surface-hover)] disabled:opacity-60"
                >
                  {isLoading && <Loader2 className="h-4 w-4 animate-spin" />}
                  {isLoading ? "Loading…" : "Show more"}
                </button>
              </div>
            )}
          </>
        )}
      </GlassCard>
    </motion.div>
  );
}

/** One connected-account chip: platform icon + @handle in the platform color. */
function AccountHandle({
  account,
}: {
  account: TopCreator["accounts"][number];
}) {
  const cls = "h-3 w-3 shrink-0";
  if (account.platform === "TIKTOK") {
    return (
      <span className="inline-flex min-w-0 items-center gap-1 text-[11px] font-medium text-cyan-600 dark:text-cyan-400">
        <TikTokIcon className={cls} />
        <span className="truncate">@{account.username}</span>
      </span>
    );
  }
  if (account.platform === "INSTAGRAM") {
    return (
      <span className="inline-flex min-w-0 items-center gap-1 text-[11px] font-medium text-pink-600 dark:text-pink-400">
        <InstagramIcon className={cls} />
        <span className="truncate">@{account.username}</span>
      </span>
    );
  }
  return (
    <span className="inline-flex min-w-0 items-center gap-1 text-[11px] font-medium text-red-600 dark:text-red-400">
      <YouTubeIcon className={cls} />
      <span className="truncate">@{account.username}</span>
    </span>
  );
}

/**
 * One ranked Top-Creators row (owner-requested layout): rank number · avatar ·
 * name / email / platform-handle chips · right-aligned views + video count.
 */
function TopCreatorRow({
  creator,
  rank,
}: {
  creator: TopCreator;
  rank: number;
}) {
  return (
    <li className="flex items-center gap-3 rounded-xl px-2 py-2 transition-colors hover:bg-[var(--surface-hover)]">
      {/* Rank — plain muted number, like the reference. */}
      <span
        className="w-5 shrink-0 text-center text-sm font-semibold tabular-nums text-themed-dim"
        aria-label={`rank ${rank}`}
      >
        {rank}
      </span>

      {/* Avatar. */}
      {creator.image ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={creator.image}
          alt={creator.name ?? "Creator"}
          className="h-8 w-8 shrink-0 rounded-full object-cover"
        />
      ) : (
        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full surface-secondary text-xs font-bold text-themed-muted">
          {(creator.name ?? "?")[0]?.toUpperCase()}
        </div>
      )}

      {/* Identity: name · email · platform handles. */}
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-semibold text-themed">
          {creator.name ?? "Unknown Creator"}
        </p>
        {creator.email && (
          <p className="truncate text-[11px] text-themed-dim">{creator.email}</p>
        )}
        {creator.accounts.length > 0 && (
          <p className="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
            {creator.accounts.map((a) => (
              <AccountHandle
                key={`${a.platform}:${a.username}`}
                account={a}
              />
            ))}
          </p>
        )}
      </div>

      {/* Metrics — views dominant, video count quiet beneath. */}
      <div className="shrink-0 text-right">
        <p className="text-sm font-bold leading-tight tabular-nums text-themed">
          {fmtCompact(creator.views)}
        </p>
        <p className="text-[10px] leading-tight text-themed-dim">views</p>
        <p className="mt-0.5 text-[11px] tabular-nums text-themed-muted">
          {creator.videos.toLocaleString()} video
          {creator.videos === 1 ? "" : "s"}
        </p>
      </div>
    </li>
  );
}
