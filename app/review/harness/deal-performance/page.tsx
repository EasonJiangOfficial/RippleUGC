"use client";

import { notFound, useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { format, subDays } from "date-fns";
import {
  CampaignStatsCard,
  type PostActivityEntry,
} from "@/components/campaigns/CampaignStatsCard";

/**
 * Visual harness — the REAL "UGC Deal performance" card from the UGC deal
 * page (the one card that replaced the engagement card + Post Activity,
 * owner 2026-10-22), over a stubbed `window.fetch` and fixture posts.
 *
 * `?case=default`      — posts and synced engagement on Instagram + TikTok.
 * `?case=no-accounts`  — posts, but no connected accounts (engagement "—").
 * `?case=tiktok-unlinked` — TikTok posts, but only Instagram is connected
 *                       (TikTok engagement "—", review F3).
 * `?case=error`        — the stats API fails with a raw "Not found" (the card
 *                       shows its own friendly text, review F4).
 * `?case=loading`      — the stats API never answers.
 * `?case=posts-error`  — graph-data failed (Posts "—" + retry, engagement fine).
 *
 * Gated out of production builds; the stub means nothing reaches a database.
 */
export default function DealPerformanceHarness() {
  return (
    <Suspense fallback={null}>
      <Inner />
    </Suspense>
  );
}

/** Deterministic 0..1 noise so every capture draws the same chart. */
function noise(i: number): number {
  const x = Math.sin(i * 12.9898) * 43758.5453;
  return x - Math.floor(x);
}

function posts(): PostActivityEntry[] {
  const now = new Date();
  const out: PostActivityEntry[] = [];
  for (let d = 0; d < 90; d++) {
    const ig = Math.round(noise(d) * 2 + (d < 30 ? 1 : 0));
    const tt = Math.round(noise(d + 100) * 2);
    for (let i = 0; i < ig; i++) out.push({ date: subDays(now, d).toISOString(), platforms: ["instagram"] });
    for (let i = 0; i < tt; i++) out.push({ date: subDays(now, d).toISOString(), platforms: ["tiktok"] });
    // Every 5th day one cross-posted video (ONE post, on both lines) and
    // every 7th a failed one (not a post).
    if (d % 5 === 0) out.push({ date: subDays(now, d).toISOString(), platforms: ["instagram", "tiktok"] });
    if (d % 7 === 0) out.push({ date: subDays(now, d).toISOString(), platforms: ["instagram"], status: "FAILED" });
  }
  return out;
}

function metrics(views: number) {
  return {
    views,
    likes: Math.round(views * 0.08),
    comments: Math.round(views * 0.006),
    shares: Math.round(views * 0.004),
    saved: Math.round(views * 0.009),
  };
}

function stats(kase: string) {
  const timeseries = Array.from({ length: 90 }, (_, i) => {
    const daysAgo = 89 - i;
    // The API buckets by the viewer's ?tz= day; so does this stub.
    const day = format(subDays(new Date(), daysAgo), "yyyy-MM-dd");
    const ig = Math.round(noise(daysAgo + 300) * 9000 + (daysAgo < 30 ? 4000 : 800));
    const tt = Math.round(noise(daysAgo + 400) * 14000 + 600);
    const byPlatform =
      kase === "no-accounts"
        ? {}
        : kase === "tiktok-unlinked"
          ? { INSTAGRAM: metrics(ig) }
          : { INSTAGRAM: metrics(ig), TIKTOK: metrics(tt) };
    const total = kase === "no-accounts" ? 0 : kase === "tiktok-unlinked" ? ig : ig + tt;
    return { date: day, ...metrics(total), byPlatform };
  });
  return {
    postCount: kase === "no-accounts" ? 0 : 64,
    timeseries,
    connectedAccounts:
      kase === "no-accounts"
        ? []
        : [
            { id: "a1", platform: "INSTAGRAM", username: "glowlab", followersCount: 12400, syncedPostCount: 40 },
            ...(kase === "tiktok-unlinked"
              ? []
              : [{ id: "a2", platform: "TIKTOK", username: "glowlab.tok", followersCount: null, syncedPostCount: 24 }]),
          ],
  };
}

function install(kase: string) {
  const w = window as Window & { __dealPerfStub?: string };
  if (w.__dealPerfStub === kase) return;
  w.__dealPerfStub = kase;
  const real = window.fetch.bind(window);
  window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const href = String(input);
    if (href.includes("/api/campaigns/harness-deal/stats")) {
      if (kase === "loading") return new Promise<Response>(() => {});
      const ok = kase !== "error";
      return Promise.resolve(
        new Response(
          JSON.stringify(ok ? stats(kase) : { error: "Not found" }),
          { status: ok ? 200 : 500, headers: { "Content-Type": "application/json" } },
        ),
      );
    }
    return real(input as RequestInfo, init);
  }) as typeof window.fetch;
}

function Inner() {
  if (process.env.NODE_ENV === "production") notFound();
  const kase = useSearchParams().get("case") ?? "default";
  if (typeof window !== "undefined") install(kase);
  return (
    <div className="mx-auto max-w-7xl space-y-8 p-4 sm:p-6" data-testid="deal-performance-harness">
      <CampaignStatsCard
        campaignId="harness-deal"
        postEntries={kase === "posts-error" ? [] : posts()}
        postsError={kase === "posts-error"}
        onRetryPosts={() => {}}
      />
    </div>
  );
}
