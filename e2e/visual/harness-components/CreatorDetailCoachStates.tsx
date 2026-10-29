"use client";

/**
 * Visual harness for the coach creator page: the REAL
 * `app/community/creators/[id]/page.tsx` default export (identity block,
 * Videos card, target calendar, Progress log | Reminders, ops tabs), with
 * only `window.fetch` stubbed. The stub is installed during the first render,
 * before any child's mount-time fetch, and answers every route the page tree
 * calls; anything else under /api is a 404, never the network.
 *
 *  - "new"     S1: the owner's screenshot creator — 1 TikTok account, 2
 *              videos, 1 UGC deal, no brands, empty notes, no roadmap, no
 *              Discord channel mapped.
 *  - "active"  S2: a student three weeks in — 12-step roadmap, 30 check-ins,
 *              5 reminders (2 done), 24 videos on 3 platforms, status and
 *              tracker set, 1 open alert, 1 account needing reconnect, a
 *              month of targets (hits, partials, misses).
 *  - `view=readonly` S5: the same student under a View-as session (the
 *              impersonation status answers impersonating), so no composer.
 *  - `twin=brand` the same fixture on `app/brand/creators/[id]/page.tsx`: the
 *              coaching blocks, then the brand-only cards (payout info is
 *              stubbed with a Total paid; the rest show their unavailable states).
 *
 * Dates are relative to the browser's clock so the month grid, the 7-day
 * count and every "n days ago" stay true whenever this runs. Thumbnails are
 * inline SVG posters: no network, no DB.
 */
import { useState } from "react";
import CommunityCreatorDetailPage from "@/app/community/creators/[id]/page";
import BrandCreatorDetailPage from "@/app/brand/creators/[id]/page";
import { ImpersonationBanner } from "@/components/ImpersonationBanner";
import type { TopVideo } from "@/lib/community/dashboard-types";
import type { DailyTargetCalendarPayload, TargetDay } from "@/lib/org/daily-target-calendar";
import type { PostDetailPayload } from "@/lib/org/post-detail";

export type CreatorDetailCoachState = "new" | "active";

const CREATOR_ID = "creator-1";
const DAY = 86_400_000;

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

/** Local "YYYY-MM-DD" for a Date (the calendar speaks the creator's zone; here, the browser's). */
function ymd(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function daysAgo(n: number, hour = 15): Date {
  const d = new Date(Date.now() - n * DAY);
  d.setHours(hour, 0, 0, 0);
  return d;
}

type P = TopVideo["platform"];
interface Fixture {
  name: string;
  username: string;
  joinedDaysAgo: number;
  /** Per video: days ago, and the platforms it is on (first = representative). */
  videos: ReadonlyArray<readonly [number, readonly P[]]>;
  /** Daily target while a deal is active (from `joinedDaysAgo`). */
  target: number;
  /** Days ago with no active deal target (a paused day). */
  offDays: readonly number[];
  captions: readonly string[];
}

const NEW: Fixture = {
  name: "Francis Cedro",
  username: "francis.cedro",
  joinedDaysAgo: 9,
  videos: [
    [1, ["TIKTOK"]],
    [3, ["TIKTOK"]],
  ],
  target: 1,
  offDays: [],
  captions: ["Morning routine before class", "What I eat on a study day"],
};

const T: P = "TIKTOK";
const I: P = "INSTAGRAM";
const Y: P = "YOUTUBE";
const ACTIVE: Fixture = {
  name: "Jordan Reyes",
  username: "jordanreyes",
  joinedDaysAgo: 19,
  // 24 videos on 3 platforms; cross-posts are one video.
  videos: [
    [0, [T]],
    [1, [T, I]], [1, [Y]],
    [2, [T]],
    [4, [T]], [4, [I, T, Y]],
    [5, [T]], [5, [T]], [5, [I]],
    [6, [T, I]],
    [7, [T]], [7, [Y]],
    [9, [T]], [9, [T]],
    [10, [I]],
    [11, [T]], [11, [T, Y]],
    [13, [T]], [13, [I]],
    [14, [T]],
    [15, [T, I]], [15, [T]],
    [17, [T]], [17, [Y]],
  ],
  target: 2,
  offDays: [12],
  captions: [
    "3 study apps I actually use",
    "POV: finals week at 2am",
    "The flashcard trick nobody told me",
    "Day in my life as a pre-med",
    "Rating every highlighter I own",
    "How I take notes in lectures",
    "My desk setup for long sessions",
    "Studying with me for 25 minutes",
    "What I wish I knew freshman year",
    "Library tier list",
    "One habit that fixed my mornings",
    "Reacting to my old notes",
  ],
};

function topVideos(f: Fixture): TopVideo[] {
  return f.videos.map(([ago, platforms], i) => {
    const n = i + 1;
    const views = 900 + ((n * 7919) % 97) * 431 + (n === 6 ? 48_000 : 0);
    const platform = platforms[0];
    return {
      postId: `pp-${n}`,
      platformPostId: `73000000000${n}`,
      platform,
      thumbnailUrl: poster(n),
      permalinkUrl: `https://www.tiktok.com/@${f.username}/video/73000000000${n}`,
      caption: f.captions[i % f.captions.length],
      views,
      likes: Math.round(views * (0.04 + (n % 5) * 0.006)),
      comments: Math.round(views * 0.004) + (n % 3),
      creatorId: CREATOR_ID,
      creatorName: f.name,
      username: f.username,
      // Never in the future: a tile read "in 7 hours" before noon.
      postedAt: new Date(Math.min(daysAgo(ago, 12 + (n % 8)).getTime(), Date.now() - 20 * 60_000)).toISOString(),
      shares: Math.round(views * 0.003),
      saves: Math.round(views * 0.006),
      platforms: [...platforms],
    };
  });
}

const SORT_KEY = {
  views: (v: TopVideo) => v.views,
  likes: (v: TopVideo) => v.likes,
  comments: (v: TopVideo) => v.comments,
  shares: (v: TopVideo) => v.shares ?? 0,
  saves: (v: TopVideo) => v.saves ?? 0,
} as const;

/** Contract D, in memory: sort (metric desc, postedAt desc, id asc), range, page. */
function videosPage(all: TopVideo[], params: URLSearchParams) {
  const sort = params.get("sort") ?? "recent";
  const range = params.get("range") ?? "all";
  const offset = Number(params.get("offset") ?? 0);
  const limit = Number(params.get("limit") ?? 12);
  const span = { day: 1, week: 7, month: 30 }[range as "day" | "week" | "month"];
  const rows = all
    .filter((v) => !span || Date.parse(v.postedAt) >= Date.now() - span * DAY)
    .sort((a, b) => {
      const key = SORT_KEY[sort as keyof typeof SORT_KEY];
      const byMetric = key ? key(b) - key(a) : 0;
      return byMetric || b.postedAt.localeCompare(a.postedAt) || a.postId.localeCompare(b.postId);
    });
  const page = rows.slice(offset, offset + limit);
  return {
    videos: page,
    nextOffset: offset + limit < rows.length ? offset + limit : null,
    total: rows.length,
    range,
  };
}

/** Contract C for the current month, from the same videos the Videos card lists. */
function calendar(f: Fixture, videos: TopVideo[]): DailyTargetCalendarPayload {
  const today = new Date();
  const todayKey = ymd(today);
  const first = new Date(today.getFullYear(), today.getMonth(), 1);
  const length = new Date(today.getFullYear(), today.getMonth() + 1, 0).getDate();
  const joined = ymd(daysAgo(f.joinedDaysAgo));
  const off = new Set(f.offDays.map((n) => ymd(daysAgo(n))));
  const days: TargetDay[] = Array.from({ length }, (_, i) => {
    const date = ymd(new Date(first.getFullYear(), first.getMonth(), i + 1));
    const target = date >= joined && !off.has(date) ? f.target : 0;
    if (date > todayKey) {
      return { date, target, posted: 0, status: "future", platforms: [], videos: [] };
    }
    const mine = videos.filter((v) => ymd(new Date(v.postedAt)) === date);
    const posted = mine.length;
    return {
      date,
      target,
      posted,
      status: target === 0 ? "none" : posted >= target ? "hit" : posted > 0 ? "partial" : "missed",
      platforms: [...new Set(mine.flatMap((v) => v.platforms ?? [v.platform]))].sort(),
      videos: mine.map((v) => ({
        postId: v.postId,
        thumbnailUrl: v.thumbnailUrl,
        platforms: [...(v.platforms ?? [v.platform])],
      })),
    };
  });
  const counted = days.filter(
    (d) => d.target > 0 && (d.date < todayKey || (d.date === todayKey && d.status === "hit")),
  );
  return {
    month: todayKey.slice(0, 7),
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    today: todayKey,
    days,
    summary: { hitDays: counted.filter((d) => d.status === "hit").length, targetDays: counted.length },
  };
}

function detail(f: Fixture, v: TopVideo, active: boolean): PostDetailPayload {
  const n = Number(v.postId.split("-").pop());
  const platformMetrics = (platform: string, scale: number) => ({
    views: Math.round(v.views * scale),
    likes: Math.round(v.likes * scale),
    comments: Math.round(v.comments * scale),
    shares: platform === "YOUTUBE" ? null : Math.round((v.shares ?? 0) * scale),
    saves: platform === "YOUTUBE" || platform === "TIKTOK" ? null : Math.round((v.saves ?? 0) * scale),
  });
  const posted = Date.parse(v.postedAt);
  const points = Array.from({ length: 8 }, (_, k) => ({
    capturedAt: new Date(posted + (k + 1) * 6 * 3_600_000).toISOString(),
    views: Math.round(v.views * (1 - Math.pow(0.62, k + 1))),
  })).filter((p) => Date.parse(p.capturedAt) <= Date.now());
  const m = platformMetrics(v.platform, 1);
  return {
    post: {
      postId: v.postId,
      platform: v.platform,
      platformPostId: v.platformPostId,
      username: f.username,
      caption: v.caption,
      thumbnailUrl: v.thumbnailUrl,
      videoUrl: v.permalinkUrl,
      mediaType: "VIDEO",
      postedAt: v.postedAt,
      viewsSyncedAt: new Date(Date.now() - 2 * 3_600_000).toISOString(),
      importedPost: false,
      metrics: { ...m, engagementRate: (m.likes + m.comments) / Math.max(1, m.views) },
    },
    copies: (v.platforms ?? []).slice(1).map((platform, k) => ({
      postId: `${v.postId}-copy-${k}`,
      platform,
      username: f.username,
      videoUrl: null,
      metrics: platformMetrics(platform, 0.35 - k * 0.1),
    })),
    history: points.length > 1 ? [{ id: v.postId, platform: v.platform, username: f.username, points }] : [],
    feedback:
      active && n === 1
        ? [
            {
              id: "fb-2",
              body: "The hook lands. Cut the first second so the text is on screen before the scroll.",
              authorName: "Dana Kim",
              createdAt: new Date(Date.now() - 5 * 3_600_000).toISOString(),
              discordStatus: "SENT",
            },
            {
              id: "fb-1",
              body: "Try the caption as a question next time.",
              authorName: "Dana Kim",
              createdAt: new Date(Date.now() - 2 * DAY).toISOString(),
              discordStatus: "NO_CHANNEL",
            },
          ]
        : [],
    discord: { connected: true, channelMapped: active },
  };
}

function heroPayload(f: Fixture, videos: TopVideo[], active: boolean) {
  const totalViews = videos.reduce((s, v) => s + v.views, 0);
  // Contract E: the calendar's posted over the last 7 local days, today included.
  const lastWeek = new Set(Array.from({ length: 7 }, (_, i) => ymd(daysAgo(i))));
  const week = videos.filter((v) => lastWeek.has(ymd(new Date(v.postedAt)))).length;
  return {
    now: {
      status: active ? { id: "st-1", label: "Posting daily", color: "#16a34a" } : null,
      tracker: active
        ? {
            light: "YELLOW",
            startDate: daysAgo(f.joinedDaysAgo).toISOString(),
            milestone: "First video past 50K views",
            notes: "Hooks run past three seconds; the intro needs cutting",
            phase: { id: "ph-2", label: "Phase 2", sortOrder: 1 },
          }
        : { light: null, startDate: null, milestone: null, notes: null, phase: null },
      dayN: f.joinedDaysAgo,
      roadmap: active ? { done: 5, total: 12, overdue: 2 } : null,
      // The newest MEMBER entry in the progress log below.
      lastCheckIn: active ? entryDate(0) : null,
      videosLast7d: week,
      openAlerts: active ? [{ id: "al-1", title: "Views down 41% vs last week" }] : [],
    },
    creator: {
      id: CREATOR_ID,
      name: f.name,
      image: null,
      username: f.username,
      joinedAt: daysAgo(f.joinedDaysAgo, 10).toISOString(),
      totalViews,
      videoCount: videos.length,
      platforms: active ? ["INSTAGRAM", "TIKTOK", "YOUTUBE"] : ["TIKTOK"],
      connectedAccountCount: active ? 3 : 1,
      brands: active ? ["Lumen Labs"] : [],
      brandCount: active ? 1 : 0,
      campaigns: [],
      campaignCount: 0,
      publicProfileUrl: active ? "/portfolio/jordanreyes" : null,
      accounts: active
        ? [
            { platform: "TIKTOK", username: "jordanreyes", profileUrl: "https://www.tiktok.com/@jordanreyes", needsReauth: false },
            { platform: "INSTAGRAM", username: "jordan.reyes", profileUrl: "https://www.instagram.com/jordan.reyes", needsReauth: true },
            { platform: "YOUTUBE", username: "jordanreyes", profileUrl: "https://www.youtube.com/@jordanreyes", needsReauth: false },
          ]
        : [{ platform: "TIKTOK", username: f.username, profileUrl: `https://www.tiktok.com/@${f.username}`, needsReauth: false }],
    },
    campaignOptions: active
      ? [
          { id: "deal-1", name: "Lumen Labs launch" },
          { id: "deal-2", name: "Study content" },
        ]
      : [{ id: "deal-1", name: "Study content" }],
  };
}

const CHECK_INS = [
  "Posted the flashcard video, hook took four tries",
  "Filmed three drafts, editing tomorrow",
  "Slow day, exams. Posted one",
  "Tried the question caption, more comments",
  "Batch-filmed the weekend videos",
  "Behind on the roadmap module, catching up tonight",
];

/** Progress-log entry dates are UTC midnights; entry i is i + 1 days back. */
function entryDate(i: number): string {
  const d = daysAgo(i + 1);
  return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())).toISOString();
}

function progressLog(active: boolean) {
  if (!active) return { entries: [] };
  const entries = Array.from({ length: 30 }, (_, i) => {
    const leader = i % 7 === 3;
    const date = new Date(entryDate(i));
    return {
      id: `pl-${i}`,
      authorRole: leader ? "LEADER" : "MEMBER",
      visibility: leader ? "PRIVATE" : "SHARED",
      authorName: leader ? "Dana Kim" : "Jordan Reyes",
      entryDate: date.toISOString(),
      body: leader ? "Push the 50K milestone: re-cut the top video for Reels." : CHECK_INS[i % CHECK_INS.length],
      createdAt: date.toISOString(),
      updatedAt: date.toISOString(),
      editable: leader,
    };
  });
  return { entries };
}

function reminders(active: boolean) {
  if (!active) return { reminders: [] };
  const due = (n: number) => ymd(new Date(Date.now() + n * DAY));
  const row = (id: string, n: number, body: string, done: boolean, you: boolean) => ({
    id,
    dueOn: due(n),
    body,
    doneAt: done ? new Date(Date.now() - DAY).toISOString() : null,
    createdAt: new Date(Date.now() - 6 * DAY).toISOString(),
    createdByName: you ? "Dana Kim" : "Sam Ortiz",
    createdByYou: you,
  });
  return {
    reminders: [
      row("r-1", -1, "Check the re-cut of the top video went up on Reels", false, true),
      row("r-2", 0, "1:1 call about hooks", false, false),
      row("r-3", 3, "Review week 4 roadmap progress", false, true),
      row("r-4", -4, "Send the hook examples doc", true, true),
      row("r-5", -6, "Reconnect Instagram reminder", true, false),
    ],
  };
}

function roadmap() {
  const titles = [
    "Set up your accounts", "Find 10 reference videos", "Film your first hook", "Post 3 videos",
    "Study your top video", "Write 5 hooks", "Batch-film a week", "Post daily for 7 days",
    "First 10K video", "Re-cut for a second platform", "Pitch a brand", "Review your month",
  ];
  const steps = titles.map((title, i) => {
    const week = Math.floor(i / 3) + 1;
    const dueDate = new Date(Date.now() + (i - 6) * 2 * DAY).toISOString();
    const done = i < 5;
    const status = done ? "done" : i < 7 ? "overdue" : i === 7 ? "due" : "upcoming";
    return {
      id: `step-${i}`,
      kind: i % 4 === 0 ? "LESSON" : "TODO",
      title,
      week,
      weekTitle: ["Foundations", "First posts", "Consistency", "Growth"][week - 1],
      status,
      startDate: null,
      dueDate,
      completedAt: done ? new Date(Date.now() - (6 - i) * DAY).toISOString() : null,
    };
  });
  return {
    progress: { memberName: "Jordan Reyes", title: "Creator roadmap", steps, total: 12, done: 5, overdue: 2, pct: 42 },
  };
}

export type CreatorDetailCoachTwin = "community" | "brand";

function installStubFetch(state: CreatorDetailCoachState, readOnly: boolean, twin: CreatorDetailCoachTwin) {
  const active = state === "active";
  const f = active ? ACTIVE : NEW;
  const videos = topVideos(f);
  const month = calendar(f, videos);
  const real = window.fetch.bind(window);
  const json = (body: unknown, status = 200) =>
    ({ ok: status < 400, status, json: async () => body }) as unknown as Response;
  let feedbackSeq = 0;

  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const url = new URL(raw, window.location.origin);
    const path = url.pathname;
    const method = init?.method ?? "GET";
    if (!path.startsWith("/api/")) return real(input as RequestInfo, init);

    if (path === "/api/community/impersonate/status") {
      return json(readOnly ? { impersonating: true, name: f.name, home: "/community/dashboard" } : { impersonating: false });
    }
    const base = `/api/${twin}/creators/${CREATOR_ID}`;
    if (path === base) {
      const hero = heroPayload(f, videos, active);
      return json(
        twin === "brand"
          ? {
              ...hero,
              // The brand route sends the email; the page must never print it.
              creator: { ...hero.creator, email: "creator@example.com", totalPaid: active ? 1840.5 : 0 },
              earningsPerMonth: [{ month: month.month, earnings: 0 }],
            }
          : hero,
      );
    }
    if (path === `${base}/top-videos`) return json(videosPage(videos, url.searchParams));
    if (twin === "brand" && path === `${base}/payout-info`) {
      return json(active ? { method: "PAYPAL", paypalEmailMasked: "j***@example.com" } : { method: null });
    }
    if (path === `${base}/roadmap`) return json(active ? roadmap() : { progress: null });
    if (path === `${base}/todos`) return json({ todos: [] });
    if (path === `${base}/info`) return json({ info: null });
    if (path === `/api/${twin}/settings`) return json({ todosAndWeeklyGoalsEnabled: true });
    if (path === "/api/org/member-statuses") {
      return json({
        statuses: [
          { id: "st-1", label: "Posting daily", color: "#16a34a" },
          { id: "st-2", label: "Needs a call", color: "#dc2626" },
          { id: "st-3", label: "Paused", color: "#71717a" },
        ],
      });
    }
    if (path === `/api/org/members/${CREATOR_ID}/progress-log`) return json(progressLog(active));
    if (path === `/api/org/members/${CREATOR_ID}/reminders`) return json(reminders(active));
    if (path === `/api/org/members/${CREATOR_ID}/daily-targets`) return json(month);

    const feedback = new RegExp(`^/api/org/members/${CREATOR_ID}/posts/([^/]+)/feedback$`).exec(path);
    if (feedback && method === "POST") {
      const body = JSON.parse(String(init?.body ?? "{}")) as { body?: string };
      const status = active ? "SENT" : "NO_CHANNEL";
      return json(
        {
          feedback: {
            id: `fb-new-${++feedbackSeq}`,
            body: body.body ?? "",
            authorName: "Dana Kim",
            createdAt: new Date().toISOString(),
            discordStatus: status,
          },
          discord: { status },
        },
        201,
      );
    }
    // The slideout's inline player (owner, 2026-10-24: "I should be able to
    // play these videos on ripple"): the active student's clip plays; the new
    // student's imported post shows the honest unavailable shell.
    const play = new RegExp(`^/api/org/members/${CREATOR_ID}/posts/([^/]+)/play$`).exec(path);
    if (play) {
      return json(
        active
          ? {
              state: "playable",
              reason: "source-clip",
              url: `${window.location.origin}/landing/devices/phone-screen.mp4`,
            }
          : { state: "unavailable", reason: "no-source-video" },
      );
    }
    const post = new RegExp(`^/api/org/members/${CREATOR_ID}/posts/([^/]+)$`).exec(path);
    if (post) {
      const v = videos.find((x) => x.postId === decodeURIComponent(post[1]));
      return v ? json(detail(f, v, active)) : json({ error: "Not found" }, 404);
    }
    return json({ error: "not stubbed" }, 404);
  }) as typeof window.fetch;
}

/** React 19 `use()` reads an instrumented fulfilled promise synchronously. */
function fulfilledParams(id: string): Promise<{ id: string }> {
  const value = { id };
  return Object.assign(Promise.resolve(value), { status: "fulfilled", value });
}

export function CreatorDetailCoachStates({
  state,
  readOnly,
  twin = "community",
}: {
  state: CreatorDetailCoachState;
  readOnly: boolean;
  twin?: CreatorDetailCoachTwin;
}) {
  const [params] = useState(() => {
    if (typeof window !== "undefined") installStubFetch(state, readOnly, twin);
    return fulfilledParams(CREATOR_ID);
  });
  const Page = twin === "brand" ? BrandCreatorDetailPage : CommunityCreatorDetailPage;
  // The production column's geometry. app/review/harness/layout.tsx already
  // copies the main gutter, but not the w-60 desktop sidebar or the h-14
  // phone top bar (components/layout/AppShellFrame.tsx), so this page used to
  // render 240px wider (and 56px higher on a phone) than in the app, and "first
  // tile < 300px at 1200" measured nothing. Two blank spacers restore the
  // geometry only; no copy of the real chrome.
  return (
    <ImpersonationBanner>
      <div aria-hidden className="h-14 lg:hidden" />
      <div className="flex">
        <div aria-hidden data-testid="harness-sidebar-spacer" className="hidden w-60 shrink-0 lg:block" />
        <div className="min-w-0 flex-1">
          <Page params={params} />
        </div>
      </div>
    </ImpersonationBanner>
  );
}
