"use client";

/**
 * `?state=live`: the REAL `EarningsCalendar` container (cache, prefetch, race
 * guard, pending month frames) over a stubbed `/api/finances`, mounted as
 * `/finances` mounts it (variant "finances": no Avg / video).
 *
 * The current month answers at once. Every older month's MONTH read hangs
 * until `window.__releaseCalendar()` is called, so a capture can click the
 * previous-month arrow and shoot the in-between state, then release it and
 * shoot the settled one. Fixture only; the real clock picks the months.
 */
import { useState } from "react";
import { EarningsCalendar } from "@/components/finances/EarningsCalendar";
import {
  localMonthKey,
  type CalendarEarningRow,
} from "@/lib/finances/earnings-calendar";
import { maxPostsForMonth, projectedEarnings } from "@/lib/finances/projection";

declare global {
  interface Window {
    __releaseCalendar?: () => void;
  }
}

const pad = (n: number) => String(n).padStart(2, "0");

function rowsFor(m: string): CalendarEarningRow[] {
  const [y, mo] = m.split("-").map(Number);
  const now = new Date();
  const isCurrent = m === localMonthKey(now);
  const plan: Array<[number, string, string, number, number]> = isCurrent
    ? [
        [3, "deal-1", "Glow Serum", 412, 25],
        [5, "deal-1", "Glow Serum", 900, 30],
        [6, "deal-2", "Night Cream", 1800, 90],
        [12, "deal-1", "Glow Serum", 2580, 140],
        [13, "deal-1", "Glow Serum", 900, 30],
        [18, "deal-2", "Night Cream", 640, 30],
      ]
    : [
        [4, "deal-1", "Glow Serum", 640, 30],
        [9, "deal-1", "Glow Serum", 1200, 55],
        [15, "deal-2", "Night Cream", 700, 25],
        [22, "deal-1", "Glow Serum", 300, 12],
      ];
  return plan
    .filter(([d]) => !isCurrent || d <= now.getDate())
    .map(([d, campaignId, campaignName, totalViews, totalEarned]) => ({
      campaignId,
      campaignName,
      description: "hook take",
      postedAt: `${y}-${pad(mo)}-${pad(d)}T15:00:00`,
      totalViews,
      basePay: 0,
      cpm: 0,
      bonus: 0,
      totalEarned,
      tier: null,
      excluded: false,
    }));
}

function monthOf(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
}

const reply = (body: unknown) =>
  new Response(JSON.stringify(body), {
    headers: { "content-type": "application/json" },
  });

function installStub() {
  if (typeof window === "undefined" || window.__releaseCalendar) return;
  const real = window.fetch.bind(window);
  const waiting: Array<() => void> = [];
  let released = false;
  window.__releaseCalendar = () => {
    released = true;
    waiting.splice(0).forEach((go) => go());
  };
  window.fetch = (input, init) => {
    const url = new URL(String(input), window.location.origin);
    if (url.pathname !== "/api/finances") return real(input, init);
    const end = url.searchParams.get("end") ?? new Date().toISOString();
    const m = monthOf(new Date(new Date(end).getTime() - 1).toISOString());
    if (url.searchParams.get("lossRates") === "1") {
      const prev = monthOf(new Date(new Date(`${m}-01T00:00:00`).getTime() - 1).toISOString());
      return Promise.resolve(
        reply({
          earnings: [...rowsFor(prev), ...rowsFor(m)],
          contentRows: [],
          dealTargets: [
            { campaignId: "deal-1", dailyVideos: 1, createdAt: "2026-01-01T09:00:00", archivedAt: null },
            { campaignId: "deal-2", dailyVideos: 1, createdAt: "2026-01-01T09:00:00", archivedAt: null },
          ],
          platformAvgPerVideo: 18.4,
          priorRates: null,
        }),
      );
    }
    const rows = rowsFor(m);
    const total = rows.reduce((s, r) => s + r.totalEarned, 0);
    const body = {
      earnings: rows,
      campaignEarnings: ["deal-1", "deal-2"].map((id) => ({
        campaignId: id,
        campaignName: id === "deal-1" ? "Glow Serum" : "Night Cream",
        bonusDelta: 0,
        totalEarned: rows.filter((r) => r.campaignId === id).reduce((s, r) => s + r.totalEarned, 0),
      })),
      summary: { totalEarned: total, avgPerVideo: rows.length ? total / rows.length : 0 },
      // The projection read (projGranularity=month): 2 deals x 1 video/day x
      // $20 base pay, through the REAL month function (a flat 30 days).
      ...(url.searchParams.get("projGranularity") === "month"
        ? (() => {
            const [y, mo] = m.split("-").map(Number);
            const maxPosts = maxPostsForMonth({
              dailyVideos: 1,
              period: { start: new Date(y, mo - 1, 1), end: new Date(y, mo, 1, 0, 0, 0, -1) },
              campaignCreatedAt: new Date("2026-01-01T09:00:00"),
            });
            return {
              projection: {
                totals: {
                  projected: projectedEarnings(20, maxPosts).times(2).toNumber(),
                  maxPosts: maxPosts * 2,
                },
              },
            };
          })()
        : {}),
    };
    if (m === localMonthKey() || released) return Promise.resolve(reply(body));
    return new Promise<Response>((resolve) => waiting.push(() => resolve(reply(body))));
  };
}

export function LiveEarningsCalendarHarness() {
  // Render phase, not an effect: child effects (the calendar's first read)
  // run before a parent's.
  useState(installStub);
  return (
    <div className="min-h-screen bg-[var(--background)] p-6">
      <div className="mx-auto max-w-[1120px] space-y-4">
        <h1 className="text-2xl font-bold text-themed">Finances</h1>
        <p className="text-themed-muted">Track your earnings across UGC deals.</p>
        <EarningsCalendar variant="finances" />
      </div>
    </div>
  );
}
