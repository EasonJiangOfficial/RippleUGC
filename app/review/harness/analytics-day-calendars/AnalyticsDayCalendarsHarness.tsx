"use client";

/**
 * Visual-verification harness: two platform donut cards with Chart | Calendar
 * plus View distribution. No standalone Posts-by-day block.
 *
 * Fixture only. No fetch. Gated out of production by the page.
 */
import { BarChart3 } from "lucide-react";
import {
  ChartCard,
  seqColor,
  type DonutSlice,
} from "@/app/community/dashboard/charts/chart-kit";
import { PlatformDonutCalendarCard } from "@/components/dashboard/PlatformMixDonutCard";
import {
  postsSeriesFromCadence,
  viewsSeriesFromBands,
} from "@/lib/analytics/month-day-grid";
import type {
  CadencePoint,
  ViewsByPlatformPoint,
} from "@/lib/community/dashboard-types";

const VIEW_SLICES: DonutSlice[] = [
  { id: "ig", label: "Instagram", value: 4200, color: seqColor(0) },
  { id: "tt", label: "TikTok", value: 2800, color: seqColor(1) },
  { id: "yt", label: "YouTube", value: 900, color: seqColor(2) },
];

const VIDEO_SLICES: DonutSlice[] = [
  { id: "ig", label: "Instagram", value: 8, color: seqColor(0) },
  { id: "tt", label: "TikTok", value: 5, color: seqColor(1) },
  { id: "yt", label: "YouTube", value: 2, color: seqColor(2) },
];

const CADENCE: CadencePoint[] = [
  { date: "2026-08-03", posts: 1 },
  { date: "2026-08-04", posts: 0 },
  { date: "2026-08-10", posts: 2 },
  { date: "2026-08-12", posts: 1 },
  { date: "2026-08-18", posts: 3 },
  { date: "2026-08-24", posts: 1 },
];

const VIEWS: ViewsByPlatformPoint[] = [
  { date: "2026-08-03", INSTAGRAM: 412, TIKTOK: 0, YOUTUBE: 0, FACEBOOK: 0, total: 412 },
  { date: "2026-08-04", INSTAGRAM: 0, TIKTOK: 0, YOUTUBE: 0, FACEBOOK: 0, total: 0 },
  { date: "2026-08-10", INSTAGRAM: 0, TIKTOK: 0, YOUTUBE: 0, FACEBOOK: 0, total: 0 },
  { date: "2026-08-12", INSTAGRAM: 880, TIKTOK: 120, YOUTUBE: 0, FACEBOOK: 0, total: 1000 },
  { date: "2026-08-18", INSTAGRAM: 2100, TIKTOK: 400, YOUTUBE: 80, FACEBOOK: 0, total: 2580 },
  { date: "2026-08-24", INSTAGRAM: 90, TIKTOK: 40, YOUTUBE: 0, FACEBOOK: 0, total: 130 },
];

const VIEWS_SERIES = viewsSeriesFromBands(CADENCE, VIEWS);
const POSTS_SERIES = postsSeriesFromCadence(CADENCE);

export function AnalyticsDayCalendarsHarness() {
  return (
    <div className="min-h-screen bg-[var(--background)] p-6">
      <div className="mx-auto max-w-[1120px] space-y-5">
        <p className="text-label text-themed-dim">Content</p>
        <h1 className="text-lg font-semibold text-themed">Platform mix</h1>

        <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-3">
          <PlatformDonutCalendarCard
            metric="views"
            slices={VIEW_SLICES}
            total={7900}
            chartEmpty={null}
            calendarEmpty={null}
            calendarSeries={VIEWS_SERIES}
            calendarHasData
            span="all-time range"
          />
          <PlatformDonutCalendarCard
            metric="videos"
            slices={VIDEO_SLICES}
            total={15}
            chartEmpty={null}
            calendarEmpty={null}
            calendarSeries={POSTS_SERIES}
            calendarHasData
            span="all-time range"
          />
          <ChartCard
            title="View distribution"
            subtitle="Posts grouped by view count"
            icon={BarChart3}
            accent="var(--chart-videos)"
            height={280}
          >
            <svg viewBox="0 0 280 160" className="h-full w-full" aria-hidden>
              <rect x="24" y="88" width="36" height="56" fill={seqColor(0)} rx="4" />
              <rect x="72" y="40" width="36" height="104" fill={seqColor(1)} rx="4" />
              <rect x="120" y="64" width="36" height="80" fill={seqColor(2)} rx="4" />
              <rect x="168" y="96" width="36" height="48" fill={seqColor(3)} rx="4" />
              <rect x="216" y="112" width="36" height="32" fill={seqColor(4)} rx="4" />
            </svg>
          </ChartCard>
        </div>
      </div>
    </div>
  );
}
