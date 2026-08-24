"use client";

import { useState } from "react";

import { Card } from "@/components/shadcn/card";
import {
  UnifiedEarningsChart,
  type UnifiedChartView,
} from "@/components/finances/UnifiedEarningsChart";
import type { UnifiedChartPoint } from "@/lib/finances/earnings-report";

/**
 * Weekly buckets tiling a 30-day window, exactly as
 * `buildUnifiedChartData` emits them.
 */
function buckets(
  values: ReadonlyArray<{
    earnings: number | null;
    bonus: number | null;
    projected: number;
  }>,
): UnifiedChartPoint[] {
  const start = Date.UTC(2026, 6, 20);
  const WEEK = 7 * 24 * 60 * 60 * 1000;
  const labels = ["Jul 20", "Jul 27", "Aug 3", "Aug 10", "Aug 17"];
  return values.map((v, i) => ({
    ts: start + i * WEEK,
    week: labels[i] ?? `W${i}`,
    ...v,
  }));
}

/** The owner's case: buckets exist, nothing landed in any of them. */
const EMPTY = buckets([
  { earnings: 0, bonus: 0, projected: 0 },
  { earnings: 0, bonus: 0, projected: 0 },
  { earnings: 0, bonus: 0, projected: 0 },
  { earnings: 0, bonus: 0, projected: 0 },
  { earnings: 0, bonus: 0, projected: 0 },
]);

/** Real money in the window — the state that must keep its full chart. */
const REAL = buckets([
  { earnings: 420.5, bonus: 0, projected: 380 },
  { earnings: 512.25, bonus: 150, projected: 500 },
  { earnings: 288, bonus: 0, projected: 540 },
  { earnings: 731.4, bonus: 0, projected: 610 },
  { earnings: null, bonus: null, projected: 690 },
]);

/**
 * Nothing earned YET, but the server projects earnings for the window. Not
 * empty — a forward-looking creator has something real to read here, so the
 * chart must stay.
 */
const PROJECTED_ONLY = buckets([
  { earnings: 0, bonus: 0, projected: 220 },
  { earnings: 0, bonus: 0, projected: 260 },
  { earnings: null, bonus: null, projected: 300 },
  { earnings: null, bonus: null, projected: 340 },
  { earnings: null, bonus: null, projected: 380 },
]);

function Panel({
  title,
  note,
  data,
}: {
  title: string;
  note: string;
  data: UnifiedChartPoint[];
}) {
  const [view, setView] = useState<UnifiedChartView>("current");
  return (
    <section className="space-y-2">
      <div>
        <h2 className="text-body-sm font-medium text-themed">{title}</h2>
        <p className="text-label text-themed-dim">{note}</p>
      </div>
      {/* The SAME wrapper app/finances/page.tsx uses — heading included, so
          the measured height is the height the creator actually scrolls. */}
      <Card className="p-5" data-harness-panel={title}>
        <h2 className="text-lg font-semibold text-themed mb-3">
          Earnings Over Time
        </h2>
        <UnifiedEarningsChart data={data} view={view} onViewChange={setView} />
      </Card>
    </section>
  );
}

/**
 * Visual-verification harness — THE EARNINGS CHART'S EMPTY STATE.
 *
 * `/finances` is behind auth and cannot be photographed by a headless
 * capture, and its empty case additionally needs a creator whose published
 * posts all sit outside the selected window — which is exactly the state that
 * went unseen through fourteen design rounds. This route renders the SHIPPED
 * `UnifiedEarningsChart`, never a copy, in the three states that matter.
 */
export function EarningsChartHarness() {
  return (
    <div className="mx-auto max-w-3xl space-y-8 p-8">
      <header>
        <h1 className="text-xl font-semibold text-themed">
          Earnings chart — empty, real, projected
        </h1>
        <p className="mt-1 text-body-sm text-themed-muted">
          Weekly buckets tile any bounded period, so the chart renders even
          when every bucket is zero. The first panel is the owner&rsquo;s
          report.
        </p>
      </header>
      <Panel
        title="Empty"
        note="Buckets exist, every value is zero — no posts published in this window."
        data={EMPTY}
      />
      <Panel
        title="Real data"
        note="Money in four of five buckets; the last is still in the future."
        data={REAL}
      />
      <Panel
        title="Projected only"
        note="Nothing earned yet, but the window is projected — NOT empty."
        data={PROJECTED_ONLY}
      />
    </div>
  );
}
