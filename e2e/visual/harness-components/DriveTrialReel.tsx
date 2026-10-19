"use client";
/**
 * The REAL DriveAutoPostSettings on a Boosted deal whose only Instagram account
 * Swello made trial-reel eligible, with a saved folder trial reel ON and
 * Facebook ON (README level 3: real import, stubbed fetch, no database).
 * Fetch stub pattern from DriveAutoPostRail.tsx.
 */
import { useState } from "react";
import { DriveAutoPostSettings } from "@/components/posts/DriveAutoPostSettings";

const CAMPAIGN_ID = "camp-harness-trial";
const IG = { id: "acct-partner-ig", platform: "INSTAGRAM", username: "kentinvests", tokenExpiresAt: null, provider: "PARTNER", swelloInstagramAvailable: true, swelloFacebookCrosspostAvailable: true, swelloTrialReelAvailable: true, boostedFacebookCrosspost: true };

const SNAP = { id: "acct-partner-sc", platform: "SNAPCHAT", username: "kenthustles", tokenExpiresAt: null, provider: "PARTNER" };

/** `snapchat`: the deal also has a Snapchat account, saved on the folder. */
function installStubFetch(snapchat: boolean) {
  const accounts = snapchat ? [IG, SNAP] : [IG];
  const json = (body: unknown) => ({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) }) as unknown as Response;
  window.fetch = (async (input: RequestInfo | URL) => {
    const url = String(typeof input === "string" ? input : ((input as Request).url ?? input));
    if (url.startsWith("/api/user/plan")) return json({ isPro: true, isUltra: false, trial: { isTrialing: false }, proFeaturesAvailable: true, softwareFeaturesAvailable: true });
    if (url.startsWith("/api/campaigns?") || url === "/api/campaigns") return json([{ id: CAMPAIGN_ID, name: "Kent Invests", color: null, dailyVideos: 3, fulfilment: "BOOSTED", connectedAccounts: accounts, brandId: null, brand: null, defaultHashtags: null }]);
    if (url.includes("/drive-watch")) return json({
      swelloUseAccountDefaults: null, igFacebookCrosspost: true, swelloTrialReel: true, id: "wf-trial", campaignId: CAMPAIGN_ID, folderId: "1AbCdEfGhIjKlMnOpQrStUvWxYz", folderName: "Kent Invests — READY",
      rawFolderId: null, rawFolderName: null, readyFolderId: null, readyFolderName: null, lastCheckedAt: new Date().toISOString(), isActive: true, scheduleInterval: null, scheduleStartTime: null,
      customTimes: JSON.stringify(["09:00", "15:00"]), timezone: "America/New_York", autoApprove: true, premiumRail: true, postWindowStartHour: 9, postWindowEndHour: 18,
      postToAccountIds: accounts.map(a => a.id), driveConnected: true, tiktokPrivacyLevel: null, tiktokAllowComment: false, tiktokAllowDuet: false, tiktokAllowStitch: false, tiktokIsBrandOrganic: false, tiktokIsBrandedContent: false,
      youtubePrivacy: null, youtubeCategoryId: null, youtubeMadeForKids: null, igTrialReelType: null, captionMode: "filename", customCaption: null,
    });
    if (url.includes("/premium-rail")) return json({ plan: "PRO", planEligible: true, railAvailable: true, creditMetered: true, balanceCredits: 100, requiredCredits: 0.5, accountStatus: "ACTIVE" });
    return json({});
  }) as typeof fetch;
}

export function DriveTrialReel({ snapchat = false }: { snapchat?: boolean } = {}) {
  useState(() => { if (typeof window !== "undefined") installStubFetch(snapchat); return null; });
  return <DriveAutoPostSettings />;
}
