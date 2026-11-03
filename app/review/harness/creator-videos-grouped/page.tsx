"use client";

/**
 * Visual-verification harness: the REAL `CreatorVideosCard` (and its
 * `CreatorPostSlideout`) with one tile per VIDEO (owner 2026-10-28: "each
 * block should be data from all the different platforms the video was posted
 * on. It shouldn't be a block per platform"), and the UGC deal filter first.
 *
 * The card's fetcher is a fixture over 8 videos on 3 UGC deals: a 3-platform
 * video (Instagram + TikTok + YouTube, totals), a YouTube-only video (shares
 * and saves not reported), and singles. Choosing a deal filters the fixture,
 * so the "deal filter set" state is a real select change. `window.fetch` is
 * stubbed for the slideout's routes only; nothing reaches the network.
 *
 * Gated out of production. Fixture only. No query.
 */
import { notFound } from "next/navigation";
import { useState } from "react";
import { CreatorVideosCard, type FetchCreatorVideos } from "@/components/org/CreatorVideosCard";
import type { DashboardPlatform, TopVideo } from "@/lib/community/dashboard-types";
import type { PostDetailPayload } from "@/lib/org/post-detail";

const CREATOR_ID = "creator-1";
const DAY = 86_400_000;

const DEALS = [
  { id: "deal-glow", name: "Glow Serum Summer Launch" },
  { id: "deal-lumen", name: "Lumen Skincare" },
  { id: "deal-north", name: "Northwind Coffee" },
];

function poster(a: string, b: string): string {
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 90 160'><defs><linearGradient id='g' x1='0' y1='0' x2='0.4' y2='1'><stop offset='0' stop-color='${a}'/><stop offset='1' stop-color='${b}'/></linearGradient></defs><rect width='90' height='160' fill='url(#g)'/><circle cx='45' cy='60' r='16' fill='rgba(255,255,255,0.5)'/><rect x='19' y='82' width='52' height='64' rx='24' fill='rgba(255,255,255,0.35)'/></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

interface Copy {
  postId: string;
  platform: DashboardPlatform;
  username: string;
  views: number;
  likes: number;
  comments: number;
  shares: number | null;
  saves: number | null;
}

interface Fixture {
  video: TopVideo;
  deal: string;
  /** Every platform copy, the representative first. */
  copies: Copy[];
}

function fixture(
  i: number,
  deal: string,
  daysAgo: number,
  caption: string,
  colors: [string, string],
  copies: Copy[],
): Fixture {
  const rep = copies.reduce((a, b) => (b.views > a.views ? b : a));
  // Best platform, never the sum (production rule, lib/org/video-group.ts).
  const best = (k: "views" | "likes" | "comments") => copies.reduce((n, c) => Math.max(n, c[k]), 0);
  const reported = (k: "shares" | "saves") => {
    const r = copies.filter((c) => c[k] != null);
    return r.length ? r.reduce((n, c) => Math.max(n, c[k] ?? 0), 0) : null;
  };
  const order: DashboardPlatform[] = ["INSTAGRAM", "TIKTOK", "YOUTUBE", "FACEBOOK"];
  return {
    deal,
    copies,
    video: {
      postId: rep.postId,
      platformPostId: `ext-${rep.postId}`,
      platform: rep.platform,
      thumbnailUrl: poster(...colors),
      permalinkUrl:
        rep.platform === "TIKTOK"
          ? `https://www.tiktok.com/@${rep.username}/video/73${i}`
          : rep.platform === "YOUTUBE"
            ? `https://www.youtube.com/shorts/yt${i}`
            : `https://www.instagram.com/reel/ig${i}/`,
      caption,
      views: best("views"),
      likes: best("likes"),
      comments: best("comments"),
      shares: reported("shares"),
      saves: reported("saves"),
      platforms: order.filter((p) => copies.some((c) => c.platform === p)),
      creatorId: CREATOR_ID,
      creatorName: "Ana Lopez",
      username: rep.username,
      postedAt: new Date(Date.now() - daysAgo * DAY).toISOString(),
    },
  };
}

const ig = (postId: string, views: number, likes: number, comments: number, shares: number, saves: number): Copy => ({
  postId, platform: "INSTAGRAM", username: "ana.lopez", views, likes, comments, shares, saves,
});
const tt = (postId: string, views: number, likes: number, comments: number, shares: number): Copy => ({
  postId, platform: "TIKTOK", username: "analopez", views, likes, comments, shares, saves: null,
});
const yt = (postId: string, views: number, likes: number, comments: number): Copy => ({
  postId, platform: "YOUTUBE", username: "AnaLopezUGC", views, likes, comments, shares: null, saves: null,
});

const FIXTURES: Fixture[] = [
  fixture(1, "deal-glow", 1, "Morning routine with the serum", ["#f6a57a", "#7a3b69"], [
    tt("v1-tt", 31_400, 2_210, 88, 140),
    ig("v1-ig", 12_900, 940, 41, 63, 210),
    yt("v1-yt", 3_900, 180, 12),
  ]),
  fixture(2, "deal-lumen", 2, "Night skincare, three steps", ["#8fd3f4", "#2b5876"], [yt("v2-yt", 8_700, 410, 26)]),
  fixture(3, "deal-glow", 3, "Before and after, week two", ["#f9d976", "#c0662b"], [
    ig("v3-ig", 6_200, 520, 19, 12, 88),
    tt("v3-tt", 2_100, 130, 4, 9),
  ]),
  fixture(4, "deal-north", 4, "Iced latte at home", ["#a1c4fd", "#4b3f8f"], [tt("v4-tt", 19_800, 1_400, 61, 75)]),
  fixture(5, "deal-lumen", 6, "What I use every day", ["#d4fc79", "#2f7d5b"], [ig("v5-ig", 4_400, 310, 9, 6, 41)]),
  fixture(6, "deal-glow", 8, "Unboxing the summer kit", ["#fbc2eb", "#8e4f9c"], [
    tt("v6-tt", 9_100, 600, 22, 31),
    yt("v6-yt", 1_200, 40, 3),
  ]),
  fixture(7, "deal-north", 10, "Cold brew, two ways", ["#ffd1a9", "#a8443a"], [ig("v7-ig", 2_600, 150, 5, 2, 17)]),
  fixture(8, "deal-glow", 12, "Glow check, no filter", ["#c2e9fb", "#3f6f8f"], [tt("v8-tt", 7_300, 520, 14, 20)]),
];

const sortValue = (v: TopVideo, sort: string): number =>
  sort === "views"
    ? v.views
    : sort === "likes"
      ? v.likes
      : sort === "comments"
        ? v.comments
        : sort === "shares"
          ? (v.shares ?? -1)
          : sort === "saves"
            ? (v.saves ?? -1)
            : Date.parse(v.postedAt);

const fetchVideos: FetchCreatorVideos = async (q) => {
  const list = FIXTURES.filter((f) => !q.campaignId || f.deal === q.campaignId)
    .map((f) => f.video)
    .sort((a, b) => sortValue(b, q.sort) - sortValue(a, q.sort));
  const videos = list.slice(q.offset, q.offset + q.limit);
  return {
    videos,
    nextOffset: q.offset + videos.length < list.length ? q.offset + videos.length : null,
    total: list.length,
    range: q.range,
  };
};

function videoUrl(c: Copy, i: string): string {
  return c.platform === "TIKTOK"
    ? `https://www.tiktok.com/@${c.username}/video/73${i}`
    : c.platform === "YOUTUBE"
      ? `https://www.youtube.com/shorts/${c.postId}`
      : `https://www.instagram.com/reel/${c.postId}/`;
}

function detail(f: Fixture): PostDetailPayload {
  const v = f.video;
  const rep = f.copies.find((c) => c.postId === v.postId)!;
  const others = f.copies.filter((c) => c !== rep);
  return {
    post: {
      postId: v.postId,
      platform: v.platform,
      platformPostId: v.platformPostId,
      username: rep.username,
      caption: v.caption,
      thumbnailUrl: v.thumbnailUrl,
      videoUrl: v.permalinkUrl,
      mediaType: "VIDEO",
      postedAt: v.postedAt,
      viewsSyncedAt: new Date(Date.now() - 2 * 3_600_000).toISOString(),
      importedPost: false,
      metrics: {
        views: rep.views,
        likes: rep.likes,
        comments: rep.comments,
        shares: rep.shares,
        saves: rep.saves,
        engagementRate: rep.views ? (rep.likes + rep.comments) / rep.views : null,
      },
    },
    combined:
      others.length === 0
        ? null
        : {
            views: v.views,
            likes: v.likes,
            comments: v.comments,
            shares: v.shares ?? null,
            saves: v.saves ?? null,
            engagementRate: v.views ? (v.likes + v.comments) / v.views : null,
          },
    copies: others.map((c) => ({
      postId: c.postId,
      platform: c.platform,
      username: c.username,
      videoUrl: videoUrl(c, c.postId.slice(1, 2)),
      metrics: { views: c.views, likes: c.likes, comments: c.comments, shares: c.shares, saves: c.saves },
    })),
    history: [],
    feedback: [],
    discord: { connected: true, channelMapped: true },
  };
}

function installStubFetch() {
  const real = window.fetch.bind(window);
  const json = (body: unknown, status = 200) =>
    ({ ok: status < 400, status, json: async () => body }) as unknown as Response;
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const path = new URL(raw, window.location.origin).pathname;
    if (!path.startsWith("/api/")) return real(input as RequestInfo, init);
    const play = new RegExp(`^/api/org/members/${CREATOR_ID}/posts/([^/]+)/play$`).exec(path);
    if (play) {
      return json({
        state: "playable",
        reason: "source-clip",
        url: `${window.location.origin}/landing/devices/phone-screen.mp4`,
      });
    }
    const post = new RegExp(`^/api/org/members/${CREATOR_ID}/posts/([^/]+)$`).exec(path);
    if (post) {
      const f = FIXTURES.find((x) => x.video.postId === decodeURIComponent(post[1]));
      return f ? json(detail(f)) : json({ error: "Not found" }, 404);
    }
    return json({ error: "not stubbed" }, 404);
  }) as typeof window.fetch;
}

export default function CreatorVideosGroupedHarness() {
  if (process.env.NODE_ENV === "production") notFound();
  useState(() => {
    if (typeof window !== "undefined") installStubFetch();
    return true;
  });
  return (
    <div className="min-h-screen bg-[var(--background)] px-4 py-6 sm:px-8">
      <div className="mx-auto max-w-6xl">
        <CreatorVideosCard
          creatorId={CREATOR_ID}
          orgKind="community"
          fetchVideos={fetchVideos}
          campaignOptions={DEALS}
          readOnly={false}
          creatorName="Ana Lopez"
        />
      </div>
    </div>
  );
}
