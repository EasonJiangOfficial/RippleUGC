"use client";

/**
 * The site-wide "reconnect your TikTok" announcement.
 *
 * ⚠️ WHY THIS IS NOT `ReconnectAccountsBanner`. That banner has exactly ONE
 * meaning: the stored credential is DEAD (`tokenExpired`, driven by
 * lib/accounts/token-expired.ts). These accounts' credentials are perfectly
 * healthy — the shared TikTok app they publish through has hit its cap. Folding
 * this into that banner would either make its predicate lie or make its copy
 * ("we cannot publish to it until you connect it again") tell healthy accounts
 * they are broken, which is the one thing the copy rules forbid.
 *
 * It is also a SEPARATE dismissal (`tiktokBusinessBannerDismissed`) rather than
 * reusing `reconnectBannerDismissed`. Dismissal is permanent, so a creator who
 * had already dismissed the dead-credential notice would never see this
 * announcement at all — and this announcement is the entire point of the
 * migration.
 *
 * Everything else follows the house pattern (PlatformDegradedBanner,
 * PostingPausedBanner): the shared `BannerRow`, IN FLOW so it can never cover
 * the nav or the mobile menu button, mounted above TrialGate/ReconcileGate so a
 * lapsed-trial creator still sees it, and dismissal PERMANENT per user (owner
 * 2026-08-23: "if I exit from an announcment it should not come back").
 *
 * ⚠️ Shown ONLY to creators who actually have an affected account. The server
 * decides in app/api/accounts/route.ts; a creator with no TikTok, one on a
 * direct connection, or one already reconnected sees nothing.
 *
 * Tone `accent` on the `tint` plate matches PlatformDegradedBanner: this is an
 * announcement about our own plumbing, not a warning about the creator.
 */

import { PlugZap } from "lucide-react";
import { BannerRow } from "@/components/layout/BannerRow";
import { useBannerDismissal } from "@/lib/hooks/useBannerDismissal";
import {
  TIKTOK_BUSINESS_RECONNECT_CONSEQUENCE,
  TIKTOK_BUSINESS_RECONNECT_REASON,
  useTikTokBusinessReconnect,
} from "@/components/accounts/TikTokBusinessReconnectNotice";
import Link from "next/link";
import { ACCOUNTS_SURFACE_PATH } from "@/lib/accounts-surface";

export function TikTokBusinessReconnectBanner() {
  const affected = useTikTokBusinessReconnect();
  const { dismissed, dismiss } = useBannerDismissal(
    "ripple:bannerDismissed:tiktokBusiness",
    "tiktokBusinessBannerDismissed",
    affected.length > 0,
  );

  if (dismissed || affected.length === 0) return null;

  return (
    <BannerRow
      tone="accent"
      emphasis="tint"
      icon={PlugZap}
      testId="tiktok-business-reconnect-banner"
      collapsible
      onDismiss={dismiss}
      dismissLabel="Dismiss TikTok reconnect notice"
    >
      <span className="font-medium text-themed">
        {affected.length === 1
          ? "Reconnect your TikTok account."
          : `Reconnect your ${affected.length} TikTok accounts.`}
      </span>{" "}
      {TIKTOK_BUSINESS_RECONNECT_REASON} {TIKTOK_BUSINESS_RECONNECT_CONSEQUENCE}{" "}
      Your UGC deals, drafts, published videos and earnings are saved. Scheduled
      posts need a working connection to publish.{" "}
      <Link
        href={ACCOUNTS_SURFACE_PATH}
        className="rounded font-medium text-[var(--link)] underline underline-offset-2 transition-colors duration-state ease-state hover:text-[var(--color-primary-hover)]"
      >
        Reconnect now
      </Link>
    </BannerRow>
  );
}
