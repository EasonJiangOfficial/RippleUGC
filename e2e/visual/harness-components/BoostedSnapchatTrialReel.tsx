"use client";
/**
 * Boosted Snapchat + Instagram trial reels in the composer's accounts step
 * (Swello partner note, 2026-10-18). Real PlatformsStep and real cost note
 * (driven by the picked accounts, as the composer does), fixture accounts;
 * the one fetch (credit balance) is stubbed.
 *   ?state=snapchat        IG (+ Facebook) + Snapchat picked: 1.5 credits + Snapchat warning
 *   ?state=snapchat-nofb   IG + Snapchat, Facebook off: 1 credit + Snapchat warning
 *   ?state=snapchat-only   only Snapchat picked: 0.5 credits
 *   ?state=trial-on        eligible IG, trial reel ON, Facebook ON
 *   ?state=snapchat-trial  IG + Snapchat, Advanced settings open, trial reel ON
 *   ?state=trial-ineligible IG Swello has not made trial-reel eligible: no toggle
 */
import { useSearchParams } from "next/navigation";
import { useState } from "react";

import { PlatformsStep } from "@/components/posts/composer/ComposerPlatformsStep";
import { previewsFacebookCrosspost } from "@/components/posts/composer/batch-post-settings";
import { PremiumPostCostNote } from "@/components/credits/ActionCostNote";
import { billableBoostedTargetCount } from "@/lib/swello/free-platforms";
import { installStubFetch } from "./BoostedSnapchatSurfaces";
import type { ComposerAccount } from "@/components/posts/composer/NewVideoComposer";
import { DEFAULT_YOUTUBE_SETTINGS, type YouTubeSettings } from "@/components/posts/YouTubePostSettings";
import type { TikTokSettings } from "@/components/posts/TikTokPostSettings";
import type { InstagramSettings } from "@/components/posts/InstagramPostSettings";

export function BoostedSnapchatTrialReel() {
  useState(() => { if (typeof window !== "undefined") installStubFetch(); return null; });
  const state = useSearchParams().get("state") ?? "snapchat";
  const ig: ComposerAccount = { id: "ig", platform: "INSTAGRAM", username: "kentinvests", tokenExpiresAt: null, provider: "PARTNER", swelloInstagramAvailable: true, swelloFacebookCrosspostAvailable: true, boostedFacebookCrosspost: state !== "snapchat-nofb", swelloTrialReelAvailable: state !== "trial-ineligible" };
  const snap: ComposerAccount = { id: "sc", platform: "SNAPCHAT", username: "kenthustles", tokenExpiresAt: null, provider: "PARTNER" };
  const accounts = state === "snapchat" || state === "snapchat-nofb" || state === "snapchat-trial" ? [ig, snap] : state === "snapchat-only" ? [snap] : [ig];
  const [ids, setIds] = useState<string[]>(accounts.map(a => a.id));
  const [facebook, setFacebook] = useState<Record<string, boolean | null>>({});
  const [trial, setTrial] = useState<Record<string, boolean>>(state === "trial-on" || state === "snapchat-trial" ? { ig: true } : {});
  const [tiktok, setTiktok] = useState<Record<string, TikTokSettings>>({});
  const [youtube, setYoutube] = useState<Record<string, YouTubeSettings>>({});
  const [instagram, setInstagram] = useState<Record<string, InstagramSettings>>({});
  // The composer's own count (NewVideoComposer billablePlatforms): every
  // target, Snapchat included, plus an Instagram Facebook cross-post once more.
  const billable = billableBoostedTargetCount(ids.map(id => accounts.find(a => a.id === id)?.platform ?? "")) + accounts.filter(a => ids.includes(a.id) && a.provider === "PARTNER" && a.platform === "INSTAGRAM" && previewsFacebookCrosspost(facebook[a.id], a)).length;
  return <div className="max-w-xl" data-testid="boosted-snapchat-trial-reel-harness">
    <PlatformsStep hasCampaigns accounts={accounts} accountIds={ids} onToggleAccount={id => setIds(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id])} onConnectAccounts={() => {}}
      advancedOpen={!state.startsWith("snapchat") || state === "snapchat-trial"} onToggleAdvanced={() => {}} boosted
      tiktokSelected={[]} youtubeSelected={[]} instagramSelected={accounts.filter(a => a.platform === "INSTAGRAM" && ids.includes(a.id))}
      tiktokByAccount={tiktok} setTiktokByAccount={setTiktok}
      resolveYouTube={id => youtube[id] ?? DEFAULT_YOUTUBE_SETTINGS} setYoutubeByAccount={setYoutube}
      instagramByAccount={instagram} setInstagramByAccount={setInstagram}
      costNote={<PremiumPostCostNote partnerRail boostLive platformCount={billable} selectedCount={ids.length} />}
      facebookByAccount={facebook} onFacebook={(id, value) => setFacebook(prev => ({ ...prev, [id]: value }))}
      trialReelByAccount={trial} onTrialReel={(id, value) => setTrial(prev => ({ ...prev, [id]: value }))} />
  </div>;
}
