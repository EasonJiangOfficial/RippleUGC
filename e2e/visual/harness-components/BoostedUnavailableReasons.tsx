"use client";
/**
 * Boosted accounts that cannot post, with the reason named (2026-10-03: a
 * creator saw only "Boosted posting is unavailable for this account." on
 * three admin-set handles that were never linked to the posting partner).
 *   ?state=not_linked | not_ready | unknown
 * Real PlatformsStep, fixture accounts, no network.
 */
import { useSearchParams } from "next/navigation";
import { useState } from "react";

import { PlatformsStep } from "@/components/posts/composer/ComposerPlatformsStep";
import type { ComposerAccount } from "@/components/posts/composer/NewVideoComposer";
import { DEFAULT_YOUTUBE_SETTINGS, type YouTubeSettings } from "@/components/posts/YouTubePostSettings";
import type { TikTokSettings } from "@/components/posts/TikTokPostSettings";
import type { InstagramSettings } from "@/components/posts/InstagramPostSettings";
import type { SwelloLinkState } from "@/lib/swello/unavailable-copy";

export function BoostedUnavailableReasons() {
  const raw = useSearchParams().get("state");
  const linkState: SwelloLinkState | null = raw === "not_ready" ? "not_ready" : raw === "unknown" ? null : "not_linked";
  const accounts: ComposerAccount[] = [
    { id: "tt", platform: "TIKTOK", username: "lockedinwithragz", tokenExpiresAt: null, provider: "PARTNER", swelloLinkState: linkState },
    { id: "yt", platform: "YOUTUBE", username: "lockedinwithragz", tokenExpiresAt: null, provider: "PARTNER", swelloLinkState: linkState },
    { id: "ig", platform: "INSTAGRAM", username: "lockinwithragz", tokenExpiresAt: null, provider: "PARTNER", swelloLinkState: linkState },
  ];
  const [tiktok, setTiktok] = useState<Record<string, TikTokSettings>>({});
  const [youtube, setYoutube] = useState<Record<string, YouTubeSettings>>({});
  const [instagram, setInstagram] = useState<Record<string, InstagramSettings>>({});
  return <div className="max-w-xl">
    <PlatformsStep hasCampaigns accounts={accounts} accountIds={accounts.map(a => a.id)} onToggleAccount={() => {}} onConnectAccounts={() => {}}
      advancedOpen onToggleAdvanced={() => {}} boosted
      tiktokSelected={accounts.filter(a => a.platform === "TIKTOK")} youtubeSelected={accounts.filter(a => a.platform === "YOUTUBE")} instagramSelected={accounts.filter(a => a.platform === "INSTAGRAM")}
      tiktokByAccount={tiktok} setTiktokByAccount={setTiktok} resolveYouTube={id => youtube[id] ?? DEFAULT_YOUTUBE_SETTINGS} setYoutubeByAccount={setYoutube}
      instagramByAccount={instagram} setInstagramByAccount={setInstagram} />
  </div>;
}
