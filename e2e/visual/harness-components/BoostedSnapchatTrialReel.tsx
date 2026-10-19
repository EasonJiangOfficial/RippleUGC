"use client";
/**
 * Boosted Snapchat + Instagram trial reels in the composer's accounts step
 * (Swello partner note, 2026-10-18). Real PlatformsStep, fixture accounts, no network.
 *   ?state=snapchat        IG + Snapchat both picked: Free badge + Snapchat warning
 *   ?state=trial-on        eligible IG, trial reel ON, Facebook ON
 *   ?state=trial-ineligible IG Swello has not made trial-reel eligible: no toggle
 */
import { useSearchParams } from "next/navigation";
import { useState } from "react";

import { PlatformsStep } from "@/components/posts/composer/ComposerPlatformsStep";
import type { ComposerAccount } from "@/components/posts/composer/NewVideoComposer";
import { DEFAULT_YOUTUBE_SETTINGS, type YouTubeSettings } from "@/components/posts/YouTubePostSettings";
import type { TikTokSettings } from "@/components/posts/TikTokPostSettings";
import type { InstagramSettings } from "@/components/posts/InstagramPostSettings";

export function BoostedSnapchatTrialReel() {
  const state = useSearchParams().get("state") ?? "snapchat";
  const ig: ComposerAccount = { id: "ig", platform: "INSTAGRAM", username: "kentinvests", tokenExpiresAt: null, provider: "PARTNER", swelloInstagramAvailable: true, swelloFacebookCrosspostAvailable: true, boostedFacebookCrosspost: true, swelloTrialReelAvailable: state !== "trial-ineligible" };
  const snap: ComposerAccount = { id: "sc", platform: "SNAPCHAT", username: "kenthustles", tokenExpiresAt: null, provider: "PARTNER" };
  const accounts = state === "snapchat" ? [ig, snap] : [ig];
  const [ids, setIds] = useState<string[]>(accounts.map(a => a.id));
  const [facebook, setFacebook] = useState<Record<string, boolean | null>>({});
  const [trial, setTrial] = useState<Record<string, boolean>>(state === "trial-on" ? { ig: true } : {});
  const [tiktok, setTiktok] = useState<Record<string, TikTokSettings>>({});
  const [youtube, setYoutube] = useState<Record<string, YouTubeSettings>>({});
  const [instagram, setInstagram] = useState<Record<string, InstagramSettings>>({});
  return <div className="max-w-xl" data-testid="boosted-snapchat-trial-reel-harness">
    <PlatformsStep hasCampaigns accounts={accounts} accountIds={ids} onToggleAccount={id => setIds(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id])} onConnectAccounts={() => {}}
      advancedOpen={state !== "snapchat"} onToggleAdvanced={() => {}} boosted
      tiktokSelected={[]} youtubeSelected={[]} instagramSelected={accounts.filter(a => a.platform === "INSTAGRAM" && ids.includes(a.id))}
      tiktokByAccount={tiktok} setTiktokByAccount={setTiktok}
      resolveYouTube={id => youtube[id] ?? DEFAULT_YOUTUBE_SETTINGS} setYoutubeByAccount={setYoutube}
      instagramByAccount={instagram} setInstagramByAccount={setInstagram}
      costNote={<p className="text-caption text-themed-muted">Boosted posting costs 1 credit: Snapchat is free.</p>}
      facebookByAccount={facebook} onFacebook={(id, value) => setFacebook(prev => ({ ...prev, [id]: value }))}
      trialReelByAccount={trial} onTrialReel={(id, value) => setTrial(prev => ({ ...prev, [id]: value }))} />
  </div>;
}
