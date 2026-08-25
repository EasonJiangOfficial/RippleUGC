"use client";

/**
 * Visual-verification harness: analytics ChartCards with Posts-by-day and
 * Views-by-day month grids beside the live donut / line card language.
 *
 * Fixture only. No fetch. Gated out of production by the page.
 */
import { BarChart3, PieChart as PieIcon, TrendingUp, Clapperboard } from "lucide-react";
import {
  ChartCard,
  Donut,
  seqColor,
  type DonutSlice,
} from "@/app/community/dashboard/charts/chart-kit";
import { AnalyticsDayCalendars } from "@/components/dashboard/AnalyticsDayCalendars";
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

export function AnalyticsDayCalendarsHarness() {
  return (
    <div className="min-h-screen bg-[var(--background)] p-6">
      <div className="mx-auto max-w-[1120px] space-y-5">
        <p className="text-label text-themed-dim">Content</p>
        <h1 className="text-lg font-semibold text-themed">Platform mix</h1>

        <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-3">
          <ChartCard
            title="Views by platform"
            subtitle="Share of total views"
            icon={PieIcon}
            accent="var(--chart-views)"
            height={280}
          >
            <Donut
              slices={VIEW_SLICES}
              centerValue="7.9K"
              centerLabel="total views"
            />
          </ChartCard>
          <ChartCard
            title="Videos by platform"
            subtitle="Posts published per platform"
            icon={Clapperboard}
            accent="var(--chart-videos)"
            height={280}
          >
            <Donut
              slices={VIDEO_SLICES}
              centerValue="15"
              centerLabel="total videos"
              valueFormatter={(n) => String(Math.round(n))}
            />
          </ChartCard>
          <ChartCard
            title="Earnings over time"
            subtitle="Accrued per day · all-time range"
            icon={TrendingUp}
            accent="var(--chart-earnings)"
            height={280}
          >
            <svg viewBox="0 0 280 160" className="h-full w-full" aria-hidden>
              <polyline
                fill="none"
                stroke="var(--chart-earnings)"
                strokeWidth="2.5"
                points="8,120 50,108 92,90 134,96 176,62 218,48 260,40"
              />
              <polyline
                fill="none"
                stroke="var(--chart-views)"
                strokeWidth="2"
                opacity="0.55"
                points="8,132 50,124 92,118 134,110 176,88 218,70 260,64"
              />
            </svg>
          </ChartCard>
        </div>

        <AnalyticsDayCalendars
          cadence={CADENCE}
          viewsByPlatform={VIEWS}
          span="all-time range"
          emptyInput={{
            span: "all-time range",
            lastPostedAt: "2026-08-24T18:00:00.000Z",
            allTime: true,
          }}
        />

        <ChartCard
          title="Views by UGC Deal"
          subtitle="Daily views · all-time range"
          icon={BarChart3}
          accent="var(--chart-views)"
          height={180}
        >
          <svg viewBox="0 0 280 100" className="h-full w-full" aria-hidden>
            <polyline
              fill="none"
              stroke={seqColor(0)}
              strokeWidth="2"
              points="8,70 50,62 92,54 134,40 176,48 218,30 260,24"
            />
            <polyline
              fill="none"
              stroke={seqColor(1)}
              strokeWidth="2"
              points="8,80 50,78 92,74 134,68 176,60 218,58 260,50"
            />
          </svg>
        </ChartCard>
      </div>
    </div>
  );
}
