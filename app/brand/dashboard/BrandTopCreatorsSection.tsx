"use client";

/**
 * BrandTopCreators — the brand dashboard's TOP CREATORS card, rendered
 * SIDE-BY-SIDE with {@link BrandTopVideos} (owner: "you use to have the top
 * creators next to the top videos. I kinda want to see who is the top creator
 * of the day week month custom just like the Top videos").
 *
 * Mirrors the Top-Videos controls exactly: Day/Week/Month/All/Custom range
 * tabs, custom start/end date picker, "Show more" cursor pagination, monotonic
 * request-id guards. The parent supplies the fetcher wired to
 * `/api/brand/top-creators` (brand-scoped server-side, #244) with the top-5
 * page size; ranking is total in-range PlatformPost views (de-duped per
 * UnifiedVideo, markedIrrelevantAt null — the brand lens).
 *
 * CLICK-THROUGHS (owner: "click on... their account on the top creator
 * list"): each per-platform handle chip is an anchor to the creator's PUBLIC
 * PROFILE on that platform (new tab), via the shared `getPlatformProfileUrl`
 * builder — a creator on several platforms gets one chip per account. When no
 * public URL is constructible the chip renders as a plain non-link. The row
 * itself stays inert (it never navigated in-app, so nothing is hijacked, and
 * a row-level link would be ambiguous across multiple accounts).
 *
 * Client-safe: imports only React/lucide + client-safe types + the chart-kit
 * shell/formatters (never the `@/lib/community` server barrel).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, Trophy, Users } from "lucide-react";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { getPlatformProfileUrl } from "@/lib/platform-display";
import type {
  TopCreator,
  TopCreatorAccount,
  TopCreatorsPage,
  TopVideosRange,
} from "@/lib/community/dashboard-types";
import {
  TikTokIcon,
  InstagramIcon,
  YouTubeIcon,
  FacebookIcon,
} from "@/components/ui/PlatformIcon";
import {
  ChartCard,
  ChartEmpty,
  fmtCompact,
  PLATFORM_LABELS,
} from "@/app/community/dashboard/charts/chart-kit";

/**
 * Fetch one page of top creators. The PARENT owns the network call (it knows
 * the brand endpoint + page size); this card only drives the range tabs /
 * custom picker / Show-more and renders the returned page.
 */
export type FetchTopCreators = (args: {
  range: TopVideosRange;
  start?: string;
  end?: string;
  offset: number;
}) => Promise<TopCreatorsPage>;

/** Range-tab presets, in display order. `custom` reveals the date-range picker. */
const RANGE_TABS: ReadonlyArray<{ value: TopVideosRange; label: string }> = [
  { value: "day", label: "Day" },
  { value: "week", label: "Week" },
  { value: "month", label: "Month" },
  { value: "all", label: "All time" },
  { value: "custom", label: "Custom" },
];

interface RangeTabsProps {
  value: TopVideosRange;
  onChange: (r: TopVideosRange) => void;
  disabled?: boolean;
}

/** Segmented Day/Week/Month/All/Custom control — same chrome as Top Videos. */
function RangeTabs({ value, onChange, disabled }: RangeTabsProps) {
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

interface CustomRangePickerProps {
  start: string;
  end: string;
  onStart: (v: string) => void;
  onEnd: (v: string) => void;
  disabled?: boolean;
}

/** Native start/end date inputs shown only when the `custom` tab is active. */
function CustomRangePicker({
  start,
  end,
  onStart,
  onEnd,
  disabled,
}: CustomRangePickerProps) {
  const inputCls =
    "rounded-md border border-themed bg-[var(--surface-secondary)] px-2 py-1 text-xs text-themed focus:outline-none focus:ring-1 focus:ring-[var(--chart-3)] disabled:opacity-60";
  return (
    <div className="flex flex-wrap items-center gap-2">
      <label className="flex items-center gap-1.5 text-xs text-themed-dim">
        <span>From</span>
        <input
          type="date"
          aria-label="Top creators custom range start"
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
          aria-label="Top creators custom range end"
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

export interface BrandTopCreatorsProps {
  fetchTopCreators: FetchTopCreators;
}

/**
 * BRAND Top-Creators card with Day/Week/Month/All/Custom range tabs, a custom
 * date-range picker, and "Show more" pagination — the creator-level companion
 * to {@link BrandTopVideos}, sharing its state machine: a monotonic request id
 * guards against a slow earlier range resolving after a newer one, and "Show
 * more" appends the next batch via the server `nextOffset` cursor. Unlike Top
 * Videos there is no baked-in seed, so page 0 of the all-time ranking loads on
 * mount.
 */
export function BrandTopCreators({ fetchTopCreators }: BrandTopCreatorsProps) {
  const [range, setRange] = useState<TopVideosRange>("all");
  const [customStart, setCustomStart] = useState("");
  const [customEnd, setCustomEnd] = useState("");
  const [creators, setCreators] = useState<TopCreator[]>([]);
  const [nextOffset, setNextOffset] = useState<number | null>(null);
  const [total, setTotal] = useState<number | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  // INITIAL-load error (mount / range switch / retry) replaces the card body
  // with an error + Retry; an APPEND ("Show more") failure keeps the loaded
  // list and surfaces inline instead — same split as Top Videos.
  const [error, setError] = useState("");
  const [appendError, setAppendError] = useState("");
  const requestIdRef = useRef(0);

  const customReady = Boolean(customStart && customEnd);

  /**
   * Load page 0 for the active range (replaces the list), or append the next
   * batch (`append: true`, uses the live cursor). Custom needs both dates.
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

  // Fetch page 0 on mount and whenever the range (or a complete custom range)
  // changes. No baked-in seed exists for this card, so the mount run is real.
  useEffect(() => {
    if (range === "custom" && !customReady) return;
    void load({ append: false });
    // `load` intentionally omitted — refetch on range/custom-bounds change,
    // not on every cursor mutation (which `load` closes over).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [range, customStart, customEnd]);

  const showCount = creators.length;
  const subtitle =
    total != null
      ? `Ranked by views · showing ${showCount} of ${total}`
      : "Ranked by views on your campaign";

  return (
    <ChartCard
      title="Top creators"
      subtitle={subtitle}
      icon={Trophy}
      accent="var(--chart-3)"
      height="auto"
      delay={0.05}
      action={
        <RangeTabs value={range} onChange={setRange} disabled={isLoading} />
      }
    >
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
      ) : creators.length === 0 && isLoading ? (
        // First page still in flight (mount / range switch) — quiet spinner
        // instead of flashing the empty state before data lands.
        <div
          className="flex items-center justify-center py-12"
          aria-label="Loading top creators"
        >
          <RippleLoader variant="inline" />
        </div>
      ) : creators.length === 0 ? (
        <ChartEmpty
          icon={Users}
          message={
            range === "custom" && !customReady
              ? "Choose a date range"
              : "No creator activity in this range"
          }
          hint={
            range === "custom" && !customReady
              ? undefined
              : "Try a wider range to rank your creators."
          }
        />
      ) : (
        <>
          {/* Ranked rows: rank · avatar · name/email/per-platform handles ·
              views + video count. Rank continues across "Show more" pages. */}
          <ol className="space-y-1">
            {creators.map((c, i) => (
              <TopCreatorRankedRow
                key={c.creatorId}
                creator={c}
                rank={i + 1}
              />
            ))}
          </ol>
          {/* Inline APPEND error — a failed "Show more" keeps the loaded list
              above and surfaces here with a retry, instead of wiping the card. */}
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
    </ChartCard>
  );
}

/** Platform icon + tint class per platform for the handle chips. */
function accountChipParts(platform: TopCreatorAccount["platform"]): {
  Icon: typeof TikTokIcon;
  tint: string;
} {
  if (platform === "TIKTOK") {
    return { Icon: TikTokIcon, tint: "text-[var(--color-tiktok-accent)]" };
  }
  if (platform === "INSTAGRAM") {
    return { Icon: InstagramIcon, tint: "text-instagram" };
  }
  if (platform === "FACEBOOK") {
    return { Icon: FacebookIcon, tint: "text-[var(--chart-facebook)]" };
  }
  return { Icon: YouTubeIcon, tint: "text-red-600 dark:text-red-400" };
}

/**
 * One connected-account chip: platform icon + @handle in the platform color.
 * An ANCHOR to the creator's public profile on that platform when the URL is
 * constructible (new tab); a plain span otherwise — never a broken link.
 */
function AccountHandle({ account }: { account: TopCreatorAccount }) {
  const { Icon, tint } = accountChipParts(account.platform);
  // Server-resolved URL (YouTube channel id / TikTok permalink handle); fall
  // back to the username builder for any payload missing it.
  const profileUrl =
    account.profileUrl ??
    getPlatformProfileUrl(account.platform, account.username);
  const inner = (
    <>
      <Icon className="h-3 w-3 shrink-0" />
      <span className="truncate">@{account.username}</span>
    </>
  );
  if (!profileUrl) {
    return (
      <span
        className={`inline-flex min-w-0 items-center gap-1 text-[11px] font-medium ${tint}`}
      >
        {inner}
      </span>
    );
  }
  return (
    <a
      href={profileUrl}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={`Open @${account.username} on ${
        PLATFORM_LABELS[account.platform] ?? account.platform
      }`}
      className={`inline-flex min-w-0 items-center gap-1 rounded text-[11px] font-medium transition-opacity hover:opacity-80 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--chart-3)] ${tint}`}
    >
      {inner}
    </a>
  );
}

/**
 * One ranked Top-Creators row: rank number · avatar · name / email /
 * per-platform handle chips (each a profile link) · right-aligned views +
 * de-duped video count.
 */
function TopCreatorRankedRow({
  creator,
  rank,
}: {
  creator: TopCreator;
  rank: number;
}) {
  return (
    <li className="flex items-center gap-3 rounded-xl px-2 py-2 transition-colors hover:bg-[var(--surface-hover)]">
      {/* Rank — plain muted number, matching the Top Videos rows. */}
      <span
        aria-label={`rank ${rank}`}
        className="w-5 shrink-0 text-center text-sm font-semibold tabular-nums text-themed-dim"
      >
        {rank}
      </span>

      {/* Avatar. */}
      {creator.image ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={creator.image}
          alt={creator.name ?? "Creator"}
          loading="lazy"
          className="h-9 w-9 shrink-0 rounded-full object-cover"
        />
      ) : (
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full surface-secondary text-xs font-bold text-themed-muted">
          {(creator.name ?? "?")[0]?.toUpperCase()}
        </div>
      )}

      {/* Identity: name · email · platform-handle chips. */}
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-semibold text-themed">
          {creator.name ?? "Unknown creator"}
        </p>
        {creator.email && (
          <p className="truncate text-[11px] text-themed-dim">
            {creator.email}
          </p>
        )}
        {creator.accounts.length > 0 && (
          <p className="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
            {creator.accounts.map((a) => (
              <AccountHandle key={`${a.platform}:${a.username}`} account={a} />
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
