"use client";

/**
 * The real /finances page against a stubbed fetch: two deals, a few paid
 * videos, and expenses that hit both a deal and the general bucket.
 */
import { useState } from "react";

import FinancesPage from "@/app/finances/page";
import type { ExpenseItem } from "@/components/finances/ExpensesCard";

function row(id: string, campaignId: string, campaignName: string, postedAt: string, views: number, earned: number) {
  return {
    id,
    description: `${campaignName} hook take ${id}`,
    postedAt,
    campaignId,
    campaignName,
    videoFilename: "",
    totalViews: views,
    basePay: earned,
    bonus: 0,
    cpm: 0,
    totalEarned: earned,
    computedAmount: earned,
    excluded: false,
    tier: null,
    isManualOverride: false,
    overrideSource: null,
    paymentOverride: null,
    scheduledPostId: null,
    targets: [{ platform: "INSTAGRAM", username: "lockin.creates", viewCount: views, platformPostId: `ig-${id}` }],
  };
}

const EARNINGS = [
  row("v1", "folk", "Folk", "2026-10-03T00:22:04.000Z", 2160, 30),
  row("v2", "folk", "Folk", "2026-10-04T13:28:10.000Z", 1310, 30),
  row("v3", "folk", "Folk", "2026-10-05T17:58:31.000Z", 640, 0),
  row("v4", "vanish", "Vanish", "2026-09-28T02:29:45.000Z", 3358, 10),
  row("v5", "vanish", "Vanish", "2026-09-27T02:22:36.000Z", 3390, 10),
];

const FINANCES = {
  summary: { totalEarned: 80, thisMonth: 60, avgPerVideo: 16, totalVideos: 5 },
  earnings: EARNINGS,
  contentRows: [],
  campaignEarnings: [
    { campaignId: "folk", campaignName: "Folk", videoCount: 3, totalViews: 4110, basePay: 60, cpm: 0, bonus: 0, bonusMode: "REPLACE", bonusDelta: 0, totalEarned: 60 },
    { campaignId: "vanish", campaignName: "Vanish", videoCount: 2, totalViews: 6748, basePay: 20, cpm: 0, bonus: 0, bonusMode: "REPLACE", bonusDelta: 0, totalEarned: 20 },
  ],
  campaigns: [
    { id: "folk", name: "Folk" },
    { id: "vanish", name: "Vanish" },
  ],
  // A daily target, so the calendar's side panel reports Lost this month.
  dealTargets: [
    { campaignId: "folk", dailyVideos: 1, createdAt: "2026-09-01T09:00:00", archivedAt: null },
  ],
};

const SEED: ExpenseItem[] = [
  { id: "e1", amountCents: 2500, currency: "USD", spentOn: "2026-10-02", category: "EDITOR", note: "Editor for three Folk videos", campaignId: "folk", repeatsMonthly: false, endsOn: null },
  { id: "e2", amountCents: 2900, currency: "USD", spentOn: "2026-09-01", category: "SUBSCRIPTION", note: "Ripple plan", campaignId: null, repeatsMonthly: true, endsOn: null },
  { id: "e3", amountCents: 1200, currency: "USD", spentOn: "2026-09-20", category: "ADS", note: null, campaignId: "vanish", repeatsMonthly: false, endsOn: null },
];

const BASE_PAY: Record<string, number> = { folk: 30, vanish: 10 };

/**
 * The calendar's reads carry a start AND an end (one local month, or the
 * loss window): answer them with THAT window's rows and totals, as the route
 * does, so the page's period totals and the calendar's month never fake a
 * repeat. A projection read gets 1 post a day per deal at its base pay.
 */
function financesFor(url: string) {
  const q = new URL(url, "http://harness.local").searchParams;
  const start = q.get("start");
  const end = q.get("end");
  let body: Record<string, unknown> = FINANCES;
  if (start && end) {
    const s = Date.parse(start);
    const e = Date.parse(end);
    const rows = EARNINGS.filter((r) => {
      const t = Date.parse(r.postedAt);
      return t >= s && t < e;
    });
    const total = rows.reduce((sum, r) => sum + r.totalEarned, 0);
    body = {
      ...FINANCES,
      earnings: rows,
      contentRows: rows,
      summary: { totalEarned: total, thisMonth: total, avgPerVideo: rows.length ? total / rows.length : 0, totalVideos: rows.length },
      campaignEarnings: FINANCES.campaignEarnings
        .map((c) => {
          const mine = rows.filter((r) => r.campaignId === c.campaignId);
          const earned = mine.reduce((sum, r) => sum + r.totalEarned, 0);
          return { ...c, videoCount: mine.length, totalViews: mine.reduce((v, r) => v + r.totalViews, 0), basePay: earned, totalEarned: earned };
        })
        .filter((c) => c.videoCount > 0),
    };
  }
  const gran = q.get("projGranularity");
  if (gran) {
    const ps = q.get("projStart");
    const pe = q.get("projEnd");
    // A month is a flat 30 days (lib/finances/projection.ts); other windows count days.
    const days = gran === "month" ? 30 : ps && pe ? Math.max(1, Math.round((Date.parse(pe) - Date.parse(ps)) / 86_400_000)) : 60;
    const byCampaign = FINANCES.campaigns.map((c) => ({
      campaignId: c.id,
      campaignName: c.name,
      basePayPerPost: BASE_PAY[c.id],
      maxPostsPerDay: 1,
      maxPosts: days,
      current: 0,
      projected: BASE_PAY[c.id] * days,
    }));
    body = {
      ...body,
      projection: {
        granularity: gran,
        byCampaign,
        buckets: [],
        totals: {
          projected: byCampaign.reduce((sum, c) => sum + c.projected, 0),
          maxPosts: byCampaign.reduce((sum, c) => sum + c.maxPosts, 0),
        },
      },
    };
  }
  return body;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

export function FinancesExpensesHarness({
  empty,
  privateExpenses = false,
}: {
  empty: boolean;
  /** The expenses read answers `private` (e.g. a leader viewing as a member): no Profit card. */
  privateExpenses?: boolean;
}) {
  // Patched during the first render, before the page's own effects fire.
  useState(() => {
    if (typeof window === "undefined") return null;
    let rows: ExpenseItem[] = empty ? [] : SEED.map((e) => ({ ...e }));
    let seq = 100;
    window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (url.startsWith("/api/finances/expenses")) {
        const id = url.split("/api/finances/expenses/")[1];
        if (method === "GET") return json(privateExpenses ? { private: true } : { expenses: rows });
        if (method === "DELETE") {
          rows = rows.filter((r) => r.id !== id);
          return json({ ok: true });
        }
        const body = JSON.parse(String(init?.body)) as Partial<ExpenseItem>;
        if (method === "POST") {
          const created = { id: `e${++seq}`, currency: "USD", note: null, campaignId: null, repeatsMonthly: false, endsOn: null, ...body } as ExpenseItem;
          rows = [created, ...rows];
          return json({ expense: created }, 201);
        }
        rows = rows.map((r) => (r.id === id ? { ...r, ...body } : r));
        return json({ expense: rows.find((r) => r.id === id) });
      }
      if (url.startsWith("/api/finances")) return json(financesFor(url));
      if (url.startsWith("/api/campaigns")) return json([]);
      return json({});
    }) as typeof window.fetch;
    return null;
  });

  return (
    <div className="min-h-screen bg-[var(--background)]">
      <div className="mx-auto max-w-[1200px] p-4 sm:p-6">
        <FinancesPage />
      </div>
    </div>
  );
}
