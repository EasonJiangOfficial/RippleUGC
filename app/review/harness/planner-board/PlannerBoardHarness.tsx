"use client";

/**
 * Harness for the REAL `PlannerBoard`. `fetch` is installed DURING RENDER
 * (useState's once-only initializer) so the board's mount effect sees it.
 * Synthetic data only: three deals, twenty posts across all six phases.
 */
import { useState } from "react";
import { PlannerBoard } from "@/components/posts/PlannerBoard";

const CAMPAIGNS = [
  { id: "c-glow", name: "Glow Serum Launch", color: "#e8590c", logoUrl: "/Profile-black.png" },
  { id: "c-trail", name: "Trailhead Outdoor Gear — Winter Collection Creator Program", color: "#2f9e44", logoUrl: null },
  { id: "c-bytes", name: "Bytes Coffee", color: "#7048e8", logoUrl: null },
];

type Seed = [phase: string, status: string, campaignId: string | null, day: number, hour: number, caption: string, platforms: string[]];

const SEEDS: Seed[] = [
  ["NOT_STARTED", "DRAFT", "c-glow", 18, 9, "Morning routine with the serum, three steps", ["tiktok"]],
  ["NOT_STARTED", "DRAFT", "c-trail", 18, 9, "", []],
  ["NOT_STARTED", "DRAFT", "c-bytes", 19, 12, "POV: your coffee knows your schedule better than you do and it is honestly a little concerning", ["instagram", "tiktok"]],
  ["NOT_STARTED", "DRAFT", null, 21, 10, "Unboxing haul, no deal yet", []],
  ["FILMING", "DRAFT", "c-glow", 17, 9, "Before / after, 7 days", ["tiktok", "instagram"]],
  ["FILMING", "DRAFT", "c-trail", 17, 14, "Packing list for a cold weekend", ["youtube"]],
  ["FILMING", "DRAFT", "c-bytes", 17, 18, "Latte art fail compilation", ["tiktok"]],
  ["EDITING", "DRAFT", "c-glow", 16, 9, "Dermatologist reacts", ["tiktok", "instagram", "facebook"]],
  ["EDITING", "DRAFT", "c-trail", 16, 11, "Tent setup in under 60 seconds", ["youtube", "tiktok"]],
  ["EDITING", "PENDING_APPROVAL", "c-bytes", 16, 15, "Cold brew at 6am", ["instagram"]],
  ["FEEDBACK", "PENDING_APPROVAL", "c-glow", 15, 9, "Get ready with me, office edition", ["tiktok"]],
  ["FEEDBACK", "SCHEDULED", "c-trail", 15, 17, "Three jackets, one winner", ["instagram", "snapchat"]],
  ["ERROR", "FAILED", "c-bytes", 14, 8, "Coffee subscription honest review", ["tiktok", "instagram"]],
  ["ERROR", "FAILED", "c-glow", 14, 12, "Serum vs. moisturiser, which goes first", ["facebook"]],
  ["POSTED", "PUBLISHED", "c-glow", 10, 9, "Skincare myths, part 1", ["tiktok"]],
  ["POSTED", "PUBLISHED", "c-glow", 10, 9, "Skincare myths, part 2", ["tiktok", "instagram"]],
  ["POSTED", "PUBLISHED", "c-trail", 11, 16, "Trail snack ranking", ["youtube"]],
  ["POSTED", "PUBLISHED", "c-bytes", 12, 7, "Desk setup + coffee", ["instagram"]],
  ["POSTED", "PUBLISHED", "c-bytes", 12, 13, "What I order at every cafe", ["tiktok"]],
  ["POSTED", "PUBLISHED", "c-trail", 13, 10, "Hiking boots, 100 miles later", ["tiktok", "youtube"]],
];

const POSTS = SEEDS.map(([phase, status, campaignId, day, hour, caption, platforms], i) => ({
  id: `post-${i + 1}`,
  status,
  creativePhase: phase,
  campaignId,
  scheduledAt: new Date(2026, 10, day, hour, i % 2 ? 30 : 0).toISOString(),
  description: caption || null,
  video:
    i % 4 === 1
      ? null
      : {
          id: `vid-${i + 1}`,
          filename: `clip_${i + 1}.mp4`,
          thumbnailUrl: `/landing/inspiration/${String((i % 15) + 1).padStart(2, "0")}.jpg`,
        },
  targets: platforms.map((platform) => ({
    connectedAccount: { platform: platform.toUpperCase(), username: "harness" },
  })),
}));

function install() {
  const state = new URLSearchParams(window.location.search).get("state") ?? "populated";
  const store = state === "empty" ? [] : POSTS.map((p) => ({ ...p }));
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(typeof input === "string" ? input : ((input as Request).url ?? input));
    if (state === "loading") return new Promise<Response>(() => {});
    const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
      ({
        ok: status < 400,
        status,
        headers: new Headers({ "content-type": "application/json", ...headers }),
        json: async () => body,
      }) as unknown as Response;
    if (state === "error") return json({ error: "boom" }, 500);
    if (url.includes("/api/campaigns")) return json(CAMPAIGNS);
    const m = url.match(/\/api\/posts\/([^/?]+)$/);
    if (m && init?.method === "PATCH") {
      const p = store.find((s) => s.id === m[1]);
      if (p) Object.assign(p, JSON.parse(String(init.body)));
      return json(p ?? {});
    }
    if (url.includes("/api/posts")) {
      return json(store, 200, { "X-Ripple-Planner-Hidden": state === "populated" ? "37" : "0" });
    }
    return json({});
  }) as typeof fetch;
}

export function PlannerBoardHarness() {
  useState(() => {
    if (typeof window !== "undefined") install();
    return null;
  });
  return <PlannerBoard onCardClick={() => {}} />;
}
