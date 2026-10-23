"use client";

/**
 * CreatorCadenceSection — the brand creator-detail "posting cadence" block.
 *
 *  - A Bars ↔ Calendar TOGGLE for the cadence visual. Calendar (the
 *    GitHub-style heatmap) is the default because it reads cadence at a glance;
 *    the existing bar view is kept as the alternate.
 *  - Posts-per-week / posts-per-month rollups under the calendar.
 *  - A date-filtered video list (Today / a specific Day / This week / This
 *    month) with views, engagement, thumbnail, platform and postedAt.
 *
 * Fetches GET /api/brand/creators/[id]/cadence. Client-safe: imports only the
 * reusable calendar component + client-safe cadence types — never the
 * @/lib/community server barrel.
 */
import { useCallback, useEffect, useState } from "react";
import {
  CalendarDays,
  BarChart3,
  Eye,
  Heart,
  Video,
  Instagram,
  Grid3x3,
} from "lucide-react";
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from "recharts";
import {
  TikTokIcon,
  YouTubeIcon,
  FacebookIcon,
} from "@/components/ui/PlatformIcon";
import { GlassCard } from "@/components/ui/GlassCard";
import { DateField } from "@/components/ui/DateField";
import { Spinner } from "@/components/ui/Spinner";
import { PostingCadenceCalendar } from "@/components/charts/PostingCadenceCalendar";
import type { CadenceData, DateRangePreset } from "@/lib/brand/creator-cadence";
import { loadedTerminalThumbPixel } from "@/lib/inspiration/thumbnail-proxy";
import { formatViewCount, formatCompactCount } from "@/lib/format-views";

interface CadenceVideo {
  videoId: string;
  platform: string;
  platforms: string[];
  views: number;
  engagement: number;
  thumbnail: string | null;
  postedAt: string;
}

interface CadenceResponse {
  cadence: CadenceData;
  videos: CadenceVideo[];
  filter: {
    preset: DateRangePreset;
    day: string | null;
    start: string;
    end: string;
  };
}

type View = "calendar" | "bars";

const PRESETS: { value: DateRangePreset; label: string }[] = [
  { value: "today", label: "Today" },
  { value: "day", label: "Pick a day" },
  { value: "week", label: "This week" },
  { value: "month", label: "This month" },
];

function fmtNum(n: number): string {
  // Unit ladder, carry rule and B tier live in formatCompactCount
  // (lib/format-views.ts). A private ladder here printed "1000.0K" for 999,950.
  return formatCompactCount(n);
}

function fmtDate(iso: string): string {
  // UTC to match the rest of the cadence stack (API ?day, buildCadence buckets,
  // and the calendar labels are all UTC) — so a video's row label can't show a
  // different day than the UTC day used for filtering for non-UTC viewers.
  return new Date(iso).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

/**
 * Today as "YYYY-MM-DD" in UTC.
 *
 * The whole cadence stack is UTC-day-keyed end-to-end: the API interprets
 * `?day=YYYY-MM-DD` as a UTC calendar day (`utcDayStart`), `buildCadence`
 * buckets posts by `toUtcDayKey`, and the calendar heatmap renders its labels
 * with `timeZone: "UTC"`. So the date picker MUST speak the same UTC day-key —
 * its default, its `max`, and the value we send all derive from this one
 * helper. That keeps the picker, the calendar, and the API on a single UTC
 * calendar, so the day a user picks is exactly the day whose videos they get
 * back (no local-vs-UTC off-by-one for users outside UTC).
 */
function todayUtcKey(): string {
  return new Date().toISOString().slice(0, 10);
}

/**
 * One cadence-row thumbnail. `thumbnail` now points at the self-heal
 * /api/thumbnail route, which answers total recovery failure with either HTTP
 * 404 (→ onError) or a 200 1×1 GIF placeholder (→ onLoad pixel check) — flip to
 * the Video glyph in both cases so an unhealable post never shows a broken img.
 */
function CadenceVideoThumb({ thumbnail }: { thumbnail: string | null }) {
  const [broken, setBroken] = useState(false);
  return (
    <div className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-lg surface-secondary">
      {thumbnail && !broken ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={thumbnail}
          alt=""
          onError={() => setBroken(true)}
          onLoad={(e) => {
            if (loadedTerminalThumbPixel(e.currentTarget)) setBroken(true);
          }}
          className="h-full w-full object-cover"
        />
      ) : (
        <Video className="h-5 w-5 text-themed-dim" />
      )}
    </div>
  );
}

export function CreatorCadenceSection({ creatorId }: { creatorId: string }) {
  const [data, setData] = useState<CadenceResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [view, setView] = useState<View>("calendar");
  const [preset, setPreset] = useState<DateRangePreset>("month");
  const [day, setDay] = useState<string>(todayUtcKey());

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({ preset });
      if (preset === "day") qs.set("day", day);
      const res = await fetch(
        `/api/brand/creators/${creatorId}/cadence?${qs.toString()}`,
      );
      if (!res.ok) throw new Error("load-failed");
      setData(await res.json());
    } catch {
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [creatorId, preset, day]);

  useEffect(() => {
    load();
  }, [load]);

  return (
    <GlassCard>
      <div className="mb-6 flex flex-col gap-3 border-b border-themed pb-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-3">
          <CalendarDays className="h-5 w-5 text-[var(--color-success)]" />
          <h2 className="text-base font-semibold text-themed">
            Posting Cadence
          </h2>
        </div>
        {/* Bars ↔ Calendar toggle */}
        <div
          role="group"
          aria-label="Cadence view"
          className="flex items-center gap-1 self-start rounded-lg surface-secondary p-0.5 sm:self-auto"
        >
          <button
            type="button"
            aria-pressed={view === "calendar"}
            onClick={() => setView("calendar")}
            className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
              view === "calendar"
                ? "bg-[var(--surface)] text-themed shadow-sm"
                : "text-themed-muted hover:text-themed"
            }`}
          >
            <Grid3x3 className="h-3.5 w-3.5" /> Calendar
          </button>
          <button
            type="button"
            aria-pressed={view === "bars"}
            onClick={() => setView("bars")}
            className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
              view === "bars"
                ? "bg-[var(--surface)] text-themed shadow-sm"
                : "text-themed-muted hover:text-themed"
            }`}
          >
            <BarChart3 className="h-3.5 w-3.5" /> Bars
          </button>
        </div>
      </div>

      {loading || !data ? (
        <div className="flex items-center justify-center py-12">
          <Spinner size="md" />
        </div>
      ) : (
        <>
          {/* Cadence summary chips */}
          <div className="mb-4 flex flex-wrap gap-2 text-xs">
            <SummaryChip
              label="Total posts"
              value={String(data.cadence.summary.totalPosts)}
            />
            <SummaryChip
              label="Active days"
              value={String(data.cadence.summary.activeDays)}
            />
            <SummaryChip
              label="Avg / week"
              value={String(data.cadence.summary.avgPerWeek)}
            />
            <SummaryChip
              label="Avg / month"
              value={String(data.cadence.summary.avgPerMonth)}
            />
          </div>

          {view === "calendar" ? (
            <PostingCadenceCalendar
              days={data.cadence.days}
              weeks={data.cadence.weeks}
              months={data.cadence.months}
              totalPosts={data.cadence.summary.totalPosts}
            />
          ) : (
            <ResponsiveContainer width="100%" height={240}>
              <BarChart
                data={data.cadence.days.map((d) => ({
                  date: d.date,
                  posts: d.count,
                }))}
              >
                <CartesianGrid strokeDasharray="3 3" stroke="var(--chart-grid)" />
                <XAxis
                  dataKey="date"
                  tick={{ fill: "var(--chart-axis)", fontSize: 11 }}
                  tickFormatter={(v: string) => v.slice(5)}
                  minTickGap={24}
                />
                <YAxis
                  allowDecimals={false}
                  tick={{ fill: "var(--chart-axis)", fontSize: 11 }}
                />
                <Tooltip
                  contentStyle={{
                    background: "var(--surface)",
                    border: "1px solid var(--glass-border)",
                    borderRadius: "var(--radius-control)",
                    color: "var(--glass-text)",
                    fontSize: "12px",
                  }}
                  formatter={(value) => [String(value ?? 0), "Posts"]}
                />
                <Bar
                  dataKey="posts"
                  fill="var(--chart-videos)"
                  radius={[4, 4, 0, 0]}
                />
              </BarChart>
            </ResponsiveContainer>
          )}

          {/* Date-filtered video list */}
          <div className="mt-8 border-t border-themed pt-6">
            <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <h3 className="text-sm font-semibold text-themed">
                Videos in range
              </h3>
              <div className="flex flex-wrap items-center gap-2">
                <div
                  role="group"
                  aria-label="Date range"
                  className="flex items-center gap-1 rounded-lg surface-secondary p-0.5"
                >
                  {PRESETS.map((p) => (
                    <button
                      key={p.value}
                      type="button"
                      aria-pressed={preset === p.value}
                      onClick={() => setPreset(p.value)}
                      className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                        preset === p.value
                          ? "bg-[var(--surface)] text-themed shadow-sm"
                          : "text-themed-muted hover:text-themed"
                      }`}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
                {preset === "day" && (
                  <DateField
                    ariaLabel="Pick a day (UTC)"
                    value={day}
                    max={todayUtcKey()}
                    size="sm"
                    placeholder="Pick a date"
                    onChange={(picked) => {
                      // The picker yields a bare "YYYY-MM-DD" calendar string;
                      // we treat it AS the UTC day-key end-to-end (same key the
                      // API + calendar use), so the day picked is the day whose
                      // videos come back. Clamp to today's UTC key so a future
                      // UTC day can never be requested — `max` already greys
                      // those cells out, but the clamp stays as the backstop
                      // for a stale `day` crossing midnight UTC mid-session.
                      if (!picked) return;
                      const max = todayUtcKey();
                      setDay(picked > max ? max : picked);
                    }}
                  />
                )}
              </div>
            </div>

            {data.videos.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-8 text-center">
                <Video className="mb-2 h-8 w-8 text-themed-dim" />
                <p className="text-sm text-themed-muted">
                  No videos posted in this range.
                </p>
              </div>
            ) : (
              <ul className="space-y-2">
                {data.videos.map((v) => (
                  <li
                    key={v.videoId}
                    className="flex items-center gap-3 rounded-lg border border-themed p-2.5 hover:bg-[var(--surface-hover)] transition-colors"
                  >
                    <CadenceVideoThumb thumbnail={v.thumbnail} />
                    {/* Exhaustive platform glyphs — the old binary
                        IG-else-TikTok branch rendered YouTube and Facebook
                        posts with a TikTok icon. */}
                    <div className="flex items-center gap-1.5">
                      {v.platforms.map((p) =>
                        p === "INSTAGRAM" ? (
                          <Instagram
                            key={p}
                            className="h-4 w-4 text-[var(--color-instagram)]"
                          />
                        ) : p === "YOUTUBE" ? (
                          <YouTubeIcon key={p} className="h-4 w-4" />
                        ) : p === "FACEBOOK" ? (
                          <FacebookIcon
                            key={p}
                            className="h-4 w-4 text-[var(--chart-facebook)]"
                          />
                        ) : (
                          <TikTokIcon key={p} className="h-4 w-4 text-themed" />
                        ),
                      )}
                    </div>
                    <div className="ml-auto flex items-center gap-4 text-sm">
                      <span className="inline-flex items-center gap-1 text-themed tabular-nums">
                        <Eye className="h-3.5 w-3.5 text-[var(--link)]" />
                        {formatViewCount(v.views)}
                      </span>
                      <span className="inline-flex items-center gap-1 text-themed-muted tabular-nums">
                        <Heart className="h-3.5 w-3.5 text-[var(--link)]" />
                        {fmtNum(v.engagement)}
                      </span>
                      <span className="hidden w-24 text-right text-xs text-themed-dim tabular-nums sm:inline">
                        {fmtDate(v.postedAt)}
                      </span>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}
    </GlassCard>
  );
}

function SummaryChip({ label, value }: { label: string; value: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--surface-secondary)] px-3 py-1">
      <span className="text-themed-dim">{label}</span>
      <span className="font-semibold text-themed tabular-nums">{value}</span>
    </span>
  );
}
