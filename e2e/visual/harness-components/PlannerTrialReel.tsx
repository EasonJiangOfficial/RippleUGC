"use client";

/**
 * Visual harness — the REAL PlannerSlideout create form with a Boosted
 * Instagram account Swello made trial-reel eligible (the capture turns the
 * trial reel on), plus a Snapchat account. Derived from PlannerSlideoutCrosspost.
 *
 * (Original header follows.) The REAL PlannerSlideout on a boosted UGC deal whose
 * Facebook cross-post is ON and whose Page is linked (owner, 2026-10-12:
 * "If it's on by default for the UGC on the UGC deal page, then on the
 * slideout, for every post, it should be automatically on").
 *
 *   ?state=new          a new post: Instagram only, the switch follows the deal (ON)
 *   ?state=blank-draft  a target-less draft with Instagram, TikTok and YouTube
 *                       picked, a video attached and an empty caption: the
 *                       switch is ON and the YouTube title is the filename
 *   ?state=edit         an existing post whose Instagram target is NULL:
 *                       "Facebook on · UGC deal setting", Edit opens ON
 *   state="sent"        (planner-trial-reel-sent) a post already sent to
 *                       Swello with a saved trial reel: the Edit card shows it
 *                       ON and read-only (D10)
 *
 * Real component, stubbed transport. No database; the route 404s in production.
 */
import { useState } from "react";
import { SessionProvider } from "next-auth/react";

import { ToastProvider } from "@/lib/toast-context";
import { PlannerSlideout } from "@/components/posts/PlannerSlideout";
import { priceCredits } from "@/lib/credits/rates";
import { HARNESS_PREMIUM_RAIL_GATES } from "@/e2e/visual/fixtures/boosted-differentiation";

const POST_ID = "harness-trial-post";
const CAMPAIGN_ID = "harness-crosspost-deal";

const IG = { id: "acc-ig", platform: "INSTAGRAM", username: "kentinvests", tokenExpiresAt: null, provider: "PARTNER", swelloInstagramAvailable: true, swelloFacebookCrosspostAvailable: true, boostedFacebookCrosspost: true, swelloTrialReelAvailable: true };
const SC = { id: "acc-sc", platform: "SNAPCHAT", username: "kenthustles", tokenExpiresAt: null, provider: "PARTNER", boostedFacebookCrosspost: null };
const TT = { id: "acc-tt", platform: "TIKTOK", username: "sleepgummies", tokenExpiresAt: null, provider: "PARTNER", swelloTikTokDefaultsAvailable: true, boostedFacebookCrosspost: null };
const YT = { id: "acc-yt", platform: "YOUTUBE", username: "sleepgummies", tokenExpiresAt: null, provider: "PARTNER", swelloYouTubeDefaultsAvailable: true, boostedFacebookCrosspost: null };

function jsonResponse(body: unknown, status = 200): Response {
  return { ok: status < 400, status, json: async () => body } as unknown as Response;
}

function post(state: string) {
  const sent = state === "sent";
  const edit = state === "edit" || sent;
  return {
    ...(sent ? { publishTransport: "SWELLO" } : {}),
    id: POST_ID,
    description: edit ? "Three things I wish I knew before my night routine" : "",
    script: null,
    hashtags: null,
    status: "SCHEDULED",
    premiumRail: true,
    rejectionReason: null,
    scheduledAt: "2077-08-20T15:00:00.000Z",
    createdAt: "2026-10-12T09:00:00.000Z",
    warmupScheduled: false,
    video: { id: "harness-video", filename: "night-routine-take-3.mp4", sizeBytes: "104857600", mimeType: "video/mp4" },
    videoUrl: null,
    campaign: { id: CAMPAIGN_ID, name: "Sleep Gummies", color: "#3b82f6", brandId: null },
    targets: sent
      ? [
          { id: "t-ig", status: "SCHEDULED", publishedAt: null, viewCount: null, platformPostId: null, igFacebookCrosspost: true, swelloTrialReel: true, submissionStatus: "ACCEPTED", remoteScheduledFor: "2077-08-20T15:12:00.000Z", connectedAccount: IG, metrics: null },
          { id: "t-sc", status: "SCHEDULED", publishedAt: null, viewCount: null, platformPostId: null, submissionStatus: "ACCEPTED", remoteScheduledFor: "2077-08-20T15:31:00.000Z", connectedAccount: SC, metrics: null },
        ]
      : edit
      ? [
          { id: "t-ig", status: "SCHEDULED", publishedAt: null, viewCount: null, platformPostId: null, igFacebookCrosspost: null, igTrialReelType: null, connectedAccount: IG, metrics: null },
          { id: "t-yt", status: "SCHEDULED", publishedAt: null, viewCount: null, platformPostId: null, swelloUseAccountDefaults: true, youtubeTitle: null, connectedAccount: YT, metrics: null },
        ]
      : [],
    totalViews: 0,
    revenue: null,
    logs: [],
    reviewLink: null,
  };
}

function installStubFetch(state: string) {
  const gate = HARNESS_PREMIUM_RAIL_GATES.eligible;
  const body = post(state);
  // Nothing in this harness may reach the dev server's database.
  (window as unknown as { EventSource: unknown }).EventSource = class { close() {} addEventListener() {} removeEventListener() {} };
  window.fetch = (async (input: RequestInfo | URL) => {
    const url = String(typeof input === "string" ? input : ((input as Request).url ?? input));
    if (url.includes("/api/user/plan")) return jsonResponse({ isPro: gate.planEligible });
    if (url.includes("/api/credits/balance")) {
      return jsonResponse({ metered: true, plan: gate.plan, balanceCredits: 90, monthlyAllotmentCredits: 60, postCostCredits: priceCredits("PREMIUM_POST", 1), editCostCredits: priceCredits("EDIT", 1), accountStatus: "ACTIVE", currentCycleKey: "2026-10", lowBalance: false });
    }
    if (url.includes("/api/posts/premium-rail") || url.includes("/api/credits")) return jsonResponse(gate);
    if (url.includes(`/api/posts/${POST_ID}`)) return jsonResponse(body);
    return jsonResponse({});
  }) as typeof fetch;
}

export function PlannerTrialReel({ state }: { state: string }) {
  useState(() => {
    if (typeof window !== "undefined") installStubFetch(state);
    return null;
  });
  const accounts = state === "new" || state === "sent" ? [IG, SC] : [IG, TT, YT];
  const campaign = { id: CAMPAIGN_ID, name: "Sleep Gummies", color: "#3b82f6", defaultHashtags: undefined, connectedAccounts: accounts, brandId: null, brand: null, requiredPlatforms: [], fulfilment: "BOOSTED" as const };
  const session = { user: { id: "harness-creator", name: "Harness Creator", email: "harness-creator@example.invalid" }, expires: "2099-01-01T00:00:00.000Z" };
  return (
    <SessionProvider session={session as never}>
      <ToastProvider>
        <div className="min-h-screen surface-page">
          <PlannerSlideout
            open
            onClose={() => {}}
            campaignId={campaign.id}
            campaignName={campaign.name}
            campaignColor={campaign.color}
            campaignAccounts={accounts}
            campaigns={[campaign as never]}
            prefillDate="2077-08-20T15:00:00.000Z"
            {...(state === "new" ? {} : { existingPostId: POST_ID })}
            onPostCreated={() => {}}
            onPostUpdated={() => {}}
          />
        </div>
      </ToastProvider>
    </SessionProvider>
  );
}
