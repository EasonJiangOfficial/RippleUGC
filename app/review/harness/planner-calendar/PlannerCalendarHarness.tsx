"use client";

/**
 * Stub data for the planner-calendar harness: three deals (one with a logo,
 * one with a very long name), ~22 posts across all six phases in the current
 * week and month, a busy day with five posts, PUBLISHED / FAILED /
 * PENDING_APPROVAL rows, and daily earnings. Nothing here reaches a database.
 */
import { useState } from "react";
import { addDays, startOfWeek } from "date-fns";
import { PostCalendar } from "@/components/posts/PostCalendar";
import type { CreativePhase } from "@/lib/planner/creative-phase";

const LOGO =
  "data:image/svg+xml;utf8," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="#111"/><circle cx="16" cy="16" r="9" fill="#f5c84c"/></svg>',
  );
const thumb = (hue: number) =>
  "data:image/svg+xml;utf8," +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="36" height="64"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="hsl(${hue},55%,62%)"/><stop offset="1" stop-color="hsl(${hue + 40},45%,32%)"/></linearGradient></defs><rect width="36" height="64" fill="url(#g)"/></svg>`,
  );

const CAMPAIGNS = [
  { id: "c-sun", name: "Sunday Riley", color: "#d9822b", logoUrl: LOGO },
  { id: "c-long", name: "The Ordinary Skincare Holiday Glow Campaign 2026", color: "#6c5ce7", logoUrl: null },
  { id: "c-fit", name: "Gymshark", color: "#16a085", logoUrl: null },
];

type Seed = [dayOffset: number, hour: number, minute: number, title: string, campaignId: string | null, phase: CreativePhase, status: string, platforms: string[], hue: number | null];

// Day offsets from the start of the current week (0 = Sunday).
const SEEDS: Seed[] = [
  [0, 10, 0, "Morning routine, 3 products I actually finish", "c-sun", "POSTED", "PUBLISHED", ["TIKTOK", "INSTAGRAM"], 20],
  [1, 9, 30, "Unboxing the holiday glow set", "c-long", "POSTED", "PUBLISHED", ["TIKTOK"], 280],
  [1, 18, 0, "Leg day but make it 12 minutes", "c-fit", "FEEDBACK", "SCHEDULED", ["INSTAGRAM"], 150],
  // The busy day: five posts.
  [2, 8, 0, "Retinol myths in 30 seconds", "c-sun", "EDITING", "SCHEDULED", ["TIKTOK", "YOUTUBE"], 30],
  [2, 11, 15, "Get ready with me: date night glow", "c-long", "FILMING", "SCHEDULED", ["TIKTOK"], null],
  [2, 13, 0, "Gym bag essentials", "c-fit", "NOT_STARTED", "SCHEDULED", [], null],
  [2, 16, 30, "Before and after: 4 weeks of vitamin C serum, honest review with no filter at all", "c-sun", "FEEDBACK", "PENDING_APPROVAL", ["INSTAGRAM", "FACEBOOK"], 45],
  [2, 20, 0, "Night routine ASMR", null, "ERROR", "FAILED", ["TIKTOK"], 200],
  [3, 12, 0, "Hydration hack you never tried", "c-long", "EDITING", "SCHEDULED", ["TIKTOK", "INSTAGRAM"], 300],
  [3, 17, 45, "Protein oats three ways", "c-fit", "FILMING", "SCHEDULED", ["YOUTUBE"], null],
  [4, 10, 0, "SPF reapplication over makeup", "c-sun", "NOT_STARTED", "SCHEDULED", ["TIKTOK"], null],
  [4, 15, 0, "Holiday gift guide under $30", "c-long", "FEEDBACK", "SCHEDULED", ["INSTAGRAM"], 330],
  [5, 9, 0, "Pull day, form check", "c-fit", "EDITING", "SCHEDULED", ["TIKTOK", "SNAPCHAT"], 160],
  [5, 19, 0, "Skin barrier repair diary, day 7", "c-sun", "FILMING", "SCHEDULED", ["TIKTOK"], null],
  [6, 11, 0, "Weekend reset, clean with me", null, "NOT_STARTED", "SCHEDULED", [], null],
  // Elsewhere in the month.
  [-6, 12, 0, "Last week recap", "c-sun", "POSTED", "PUBLISHED", ["TIKTOK"], 10],
  [-5, 14, 0, "Glow serum first impressions", "c-long", "POSTED", "PUBLISHED", ["INSTAGRAM"], 290],
  [-5, 18, 0, "Cardio myths", "c-fit", "ERROR", "FAILED", ["YOUTUBE"], 170],
  [9, 10, 0, "Toner vs essence", "c-sun", "NOT_STARTED", "SCHEDULED", [], null],
  [10, 13, 0, "Winter skin swap", "c-long", "FILMING", "SCHEDULED", ["TIKTOK"], null],
  [12, 9, 0, "Upper body in 20", "c-fit", "NOT_STARTED", "SCHEDULED", [], null],
  [12, 16, 0, "Holiday glow, part 2", "c-long", "NOT_STARTED", "SCHEDULED", [], null],
];

function buildPosts(base: Date) {
  return SEEDS.map(([day, hour, minute, title, campaignId, phase, status, platforms, hue], i) => {
    const at = addDays(base, day);
    at.setHours(hour, minute, 0, 0);
    return {
      id: `h-${i}`,
      description: title,
      status,
      scheduledAt: at.toISOString(),
      campaignId,
      creativePhase: phase,
      video: hue == null ? null : { id: `v-${i}`, filename: `clip-${i}.mp4`, thumbnailUrl: thumb(hue) },
      targets: platforms.map((p, j) => ({ id: `t-${i}-${j}`, connectedAccount: { platform: p, username: "fixture.creator" } })),
    };
  });
}

function buildFinances(base: Date) {
  const days: [number, number, number][] = [[-6, 18.5, 4200], [-5, 6.25, 1300], [0, 12.4, 2900], [1, 31, 7100], [2, 4.8, 900]];
  const earnings = days.map(([d, totalEarned, totalViews]) => {
    const at = addDays(base, d);
    at.setHours(12, 0, 0, 0);
    return { postedAt: at.toISOString(), totalEarned, totalViews, campaignId: "c-sun" };
  });
  return { earnings, campaignEarnings: [], summary: {} };
}

function installStubFetch() {
  const q = new URLSearchParams(window.location.search);
  const base = startOfWeek(new Date());
  const posts = q.get("empty") === "1" ? [] : buildPosts(base);
  const financesFail = q.get("finances") === "fail";
  window.fetch = (async (input: RequestInfo | URL) => {
    const url = String(typeof input === "string" ? input : ((input as Request).url ?? input));
    const json = (body: unknown, ok = true) =>
      ({ ok, status: ok ? 200 : 500, json: async () => body }) as unknown as Response;
    await new Promise((r) => setTimeout(r, 120));
    if (url.includes("/api/posts")) return json(posts);
    if (url.includes("/api/campaigns")) return json(CAMPAIGNS);
    if (url.includes("/api/finances")) {
      if (financesFail) return json({ error: "boom" }, false);
      // Only the month that holds this week's start gets earnings, which is
      // enough to show day figures and a period total.
      return json(buildFinances(base));
    }
    return json({});
  }) as typeof fetch;
}

export function PlannerCalendarHarness() {
  const [focus] = useState<CreativePhase | null>(() => {
    if (typeof window === "undefined") return null;
    installStubFetch();
    return (new URLSearchParams(window.location.search).get("focus") as CreativePhase | null) ?? null;
  });
  const earnings =
    typeof window === "undefined" || new URLSearchParams(window.location.search).get("earnings") !== "0";
  return (
    <PostCalendar
      showEarnings={earnings}
      focusPhase={focus}
      onPostClick={() => {}}
      toolbarEnd={
        <button type="button" className="rounded-md border border-themed px-2.5 py-1 text-control font-medium text-themed-muted">
          View
        </button>
      }
    />
  );
}
