"use client";

/**
 * Visual harness: the REAL UGC deal page (`app/campaigns/[id]/page.tsx`) with
 * its REAL inline ManualMatchPanel and Scheduled Posts strip, over a stubbed
 * `fetch`. Mounted from `app/review/harness/deal-videos/[id]/page.tsx`, so
 * `useParams` carries the case as the deal id:
 *
 *   single           YouTube only, 10 videos: one list, no tabs, no platform
 *                    strip (owner report 2026-10-22).
 *   multi-unmatched  Instagram + TikTok + YouTube, nothing matched: opens on
 *                    Unmatched; strip is All | Instagram | TikTok | YouTube.
 *   multi-groups     the same three platforms with matched groups: opens on
 *                    Matched.
 *   multi-four       all four platforms (Facebook too), nothing matched: the
 *                    five-segment strip at phone width.
 *   empty            YouTube connected, zero videos: one "No videos yet" line.
 *   error            as empty, but the videos list answers 500: "Couldn't
 *                    load videos" with a retry, never "No videos yet".
 *
 * The single deal's videos are months old, like the owner's (2021..2026-07),
 * so the performance card reads "No posts in the last 30 days".
 *
 * The stub is installed in an effect and the page mounts only after it, so
 * nothing reaches the network or a database.
 */
import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { ToastProvider } from "@/lib/toast-context";
import CampaignDetailPage from "@/app/campaigns/[id]/page";

type Case = "single" | "multi-unmatched" | "multi-groups" | "multi-four" | "empty" | "error";

const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (n: number) => new Date(Date.now() - n * DAY).toISOString();
const daysAhead = (n: number) => new Date(Date.now() + n * DAY).toISOString();

const CAPTIONS = [
  "Three weeks with the kit: full review",
  "Unboxing, part two",
  "Morning routine, honest version",
  "What I would change after a month",
  "Desk setup tour",
  "The one feature nobody talks about",
  "Day in the life with the new kit",
  "Q&A: your questions answered",
  "Before and after",
  "Is it worth it? My verdict",
];

function account(platform: string, username: string) {
  return {
    id: `acct-${platform}`,
    platform,
    username,
    platformUserId: `pu-${platform}`,
    provider: "POST_FOR_ME",
    tokenExpiresAt: null,
    cookieLinked: false,
    cookieExpired: false,
    cookieExpiresInDays: null,
    autoWarmup: false,
    createdAt: daysAgo(30),
  };
}

function unmatchedPost(platform: string, i: number, ageDays = 3 + i * 9) {
  return {
    id: `${platform.toLowerCase()}-${i}`,
    platform,
    username: platform === "YOUTUBE" ? "easonjiang" : "eason.creates",
    caption: CAPTIONS[i % CAPTIONS.length],
    mediaUrl: null,
    viewCount: Math.round(1200 + ((i * 7919) % 48000)),
    likeCount: 0,
    commentCount: 0,
    postedAt: daysAgo(ageDays),
    hashStatus: "hashed",
  };
}

function group(i: number) {
  const member = (platform: string, views: number) => ({
    linkId: `lk-${platform}-${i}`,
    platformPostId: `pp-${platform}-${i}`,
    platform,
    username: "eason.creates",
    caption: CAPTIONS[i],
    mediaUrl: null,
    viewCount: views,
    likeCount: 0,
    commentCount: 0,
    postedAt: daysAgo(4 + i * 6),
    manualOverride: false,
  });
  const posts = [member("INSTAGRAM", 8400 + i * 900), member("TIKTOK", 21000 + i * 1300)];
  return {
    id: `uv-${i}`,
    label: null,
    videoId: null,
    createdAt: daysAgo(3 + i * 6),
    platformPosts: posts,
    aggregated: {
      totalViews: posts.reduce((n, p) => Math.max(n, p.viewCount), 0),
      totalLikes: 0,
      totalComments: 0,
      platformCount: 2,
      postCount: 2,
    },
  };
}

function fixture(c: Case) {
  const platforms =
    c === "single" || c === "empty" || c === "error"
      ? [account("YOUTUBE", "easonjiang")]
      : [
          account("INSTAGRAM", "eason.creates"),
          account("TIKTOK", "eason.creates"),
          account("YOUTUBE", "easonjiang"),
          ...(c === "multi-four" ? [account("FACEBOOK", "Eason Creates")] : []),
        ];
  const unmatched =
    c === "single"
      ? Array.from({ length: 10 }, (_, i) => unmatchedPost("YOUTUBE", i, 106 + i * 190))
      : c === "empty" || c === "error"
        ? []
        : c === "multi-unmatched" || c === "multi-four"
          ? [
              ...Array.from({ length: 3 }, (_, i) => unmatchedPost("INSTAGRAM", i)),
              ...Array.from({ length: 3 }, (_, i) => unmatchedPost("TIKTOK", i + 3)),
              ...Array.from({ length: 4 }, (_, i) => unmatchedPost("YOUTUBE", i + 6)),
            ]
          : [unmatchedPost("YOUTUBE", 1), unmatchedPost("YOUTUBE", 2)];
  const matched = c === "multi-groups" ? [group(0), group(1), group(2)] : [];
  const scheduled =
    c === "single" || c === "empty" || c === "error"
      ? []
      : ["instagram", "tiktok", "youtube", ...(c === "multi-four" ? ["facebook"] : [])].map((p, i) => ({
          id: `sp-${p}`,
          description: CAPTIONS[i + 4],
          status: "SCHEDULED",
          scheduledAt: daysAhead(i + 1),
          createdAt: daysAgo(1),
          video: { filename: `clip-${i + 1}.mp4` },
          targets: [
            {
              id: `t-${p}`,
              connectedAccount: { platform: p.toUpperCase(), username: "eason.creates" },
              viewCount: null,
            },
          ],
        }));
  // The section heading counts videos (a group is one video); each account
  // card counts its platform's posts ("10 posts via YouTube").
  const asPost = (p: { platform: string; platformPostId?: string; id?: string; username: string; caption: string; mediaUrl: null; viewCount: number; likeCount: number; commentCount: number; postedAt: string }) => ({
    id: p.platformPostId ?? p.id ?? "",
    platform: p.platform,
    platformPostId: p.platformPostId ?? p.id ?? "",
    caption: p.caption,
    mediaUrl: null,
    viewCount: p.viewCount,
    likeCount: 0,
    commentCount: 0,
    postedAt: p.postedAt,
    username: p.username,
  });
  const video = (id: string, posts: ReturnType<typeof asPost>[]) => ({
    id,
    posts,
    totalViews: posts.reduce((n, p) => Math.max(n, p.viewCount), 0),
    totalLikes: 0,
    totalComments: 0,
    caption: posts[0]?.caption ?? null,
    mediaUrl: null,
    postedAt: posts[0]?.postedAt ?? null,
  });
  const videos = [
    ...matched.map((g) => video(g.id, g.platformPosts.map(asPost))),
    ...unmatched.map((p) => video(p.id, [asPost(p)])),
  ];
  const deal = {
    id: c,
    name: "test",
    color: "#2563eb",
    description: null,
    brandId: null,
    brand: null,
    createdAt: daysAgo(1),
    archivedAt: null,
    fulfilment: "NORMAL",
    paymentPerVideo: null,
    basePayMinViews: 0,
    viewBonuses: null,
    viewBonusMode: "REPLACE",
    cpmRate: null,
    cpmViewUnit: 1000,
    cpmCapViews: null,
    cpmTiers: null,
    defaultHashtags: null,
    notes: null,
    dailyVideos: 1,
    connectedAccounts: platforms,
    scheduledPosts: scheduled,
    _count: { scheduledPosts: scheduled.length, connectedAccounts: platforms.length },
  };
  const earnings = {
    totalEarnings: 0,
    videos: [
      ...matched.map((g) => ({
        earningId: g.id,
        unifiedVideoId: g.id,
        platforms: g.platformPosts.map((p) => ({ postId: p.platformPostId })),
        excluded: false,
        markedIrrelevant: false,
        attributedBonus: 0,
        attributedTotal: 0,
      })),
      ...unmatched.map((p) => ({
        earningId: p.id,
        unifiedVideoId: null,
        platforms: [{ postId: p.id }],
        excluded: false,
        markedIrrelevant: false,
        attributedBonus: 0,
        attributedTotal: 0,
      })),
    ],
  };
  // graph-data: one synced entry per video, the way the route answers.
  const graph = videos.map((v) => ({
    date: v.postedAt,
    status: "PUBLISHED",
    views: v.totalViews,
    platforms: [...new Set(v.posts.map((p) => p.platform.toLowerCase()))],
    source: "synced",
  }));
  return { deal, videos, matched, unmatched, earnings, graph };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

export function DealVideosSurfaces() {
  const { id } = useParams<{ id: string }>();
  const c: Case =
    id === "multi-unmatched" || id === "multi-groups" || id === "multi-four" || id === "empty" || id === "error"
      ? id
      : "single";
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const f = fixture(c);
    const real = window.fetch.bind(window);
    window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const path = new URL(url, window.location.origin).pathname;
      if (path === `/api/campaigns/${c}`) return json(f.deal);
      if (path === `/api/campaigns/${c}/refresh-views`) return json({ refreshesRemaining: 3, maxRefreshes: 3, isAdmin: false });
      if (path === `/api/campaigns/${c}/videos`) return json({ videos: f.videos });
      if (path === `/api/campaigns/${c}/videos/earnings`) return json(f.earnings);
      if (path === "/api/unified-videos/unmatched" && c === "error") return json({ error: "boom" }, 500);
      if (path === "/api/unified-videos/unmatched") return json({ items: f.unmatched, total: f.unmatched.length, page: 1, limit: 100 });
      if (path === "/api/unified-videos") return json({ items: f.matched, total: f.matched.length, page: 1, limit: 50 });
      if (path === "/api/posts/graph-data") return json(f.graph);
      if (path === "/api/user/plan") return json({ proFeaturesAvailable: true });
      // Anything this harness does not answer is a not-found, never the network.
      return path.startsWith("/api/") ? json({}, 404) : real(input as RequestInfo, init);
    }) as typeof window.fetch;
    setReady(true);
  }, [c]);
  if (!ready) return null;
  return (
    <ToastProvider>
      <div className="min-h-screen bg-[var(--background)] px-4 py-6 sm:px-6 lg:px-8">
        <div className="mx-auto max-w-6xl">
          <CampaignDetailPage />
        </div>
      </div>
    </ToastProvider>
  );
}
