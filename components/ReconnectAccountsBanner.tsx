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
 *   - Dismissal is component state only, so it reappears on reload. The
 *     accounts genuinely still need reconnecting, so the notice must not be
 *     permanently silenced while that is true.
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
 * `needsReauthAt` was stamped by an OBSERVED hard credential failure (the
 * Outstand `account.token_expired` webhook, or the publish path via
 * lib/posts/needs-reauth.ts); for a direct row it means a real token expiry.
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
import { PlugZap, X } from "lucide-react";
import { ACCOUNTS_SURFACE_PATH } from "@/lib/accounts-surface";

interface AccountSummary {
  id: string;
  platform: string;
  tokenExpired?: boolean;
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
  const [dismissed, setDismissed] = useState(false);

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
    <div
      role="status"
      aria-live="polite"
      data-testid="reconnect-accounts-banner"
      /* pr-16: GlobalNotificationBell is `fixed top-2.5 right-3 z-40`. This
         banner is the top one whenever posting is NOT paused, so it reserves
         the bell's width on its right edge exactly as PostingPausedBanner
         does. Keeping the reservation unconditional means the two banners can
         stack in either state without one of them sliding under the bell. If
         the bell's position changes, change this padding with it. */
      className="shrink-0 border-b border-sky-500/40 bg-sky-500/15 py-2.5 pl-4 pr-16 text-sky-900 dark:text-sky-100"
    >
      <div className="mx-auto flex max-w-[1600px] items-start gap-3">
        <PlugZap
          className="mt-0.5 h-4 w-4 shrink-0 text-sky-600 dark:text-sky-400"
          aria-hidden="true"
        />
        <p className="min-w-0 flex-1 text-sm leading-relaxed">
          <span className="font-semibold">
            {stale.length === 1
              ? `Reconnect your ${platformList} account.`
              : `Reconnect your ${stale.length} social accounts (${platformList}).`}
          </span>{" "}
          {stale.length === 1
            ? "We cannot publish to it until you connect it again."
            : "We cannot publish to them until you connect them again."}{" "}
          Your campaigns, drafts, scheduled posts, published videos and
          earnings are not affected.{" "}
          <Link
            href={ACCOUNTS_SURFACE_PATH}
            className="font-medium underline underline-offset-2 hover:text-sky-950 dark:hover:text-white"
          >
            Reconnect now
          </Link>
        </p>
        <button
          type="button"
          onClick={() => setDismissed(true)}
          aria-label="Dismiss reconnect notice"
          className="shrink-0 rounded-md p-1 text-sky-700 transition-colors hover:bg-sky-500/20 dark:text-sky-300"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
