"use client";

/**
 * Visual harness for the REAL `components/org/CreatorTargetCalendar.tsx`
 * (level 3: imported, only `window.fetch` is stubbed, installed during the
 * first render so it is in place before the calendar's mount-time fetch).
 *
 * The stub answers contract C (GET .../daily-targets) and contract A
 * (GET .../posts/[postId]) so the day popover and the post slideout open on
 * the same fixture. Thumbnails are inline SVG posters: no network, no DB.
 *
 *  - "active": a student a month in, two UGC deals (2 videos a day), hits,
 *    partials, misses, a paused day, cross-posts on three platforms, a day
 *    with five videos (+n), today in progress, the rest of the month ahead.
 *  - "new": the screenshot creator: one TikTok account, one UGC deal joined
 *    on the 18th, two videos.
 */
import { useState } from "react";
import { CreatorTargetCalendar } from "@/components/org/CreatorTargetCalendar";
import type { DailyTargetCalendarPayload, TargetDay } from "@/lib/org/daily-target-calendar";
import type { PostDetailPayload } from "@/lib/org/post-detail";

const POSTERS: ReadonlyArray<readonly [string, string]> = [
  ["#f6a57a", "#7a3b69"],
  ["#8fd3f4", "#2b5876"],
  ["#f9d976", "#c0662b"],
  ["#a1c4fd", "#4b3f8f"],
  ["#d4fc79", "#2f7d5b"],
  ["#fbc2eb", "#8e4f9c"],
  ["#ffd1a9", "#a8443a"],
  ["#c2e9fb", "#3f6f8f"],
];

function poster(i: number): string {
  const [a, b] = POSTERS[i % POSTERS.length];
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 90 160'><defs><linearGradient id='g' x1='0' y1='0' x2='0.4' y2='1'><stop offset='0' stop-color='${a}'/><stop offset='1' stop-color='${b}'/></linearGradient></defs><rect width='90' height='160' fill='url(#g)'/><circle cx='45' cy='60' r='16' fill='rgba(255,255,255,0.5)'/><rect x='19' y='82' width='52' height='64' rx='24' fill='rgba(255,255,255,0.35)'/></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

const MONTH = "2026-10";
const TODAY = "2026-10-23";
const date = (d: number) => `${MONTH}-${String(d).padStart(2, "0")}`;

type Plan = { target: number; videos: string[][]; unsynced?: number };

/** Per completed day: the target and each video's platforms. */
const ACTIVE: Record<number, Plan> = {
  1: { target: 2, videos: [["TIKTOK"], ["INSTAGRAM", "TIKTOK"]] },
  2: { target: 2, videos: [["TIKTOK"], ["TIKTOK"], ["YOUTUBE"]] },
  3: { target: 2, videos: [["INSTAGRAM"]] },
  4: { target: 2, videos: [["TIKTOK"], ["INSTAGRAM", "TIKTOK", "YOUTUBE"]] },
  5: { target: 2, videos: [] },
  6: { target: 2, videos: [["TIKTOK"], ["TIKTOK"]] },
  7: { target: 2, videos: [["INSTAGRAM", "TIKTOK"], ["YOUTUBE"]] },
  8: { target: 2, videos: [["TIKTOK"]] },
  9: { target: 2, videos: [["TIKTOK"], ["INSTAGRAM"]] },
  10: { target: 2, videos: [["TIKTOK"], ["INSTAGRAM", "TIKTOK"], ["YOUTUBE"], ["TIKTOK"], ["INSTAGRAM"]] },
  11: { target: 0, videos: [] },
  12: { target: 0, videos: [["TIKTOK"]] },
  13: { target: 2, videos: [["TIKTOK"], ["TIKTOK"]] },
  14: { target: 2, videos: [] },
  15: { target: 2, videos: [["INSTAGRAM", "TIKTOK"], ["TIKTOK"]] },
  16: { target: 2, videos: [["TIKTOK"], ["YOUTUBE"]] },
  17: { target: 2, videos: [["INSTAGRAM"]], unsynced: 0 },
  18: { target: 2, videos: [["TIKTOK"], ["INSTAGRAM", "TIKTOK"], ["TIKTOK"]] },
  19: { target: 2, videos: [["TIKTOK"], ["TIKTOK"]] },
  20: { target: 2, videos: [] },
  21: { target: 2, videos: [["INSTAGRAM", "TIKTOK", "YOUTUBE"], ["TIKTOK"]] },
  22: { target: 2, videos: [["TIKTOK"]], unsynced: 1 },
  23: { target: 2, videos: [["TIKTOK"]] },
};

const NEW: Record<number, Plan> = {
  19: { target: 1, videos: [["TIKTOK"]] },
  20: { target: 1, videos: [] },
  21: { target: 1, videos: [["TIKTOK"]] },
  22: { target: 1, videos: [] },
  23: { target: 1, videos: [] },
};

function buildMonth(plan: Record<number, Plan>, futureTarget: number): DailyTargetCalendarPayload {
  let n = 0;
  const days: TargetDay[] = Array.from({ length: 31 }, (_, i) => {
    const d = i + 1;
    const day = date(d);
    if (day > TODAY) {
      return { date: day, target: futureTarget, posted: 0, status: "future", platforms: [], videos: [] };
    }
    const p = plan[d] ?? { target: 0, videos: [] };
    const videos = p.videos.map((platforms) => ({ postId: `pp-${d}-${++n}`, thumbnailUrl: poster(n), platforms }));
    const posted = videos.length + (p.unsynced ?? 0);
    const status: TargetDay["status"] =
      p.target === 0 ? "none" : posted >= p.target ? "hit" : posted > 0 ? "partial" : "missed";
    return {
      date: day,
      target: p.target,
      posted,
      status,
      platforms: [...new Set(videos.flatMap((v) => v.platforms))].sort(),
      videos,
    };
  });
  const counted = days.filter((d) => d.target > 0 && (d.date < TODAY || (d.date === TODAY && d.status === "hit")));
  return {
    month: MONTH,
    timeZone: "America/New_York",
    today: TODAY,
    days,
    summary: { hitDays: counted.filter((d) => d.status === "hit").length, targetDays: counted.length },
  };
}

function detailFor(postId: string, payload: DailyTargetCalendarPayload): PostDetailPayload {
  const day = payload.days.find((d) => d.videos.some((v) => v.postId === postId));
  const video = day?.videos.find((v) => v.postId === postId);
  const k = Number(postId.split("-").pop());
  return {
    post: {
      postId,
      platform: video?.platforms.includes("TIKTOK") ? "TIKTOK" : (video?.platforms[0] ?? "TIKTOK"),
      platformPostId: `73000000000000${k}`,
      username: "francis.cedro",
      caption: `Morning routine hook, take ${k}`,
      thumbnailUrl: video?.thumbnailUrl ?? null,
      videoUrl: `https://www.tiktok.com/@francis.cedro/video/73000000000000${k}`,
      mediaType: "VIDEO",
      postedAt: `${day?.date ?? TODAY}T15:00:00.000Z`,
      viewsSyncedAt: `${TODAY}T12:00:00.000Z`,
      importedPost: false,
      metrics: { views: 1840 * k, likes: 96 * k, comments: 7 * k, shares: 4 * k, saves: null, engagementRate: 0.056 },
    },
    copies: [],
    history: [],
    feedback: [],
    discord: { connected: true, channelMapped: false },
  };
}

function installStubFetch(payload: DailyTargetCalendarPayload) {
  window.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(typeof input === "string" ? input : (input as Request).url ?? input), window.location.origin);
    const post = /\/posts\/([^/]+)$/.exec(url.pathname);
    const body = url.pathname.endsWith("/daily-targets")
      ? payload
      : post
        ? detailFor(decodeURIComponent(post[1]), payload)
        : { error: "not stubbed" };
    return { ok: !("error" in body), status: "error" in body ? 404 : 200, json: async () => body } as unknown as Response;
  }) as typeof fetch;
}

export function CreatorTargetCalendarStates({ state }: { state: "active" | "new" }) {
  useState(() => {
    if (typeof window !== "undefined") {
      installStubFetch(state === "new" ? buildMonth(NEW, 1) : buildMonth(ACTIVE, 2));
    }
    return null;
  });
  return (
    <CreatorTargetCalendar
      creatorId="creator-1"
      orgKind="community"
      readOnly={false}
      creatorName="Francis Cedro"
    />
  );
}
