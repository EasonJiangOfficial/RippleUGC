"use client";

/**
 * The "reconnect YouTube onto Ripple's own daily limit" prompt.
 *
 * WHY. YouTube uploads through Post for Me count against ONE Google project
 * that every Post for Me customer shares (100 uploads/day for all of them), and
 * it runs out most afternoons Pacific. A channel reconnected through Ripple's
 * own Google app uploads on Ripple's own 100/day instead
 * (lib/providers/youtube-rollout.ts). The reconnect converts the SAME account
 * in place, so nothing the creator has scheduled or earned moves.
 *
 * ⚠️ WHY THIS IS NOT `ReconnectAccountsBanner`. That one means "this credential
 * is DEAD". These accounts are healthy and publishing; the copy must not say
 * otherwise. Same reason TikTokBusinessReconnectBanner is separate.
 *
 * WHO SEES IT. The server decides per account (`needsYouTubeDirectReconnect`
 * from app/api/accounts/route.ts), and only while YOUTUBE_DIRECT_ROLLOUT is on:
 * `enabled` is that switch, read on the server in app/layout.tsx, so with the
 * rollout off this renders nothing and fetches nothing. It disappears once the
 * account is YOUTUBE_DIRECT, because the server stops flagging it.
 *
 * DISMISSAL is the house rule (lib/hooks/useBannerDismissal.ts): PERMANENT and
 * PER USER, no TTL, no return condition. Owner, 2026-08-23: "even the
 * reconnect banner if I hit x it shouldnt show up for me again". Its own column,
 * `User.youtubeDirectBannerDismissed`, so dismissing another banner never hides
 * this one, plus the same-device localStorage echo.
 *
 * COPY: plain, never names a vendor or a "Google project".
 */

import { useEffect, useState } from "react";
import { PlugZap } from "lucide-react";
import { BannerRow } from "@/components/layout/BannerRow";
import { InlineReconnectButton } from "@/components/accounts/InlineReconnectButton";
import { useBannerDismissal } from "@/lib/hooks/useBannerDismissal";

export const YOUTUBE_DIRECT_PROMPT_REASON =
  "YouTube posts were delayed by a shared daily limit.";
export const YOUTUBE_DIRECT_PROMPT_ACTION =
  "Reconnect YouTube once to post on Ripple's own limit.";

interface PromptAccount {
  id: string;
  platform: string;
  needsYouTubeDirectReconnect?: boolean;
}

export function YouTubeDirectReconnectBanner({ enabled }: { enabled: boolean }) {
  const [accounts, setAccounts] = useState<PromptAccount[]>([]);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    const load = () => {
      fetch("/api/accounts")
        .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
        .then((data: PromptAccount[]) => {
          if (!cancelled) setAccounts(Array.isArray(data) ? data : []);
        })
        .catch(() => {
          // Signed out, offline, or a server error: fail quiet.
          if (!cancelled) setAccounts([]);
        });
    };
    load();
    // A popup reconnect lands back here without a reload. Re-ask the server so
    // the prompt goes away the moment the account is converted.
    const onMessage = (e: MessageEvent) => {
      if (e.origin === window.location.origin && e.data?.type === "oauth_complete") {
        load();
      }
    };
    window.addEventListener("message", onMessage);
    window.addEventListener("focus", load);
    return () => {
      cancelled = true;
      window.removeEventListener("message", onMessage);
      window.removeEventListener("focus", load);
    };
  }, [enabled]);

  const flagged =
    enabled && accounts.some((a) => a.needsYouTubeDirectReconnect === true);
  const { dismissed, dismiss } = useBannerDismissal(
    "ripple:bannerDismissed:youtubeDirect",
    "youtubeDirectBannerDismissed",
    flagged,
  );

  if (!flagged || dismissed) return null;

  return (
    <BannerRow
      tone="accent"
      emphasis="tint"
      icon={PlugZap}
      testId="youtube-direct-reconnect-banner"
      onDismiss={dismiss}
      dismissLabel="Dismiss YouTube reconnect notice"
      /* sm+: the button rides the action slot, beside the X. Below sm the row
         does not wrap, so a button there would starve the message (see
         ReconnectAccountsBanner); the same control sits under the text instead.
         Account-level connect, no campaign: the converted row keeps its own
         UGC deal, and a different channel picked in Google's chooser must not
         land on that deal beside it. */
      action={
        <InlineReconnectButton
          platform="YOUTUBE"
          variant="secondary"
          /* h-6, the X's own height, so the two controls share a centre line
             and the row stays one text line tall on desktop. */
          className="hidden h-6 shrink-0 px-2.5 sm:inline-flex"
        />
      }
    >
      <span className="font-medium text-themed">{YOUTUBE_DIRECT_PROMPT_REASON}</span>{" "}
      {YOUTUBE_DIRECT_PROMPT_ACTION}
      <span className="mt-2 flex sm:hidden">
        <InlineReconnectButton
          platform="YOUTUBE"
          variant="secondary"
          className="min-h-11 shrink-0 px-3"
        />
      </span>
    </BannerRow>
  );
}
