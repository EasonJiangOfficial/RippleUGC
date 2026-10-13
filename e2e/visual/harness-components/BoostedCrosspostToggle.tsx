"use client";
/**
 * The composer's boosted Instagram card, with the Facebook cross-post switch
 * following the UGC deal, and the boosted YouTube card whose title follows the
 * caption (owner, 2026-10-12).
 *   ?state=on        deal ON, Page linked, no choice of its own  -> switch ON
 *   ?state=off       deal ON, this post turned it OFF            -> switch OFF
 *   ?state=deal-off  deal OFF, no choice of its own              -> switch OFF
 *   ?state=youtube   a caption, an untouched title               -> title is the caption
 * Real PlatformsStep, fixture accounts, no network.
 */
import { useSearchParams } from "next/navigation";
import { useState } from "react";

import { PlatformsStep } from "@/components/posts/composer/ComposerPlatformsStep";
import type { ComposerAccount } from "@/components/posts/composer/NewVideoComposer";
import { DEFAULT_YOUTUBE_SETTINGS, type YouTubeSettings } from "@/components/posts/YouTubePostSettings";
import type { TikTokSettings } from "@/components/posts/TikTokPostSettings";
import type { InstagramSettings } from "@/components/posts/InstagramPostSettings";
import { resolveYouTubeTitle } from "@/lib/planner/youtube-title";

const CAPTION = "My real morning routine in under a minute #grwm";

export function BoostedCrosspostToggle() {
  const state = useSearchParams().get("state") ?? "on";
  const deal = state !== "deal-off";
  const accounts: ComposerAccount[] = [
    { id: "ig", platform: "INSTAGRAM", username: "phrasly", tokenExpiresAt: null, provider: "PARTNER", swelloInstagramAvailable: true, swelloFacebookCrosspostAvailable: true, boostedFacebookCrosspost: deal },
    { id: "yt", platform: "YOUTUBE", username: "phrasly", tokenExpiresAt: null, provider: "PARTNER", swelloYouTubeDefaultsAvailable: true },
  ];
  const [facebook, setFacebook] = useState<Record<string, boolean | null>>(state === "off" ? { ig: false } : {});
  const [tiktok, setTiktok] = useState<Record<string, TikTokSettings>>({});
  const [youtube, setYoutube] = useState<Record<string, YouTubeSettings>>({});
  const [instagram, setInstagram] = useState<Record<string, InstagramSettings>>({});
  const [consent, setConsent] = useState<Record<string, boolean>>({ yt: true });
  const shown = state === "youtube" ? accounts.filter(a => a.platform === "YOUTUBE") : accounts.filter(a => a.platform === "INSTAGRAM");
  return <div className="max-w-xl" data-testid="boosted-crosspost-toggle-harness">
    <PlatformsStep hasCampaigns accounts={shown} accountIds={shown.map(a => a.id)} onToggleAccount={() => {}} onConnectAccounts={() => {}}
      advancedOpen onToggleAdvanced={() => {}} boosted
      tiktokSelected={[]} youtubeSelected={shown.filter(a => a.platform === "YOUTUBE")} instagramSelected={shown.filter(a => a.platform === "INSTAGRAM")}
      tiktokByAccount={tiktok} setTiktokByAccount={setTiktok}
      resolveYouTube={id => youtube[id] ?? { ...DEFAULT_YOUTUBE_SETTINGS, title: resolveYouTubeTitle({ caption: CAPTION }) }} setYoutubeByAccount={setYoutube}
      instagramByAccount={instagram} setInstagramByAccount={setInstagram}
      swelloDefaultsByAccount={consent} onSwelloConsent={(id, checked) => setConsent(prev => ({ ...prev, [id]: checked }))}
      facebookByAccount={facebook} onFacebook={(id, value) => setFacebook(prev => ({ ...prev, [id]: value }))} />
    <p className="mt-3 text-caption text-themed-dim" data-testid="stored-choice">stored choice: {JSON.stringify(facebook.ig ?? null)}</p>
  </div>;
}
