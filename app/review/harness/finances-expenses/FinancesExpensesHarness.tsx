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
  // A daily target, so the calendar reports missed days and the Money Lost
  // card sits beside Profit in the stat row.
  dealTargets: [
    { campaignId: "folk", dailyVideos: 1, createdAt: "2026-09-01T09:00:00", archivedAt: null, paysPerVideo: true },
  ],
};

const SEED: ExpenseItem[] = [
  { id: "e1", amountCents: 2500, currency: "USD", spentOn: "2026-10-02", category: "EDITOR", note: "Editor for three Folk videos", campaignId: "folk", repeatsMonthly: false, endsOn: null },
  { id: "e2", amountCents: 2900, currency: "USD", spentOn: "2026-09-01", category: "SUBSCRIPTION", note: "Ripple plan", campaignId: null, repeatsMonthly: true, endsOn: null },
  { id: "e3", amountCents: 1200, currency: "USD", spentOn: "2026-09-20", category: "ADS", note: null, campaignId: "vanish", repeatsMonthly: false, endsOn: null },
];

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

export function FinancesExpensesHarness({ empty }: { empty: boolean }) {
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
        if (method === "GET") return json({ expenses: rows });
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
      if (url.startsWith("/api/finances")) return json(FINANCES);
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
