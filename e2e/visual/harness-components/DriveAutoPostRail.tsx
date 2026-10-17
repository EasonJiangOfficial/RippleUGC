"use client";

/**
 * Visual harness for the REAL `components/posts/DriveAutoPostSettings.tsx` —
 * imported, not copied (README level 3), so it cannot drift from what ships.
 *
 * ═══ WHAT NEEDS SEEING (owner, 2026-08-31) ════════════════════════════════
 * *"For every campaign, for Boosted campaigns on the Google Drive thing, the
 * user should be able to select if they want it normally posted or Boosted and
 * also the hour time frames every day."*
 *
 * The panel mounts inside `AccountsModal`, behind auth, behind a Google Drive
 * OAuth connection and behind a saved watch folder — three gates that make it
 * unreachable locally (`.env.local` points at PRODUCTION, so seeding is
 * forbidden). The only thing between the real component and a screenshot is
 * that it fetches its own `/api/campaigns`, `/api/user/plan` and
 * `/api/campaigns/:id/drive-watch`, so this stubs `window.fetch` and nothing
 * else.
 *
 * ⚠️ THE STUB IS INSTALLED DURING RENDER, not in an effect: React runs a
 * parent's render body before any child's effect, and the panel fires its
 * probes on mount. Same reason as `InlineVideoPlayerStates`.
 *
 * States, via `?state=`:
 *   boosted   a BOOSTED deal, rail toggle ON (the stored default) — the list
 *             shows the PARTNER's handles.
 *   normal    the same deal with the toggle OFF — the list shows the creator's
 *             OWN accounts. Proves the list follows the rail.
 *   plain     a NORMAL deal — NO toggle at all, because the boosted rail is
 *             unreachable there, not merely unselected.
 *   boosted-native  the production shape of 2026-10-17: the folder follows the
 *             Boosted deal (premiumRail null) with native TikTok choices and
 *             consent false, and the partner TikTok IS ready for posting
 *             defaults. Account defaults are the required, unticked choice.
 */
import { useState } from "react";
import { useSearchParams } from "next/navigation";
import { DriveAutoPostSettings } from "@/components/posts/DriveAutoPostSettings";

const CAMPAIGN_ID = "camp-harness";

const PARTNER_ACCOUNTS = [
  {
    id: "acct-partner-ig",
    platform: "INSTAGRAM",
    username: "ripple.partner",
    tokenExpiresAt: null,
    provider: "PARTNER",
  },
  {
    id: "acct-partner-tt",
    platform: "TIKTOK",
    username: "ripple.partner.tt",
    tokenExpiresAt: null,
    provider: "PARTNER",
  },
];

const OWN_ACCOUNTS = [
  {
    id: "acct-own-ig",
    platform: "INSTAGRAM",
    username: "mohammedstudies",
    tokenExpiresAt: null,
    provider: null,
  },
  {
    id: "acct-own-yt",
    platform: "YOUTUBE",
    username: "mohammedstudies",
    tokenExpiresAt: null,
    provider: "YOUTUBE_DIRECT",
  },
];

function campaignRow(fulfilment: "NORMAL" | "BOOSTED", tiktokReady = false) {
  const partner = PARTNER_ACCOUNTS.map((a) => (tiktokReady && a.platform === "TIKTOK" ? { ...a, swelloTikTokDefaultsAvailable: true } : a));
  return {
    id: CAMPAIGN_ID,
    name: "Mohammed Studies",
    color: null,
    dailyVideos: 3,
    fulfilment,
    connectedAccounts:
      fulfilment === "BOOSTED"
        ? [...partner, ...OWN_ACCOUNTS]
        : OWN_ACCOUNTS,
    brandId: null,
    brand: null,
    defaultHashtags: null,
  };
}

function watchRow(premiumRail: boolean | null, swelloUseAccountDefaults: boolean | null = null) {
  return {
    swelloUseAccountDefaults,
    id: "wf-harness",
    campaignId: CAMPAIGN_ID,
    folderId: "1AbCdEfGhIjKlMnOpQrStUvWxYz",
    folderName: "Mohammed Studies — READY",
    rawFolderId: null,
    rawFolderName: null,
    readyFolderId: null,
    readyFolderName: null,
    lastCheckedAt: new Date().toISOString(),
    isActive: true,
    scheduleInterval: null,
    scheduleStartTime: null,
    customTimes: JSON.stringify(["09:00", "13:00", "17:00"]),
    timezone: "Europe/London",
    autoApprove: true,
    premiumRail,
    postWindowStartHour: 9,
    postWindowEndHour: 18,
    postToAccountIds:
      premiumRail === false
        ? OWN_ACCOUNTS.map((a) => a.id)
        : PARTNER_ACCOUNTS.map((a) => a.id),
    driveConnected: true,
    tiktokPrivacyLevel: "PUBLIC_TO_EVERYONE",
    tiktokAllowComment: true,
    tiktokAllowDuet: false,
    tiktokAllowStitch: false,
    tiktokIsBrandOrganic: false,
    tiktokIsBrandedContent: false,
    youtubePrivacy: "public",
    youtubeCategoryId: "24",
    youtubeMadeForKids: false,
    igTrialReelType: null,
    captionMode: "filename",
    customCaption: null,
  };
}

function installStubFetch(state: string) {
  const fulfilment = state === "plain" ? "NORMAL" : "BOOSTED";
  const premiumRail =
    state === "normal" ? false : state === "plain" ? null : true;
  const json = (body: unknown) =>
    ({
      ok: true,
      status: 200,
      json: async () => body,
      text: async () => JSON.stringify(body),
    }) as unknown as Response;

  window.fetch = (async (input: RequestInfo | URL) => {
    const url = String(
      typeof input === "string" ? input : ((input as Request).url ?? input),
    );
    if (url.startsWith("/api/user/plan")) {
      return json({
        isPro: true,
        isUltra: false,
        trial: { isTrialing: false },
        proFeaturesAvailable: true,
        softwareFeaturesAvailable: true,
      });
    }
    if (url.startsWith("/api/campaigns?") || url === "/api/campaigns") {
      return json([campaignRow(fulfilment, state === "boosted-native")]);
    }
    if (url.includes("/drive-watch")) return json(state === "boosted-native" ? watchRow(null, false) : watchRow(premiumRail));
    if (url.includes("/tiktok-creator-info")) {
      // TikTokPostSettings reads `privacyLevelOptions.length` unguarded, so an
      // empty stub body throws inside the real child. Answer the shape it wants.
      return json({
        creatorNickname: "Ripple Partner",
        privacyLevelOptions: [
          "PUBLIC_TO_EVERYONE",
          "MUTUAL_FOLLOW_FRIENDS",
          "SELF_ONLY",
        ],
        commentDisabled: false,
        duetDisabled: false,
        stitchDisabled: false,
        maxVideoPostDurationSec: 600,
      });
    }
    if (url.includes("/premium-rail")) {
      return json({
        plan: "PRO",
        planEligible: true,
        railAvailable: true,
        creditMetered: true,
        balanceCredits: 100,
        requiredCredits: 0.5,
        accountStatus: "ACTIVE",
      });
    }
    return json({});
  }) as typeof fetch;
}

export function DriveAutoPostRail() {
  const params = useSearchParams();
  const state = params.get("state") ?? "boosted";
  // Runs exactly once, during THIS parent's first render — before the panel
  // mounts and fires its probes.
  useState(() => {
    if (typeof window !== "undefined") installStubFetch(state);
    return null;
  });
  return <DriveAutoPostSettings key={state} />;
}
