"use client";

/**
 * Visual-verification harness body — the three tall EMPTY shells on the
 * creator Analytics page, each rendered twice: with nothing published, and
 * populated.
 *
 * There is no local Postgres on this machine, so `/dashboard` cannot be
 * rendered against a real zero-post creator session. These are the REAL
 * components against a stubbed transport instead, which is what the fix
 * actually changes; what it cannot show is the whole page's scroll height or
 * the gaps between cards.
 *
 * `window.fetch` is patched BEFORE the children mount (in render, not an
 * effect) because `ConsistencyHeatmap` fetches on mount and takes no
 * injectable fetcher. `LatestPostsSection` does take one, so it gets a real
 * prop.
 */
import { useState } from "react";
import { ConsistencyHeatmap } from "@/components/dashboard/ConsistencyHeatmap";
import { LatestPostsSection } from "@/app/brand/dashboard/LatestPostsSection";
import { MyDashboardVisibilityCard } from "@/components/settings/MyDashboardVisibilityCard";
import type { LatestPostsPage } from "@/lib/community/dashboard-types";

/** N days of buckets ending today; `posts` spreads a few counts across them. */
function buildDays(windowDays: number, posts: number) {
  const days: { date: string; count: number }[] = [];
  const today = new Date();
  for (let i = windowDays - 1; i >= 0; i--) {
    const d = new Date(today);
    d.setDate(today.getDate() - i);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    days.push({ date: key, count: posts > 0 && i % 5 === 0 ? (i % 17) % 7 : 0 });
  }
  return days;
}

function consistencyPayload(posts: number, windowDays = 365) {
  const days = buildDays(windowDays, posts);
  return {
    windowDays,
    days,
    totalPosts: posts === 0 ? 0 : days.reduce((s, d) => s + d.count, 0),
    currentStreak: posts === 0 ? 0 : 4,
    longestStreak: posts === 0 ? 0 : 11,
  };
}

const EMPTY_PAGE: LatestPostsPage = {
  posts: [],
  nextOffset: null,
  total: 0,
};

const FULL_PAGE = {
  posts: Array.from({ length: 3 }).map((_, i) => ({
    platformPostId: `p${i}`,
    platform: "TIKTOK",
    caption: `A sample caption for row ${i + 1}`,
    handle: "creator",
    postedAt: new Date(Date.now() - i * 3_600_000).toISOString(),
    views: 1200 * (i + 1),
    likes: 40 * (i + 1),
    thumbnailUrl: null,
    mediaUrl: null,
    campaignId: null,
    campaignName: null,
  })),
  nextOffset: 5,
  total: 12,
} as unknown as LatestPostsPage;

/**
 * Patch `window.fetch` once, synchronously, before any child mounts. The
 * heatmap is the only consumer here and it only ever hits
 * `/api/dashboard/posting-consistency`; anything else falls through.
 */
function usePatchedConsistencyFetch(posts: number) {
  useState(() => {
    if (typeof window === "undefined") return null;
    const real = window.fetch.bind(window);
    window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/dashboard/posting-consistency")) {
        const days = Number(new URL(url, "http://x").searchParams.get("days"));
        return Promise.resolve(
          new Response(
            JSON.stringify(consistencyPayload(posts, days || 365)),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }
      return real(input as RequestInfo, init);
    }) as typeof window.fetch;
    return null;
  });
}

function Row({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-3">
      <h2 className="text-sm font-semibold text-themed">{title}</h2>
      {children}
    </section>
  );
}

function Shells({ posts }: { posts: number }) {
  usePatchedConsistencyFetch(posts);
  const page = posts === 0 ? EMPTY_PAGE : FULL_PAGE;
  return (
    <div className="space-y-6">
      <Row title="Posting consistency">
        <div data-measure="heatmap">
          <ConsistencyHeatmap />
        </div>
      </Row>
      <Row title="Latest Posts">
        <div data-measure="latest-posts" className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <LatestPostsSection
            fetchLatestPosts={() => Promise.resolve(page)}
            subtitle="Your newest posts · cross-platform copies listed separately"
          />
        </div>
      </Row>
    </div>
  );
}

export function DashboardEmptyShells({
  dark,
  populated,
}: {
  dark: boolean;
  populated: boolean;
}) {
  // ONE state per page load, on purpose: `usePatchedConsistencyFetch` swaps
  // the global `window.fetch`, so rendering both states on one page would let
  // whichever mounted second answer the other's in-flight request.
  return (
    <div className={dark ? "dark" : ""}>
      <div className="min-h-screen bg-[var(--background)] p-6">
        <div className="mx-auto max-w-6xl space-y-8">
          <h1 className="text-lg font-semibold text-themed">
            Analytics empty shells — {populated ? "populated" : "zero posts"} ·{" "}
            {dark ? "dark" : "light"}
          </h1>

          <div data-measure="shells">
            <Shells posts={populated ? 9 : 0} />
          </div>

          <Row title="Settings — planner visibility">
            <div data-measure="settings-card">
              <MyDashboardVisibilityCard hideRoadmap={false} hideTodos={false} />
            </div>
          </Row>
        </div>
      </div>
    </div>
  );
}
