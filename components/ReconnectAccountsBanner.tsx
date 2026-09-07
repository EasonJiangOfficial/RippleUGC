"use client";

/**
 * Site-wide "reconnect your accounts" notice for connections that are
 * genuinely DEAD.
 *
 * Mounted once in the authenticated app shell (components/layout/AppLayout.tsx)
 * directly beneath PostingPausedBanner, and deliberately modelled on it rather
 * than being a second banner system:
 *
 *   - IN FLOW, not `fixed`, so it can never cover the nav or the mobile menu
 *     button, and so it stacks predictably under the maintenance notice.
 *   - Rendered ABOVE `TrialGate` / `ReconcileGate`, so a creator whose trial
 *     has lapsed still learns their connections need redoing.
 *   - Dismissal is PERMANENT — see "DISMISSING IT IS FINAL" below.
 *
 * TWO DIFFERENT STATES, TWO DIFFERENT NOTICES
 * ───────────────────────────────────────────
 * PostingPausedBanner says publishing is switched OFF. This one says a
 * connection needs redoing. Both can be true at once and they stack; neither
 * claims the other's state, and this one never says posting is "down".
 *
 * HOW IT DECIDES WHO SEES IT
 * ──────────────────────────
 * It reads the creator's OWN accounts from `/api/accounts` and counts the rows
 * the server marked `tokenExpired` — the ONE credential-health predicate
 * (lib/accounts/token-expired.ts). For an aggregator row that means
 * `needsReauthAt` was stamped by an OBSERVED hard credential failure — today
 * that is the publish path via lib/posts/needs-reauth.ts (the Outstand
 * `account.token_expired` webhook also stamped it until PR #1509 deleted that
 * provider). For a direct row it means a real token expiry.
 *
 * ⚠️ IT USED TO FIRE ON PROVIDER MISMATCH, WHICH WAS WRONG (2026-08-20)
 * ────────────────────────────────────────────────────────────────────
 * The previous version fired for any account stored against an aggregator
 * other than the one `NON_ADMIN_PROVIDER` currently names, and told those
 * creators their connections "cannot post any more". Publishing routes
 * per-row on `ConnectedAccount.provider`, never on that env var, so those
 * accounts publish perfectly well — the notice was about to call ten working
 * Outstand connections broken. Being on a non-default provider is invisible
 * to the creator and must stay that way. Only observed breakage shows a
 * banner.
 *
 * A creator who has reconnected, or who has no connected accounts at all,
 * sees nothing. It is never shown unconditionally.
 *
 * DISMISSING IT IS FINAL (owner ruling, 2026-08-23)
 * ────────────────────────────────────────────────
 * Owner: "even the reconnect banner if I hit x it shouldnt show up for me
 * again". So the X hides it for good: no return when a different account
 * breaks, no timed re-appearance. The counter-argument — this notice, unlike
 * the maintenance one, describes a condition that is STILL TRUE after it is
 * dismissed, so silencing it can mean a creator never reconnects and their
 * posts quietly stop — was put to the owner and overruled. After this, the
 * accounts surface is the remaining place that reports a dead connection.
 *
 * ⚠️ Presentation only. Nothing here changes account health, the publish
 * gate, or the provider routing the composer uses to pick accounts.
 *
 * COPY IS PROVIDER-NEUTRAL ON PURPOSE (2026-08-20)
 * ───────────────────────────────────────────────
 * Two different rows reach this banner: a retired-provider row (OUTSTAND,
 * dead because we stopped publishing through it) and a live-aggregator or
 * direct row (dead because a credential actually broke). One sentence has to
 * be true of both, so it names the CONSEQUENCE ("we cannot publish until you
 * reconnect") rather than a cause that would be false for half the rows.
 * Naming the aggregator would also mean naming an internal vendor the creator
 * never chose.
 *
 * The reassurance sentence is a verified claim, not a soothing one: the
 * publish path gates on `disconnectedAt` / `tokenExpiresAt` / the
 * `needsReauthAt` column and never on this predicate, so nothing already
 * scheduled, published or earned changes when a row starts reporting stale.
 */

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { PlugZap } from "lucide-react";
import { ACCOUNTS_SURFACE_PATH } from "@/lib/accounts-surface";
import { BannerRow } from "@/components/layout/BannerRow";
import { useBannerDismissal } from "@/lib/hooks/useBannerDismissal";
import { InlineReconnectButton } from "@/components/accounts/InlineReconnectButton";

interface AccountSummary {
  id: string;
  platform: string;
  tokenExpired?: boolean;
  /** Campaign the account is bound to, so a reconnect lands back on it. */
  campaignId?: string | null;
}

/**
 * Display casing for a `Platform` enum value. The app spells these "TikTok"
 * and "YouTube", which a plain capitalise() gets wrong ("Tiktok"). Unknown
 * values fall back to title case rather than shouting the raw enum.
 */
const PLATFORM_LABELS: Record<string, string> = {
  INSTAGRAM: "Instagram",
  TIKTOK: "TikTok",
  YOUTUBE: "YouTube",
  FACEBOOK: "Facebook",
};

function platformLabel(platform: string): string {
  const key = platform.toUpperCase();
  return (
    PLATFORM_LABELS[key] ??
    key.charAt(0) + key.slice(1).toLowerCase()
  );
}

export function ReconnectAccountsBanner() {
  const [accounts, setAccounts] = useState<AccountSummary[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/accounts")
      .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
      .then((data: AccountSummary[]) => {
        if (!cancelled) setAccounts(Array.isArray(data) ? data : []);
      })
      .catch(() => {
        // Signed out, offline, or a server error — fail quiet. A banner we
        // cannot justify is worse than no banner.
        if (!cancelled) setAccounts([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const stale = useMemo(
    () => (accounts ?? []).filter((a) => a.tokenExpired === true),
    [accounts],
  );

  const { dismissed, dismiss } = useBannerDismissal(
    "ripple:bannerDismissed:reconnectAccounts",
    "reconnectBannerDismissed",
    stale.length > 0,
  );

  if (dismissed || stale.length === 0) return null;

  const platforms = Array.from(
    new Set(stale.map((a) => platformLabel(a.platform))),
  );
  const platformList =
    platforms.length === 1
      ? platforms[0]
      : platforms.length === 2
        ? `${platforms[0]} and ${platforms[1]}`
        : `${platforms.slice(0, -1).join(", ")}, and ${platforms[platforms.length - 1]}`;

  return (
    <BannerRow
      tone="accent"
      icon={PlugZap}
      testId="reconnect-accounts-banner"
      collapsible
      onDismiss={dismiss}
      dismissLabel="Dismiss reconnect notice"
      /* One stale account -> reconnect from the banner itself, carrying its
         campaign, so the creator never leaves the page they are on. Several ->
         only the "Reconnect now" link, which lands on the accounts surface
         where each row has its own button.

         It rides the `action` slot, NOT the message: `collapsible` clamps the
         message to two lines below `sm`, which would clip the button out of
         reach.

         `hidden sm:flex` because BannerRow's row does NOT wrap: at 390px the
         button (166px) plus the More toggle plus the dismiss X starved the
         message down to "Rec y...". Below `sm` the "Reconnect now" link in the
         message is the affordance, which is what shipped before this and reads
         fine. The two surfaces where a creator would LOSE work by navigating
         away — the composer panel and the post-detail notice — keep their
         button at every width, because both sit in normal block flow. */
      action={
        stale.length === 1 ? (
          <InlineReconnectButton
            platform={stale[0].platform}
            campaignId={stale[0].campaignId}
            className="hidden min-h-11 shrink-0 px-3 sm:inline-flex sm:min-h-8"
          />
        ) : undefined
      }
    >
      <span className="font-medium text-themed">
        {stale.length === 1
          ? `Reconnect your ${platformList} account.`
          : `Reconnect your ${stale.length} social accounts (${platformList}).`}
      </span>{" "}
      {stale.length === 1
        ? "We cannot publish to it until you connect it again."
        : "We cannot publish to them until you connect them again."}{" "}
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
