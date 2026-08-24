"use client";

/**
 * The SHIPPED range controls, never a copy: `SegmentedTabs` and
 * `CustomRangePicker` straight out of `components/dashboard/RangeControls`.
 */
import { useState } from "react";
import {
  SegmentedTabs,
  CustomRangePicker,
} from "@/components/dashboard/RangeControls";

const PAGE_RANGES = [
  { value: "1d", label: "1d" },
  { value: "1w", label: "1w" },
  { value: "2w", label: "2w" },
  { value: "1m", label: "1m" },
  { value: "all", label: "All time" },
  { value: "custom", label: "Custom" },
] as const;

const EARNINGS_SCOPES = [
  { value: "day", label: "Today" },
  { value: "month", label: "This month" },
  { value: "all", label: "All time" },
] as const;

export function AnalyticsRangeHarness() {
  const [range, setRange] =
    useState<(typeof PAGE_RANGES)[number]["value"]>("custom");
  const [scope, setScope] =
    useState<(typeof EARNINGS_SCOPES)[number]["value"]>("day");
  const [start, setStart] = useState("2026-01-05");
  const [end, setEnd] = useState("2026-01-28");

  return (
    <div className="min-h-screen bg-[var(--background)] p-6">
      <div className="mx-auto flex max-w-3xl flex-col gap-8">
        <section className="flex flex-col items-start gap-3">
          <h2 className="text-sm font-semibold text-themed">
            Page-level range selector
          </h2>
          <SegmentedTabs
            options={PAGE_RANGES}
            value={range}
            onChange={setRange}
            ariaLabel="Analytics range"
          />
          {range === "custom" && (
            <CustomRangePicker
              start={start}
              end={end}
              onStart={setStart}
              onEnd={setEnd}
            />
          )}
        </section>

        <section className="flex flex-col items-start gap-3">
          <h2 className="text-sm font-semibold text-themed">
            Earnings stat tile — equal segments
          </h2>
          {/* A stat tile's real width, so the segments are photographed at the
              size they actually ship at. */}
          <div className="w-[272px] rounded-lg border border-themed surface p-3">
            <p className="text-xs text-themed-dim truncate">Earnings</p>
            <p className="text-2xl font-bold text-themed tabular-nums">
              $1,240
            </p>
            <SegmentedTabs
              options={EARNINGS_SCOPES}
              value={scope}
              onChange={setScope}
              ariaLabel="Earnings range"
              className="mt-2"
              fill
              size="xs"
            />
          </div>
        </section>
      </div>
    </div>
  );
}
