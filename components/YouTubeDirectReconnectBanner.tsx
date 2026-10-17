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
 * DISMISSAL is per account, for {@link YOUTUBE_DIRECT_PROMPT_SNOOZE_MS} (7 days),
 * on this device. Deliberately NOT `useBannerDismissal`: that hook is permanent
 * per user by owner ruling (2026-08-23), and this prompt was specified as a
 * per-account snooze. Nothing here touches that hook or its other banners.
 *
 * COPY: plain, never names a vendor or a "Google project".
 */

import { useEffect, useState } from "react";
import { PlugZap } from "lucide-react";
import { BannerRow } from "@/components/layout/BannerRow";
import { InlineReconnectButton } from "@/components/accounts/InlineReconnectButton";

export const YOUTUBE_DIRECT_PROMPT_REASON =
  "YouTube posts were delayed by a shared daily limit.";
export const YOUTUBE_DIRECT_PROMPT_ACTION =
  "Reconnect YouTube once to post on Ripple's own limit.";

export const YOUTUBE_DIRECT_PROMPT_SNOOZE_MS = 7 * 24 * 60 * 60 * 1000;

const snoozeKey = (accountId: string) =>
  `ripple:youtubeDirectPromptSnoozed:${accountId}`;

interface PromptAccount {
  id: string;
  platform: string;
  needsYouTubeDirectReconnect?: boolean;
}

/** True while this account's prompt is snoozed on this device. */
export function isYouTubeDirectPromptSnoozed(
  accountId: string,
  now: number = Date.now(),
): boolean {
  try {
    const at = Number(window.localStorage.getItem(snoozeKey(accountId)));
    return Number.isFinite(at) && at > 0 && now - at < YOUTUBE_DIRECT_PROMPT_SNOOZE_MS;
  } catch {
    return false;
  }
}

function snooze(accountIds: readonly string[], now: number = Date.now()): void {
  try {
    for (const id of accountIds) {
      window.localStorage.setItem(snoozeKey(id), String(now));
    }
  } catch {
    // Private mode / quota: the X still hides it for this page view.
  }
}

export function YouTubeDirectReconnectBanner({ enabled }: { enabled: boolean }) {
  const [accounts, setAccounts] = useState<PromptAccount[]>([]);
  // Bumped by a dismissal so the render below re-reads the snoozes.
  const [, setSnoozedAt] = useState(0);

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

  if (!enabled) return null;
  const shown = accounts.filter(
    (a) => a.needsYouTubeDirectReconnect === true && !isYouTubeDirectPromptSnoozed(a.id),
  );
  if (shown.length === 0) return null;

  const dismiss = () => {
    const now = Date.now();
    snooze(shown.map((a) => a.id), now);
    setSnoozedAt(now);
  };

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
