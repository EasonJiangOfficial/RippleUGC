"use client";

/**
 * "Reconnect your TikTok" — the inline notice, and the hook that decides who
 * sees one.
 *
 * WHY (production incident, 2026-09-01). TikTok publishing began failing with
 * `reached_active_user_cap`. The cap is on our publishing provider's shared
 * TikTok app, not on any creator's account, and it cannot be raised until it
 * is hit. The fix is Post for Me's TikTok Business connection, which is a
 * SEPARATE connection type — so every TikTok account connected the old way has
 * to be connected again. See lib/providers/pfm-tiktok-business.ts.
 *
 * ⚠️ SHOWN PER ACCOUNT, NEVER BLANKET. The server decides, once, in
 * app/api/accounts/route.ts (`needsTikTokBusinessReconnect`). A creator with no
 * TikTok account, a creator on a direct TikTok connection, and a creator who
 * has already reconnected all see nothing, on every surface.
 *
 * ⚠️ COPY RULES. It never says the account is restricted, limited, or that the
 * creator did anything wrong — because none of that is true, and telling a
 * creator their TikTok is in trouble when it is not is the worst outcome here.
 * It says what changed, why, and that posts keep failing until they reconnect.
 * "UGC deal", never "campaign". No em dashes.
 */

import { useEffect, useState } from "react";
import Link from "next/link";
import { PlugZap, X } from "lucide-react";
import { ACCOUNTS_SURFACE_PATH } from "@/lib/accounts-surface";
import { useBannerDismissal } from "@/lib/hooks/useBannerDismissal";

/** The one sentence explaining the change. Shared by the banner and the
 * inline notice so the two can never drift into telling different stories. */
export const TIKTOK_BUSINESS_RECONNECT_REASON =
  "We moved TikTok posting to a better connection with higher limits. Your TikTok account was connected the old way, so it needs connecting again.";

/**
 * The consequence, and the calm half of it.
 *
 * The consequence is stated plainly because without it a creator reads the
 * notice as optional housekeeping and their posts keep failing silently. But
 * it is paired with what is NOT at risk, which is most of what they would
 * worry about: the account stays connected, and the reconnect itself is short.
 *
 * ⚠️ It does NOT say "posts keep working on the old connection until you get
 * round to it", because that is not true. The old connection is precisely the
 * one hitting the shared limit, which is what started this. Saying otherwise
 * would be the comfortable lie that leaves a creator's posts failing while
 * they ignore the notice.
 */
export const TIKTOK_BUSINESS_RECONNECT_CONSEQUENCE =
  "Your account stays connected in the meantime, but TikTok posts will keep hitting that limit until you reconnect. It only takes a minute.";

/** The account shape both surfaces already hold. */
export interface TikTokBusinessAccount {
  id: string;
  platform: string;
  username: string;
  needsTikTokBusinessReconnect?: boolean;
}

/**
 * The creator's own accounts that still need moving onto the TikTok Business
 * connection. Empty for everybody else, including while the request is in
 * flight and on any failure: a notice we cannot justify is worse than none.
 */
export function useTikTokBusinessReconnect(): TikTokBusinessAccount[] {
  const [accounts, setAccounts] = useState<TikTokBusinessAccount[]>([]);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/accounts")
      .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
      .then((data: TikTokBusinessAccount[]) => {
        if (cancelled) return;
        setAccounts(
          (Array.isArray(data) ? data : []).filter(
            (a) => a.needsTikTokBusinessReconnect === true,
          ),
        );
      })
      .catch(() => {
        // Signed out, offline, or a server error — fail quiet.
        if (!cancelled) setAccounts([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return accounts;
}

/**
 * The inline notice, rendered next to (or in place of) the accounts it is
 * about. Used on the dashboard and on a UGC Deal page.
 *
 * `onReconnect` lets a host that already owns a connect flow (the deal page)
 * open it in place. Without one the notice links to the accounts surface,
 * which is where a creator reconnects from anywhere else.
 */
export function TikTokBusinessReconnectNotice({
  handles = [],
  onReconnect,
  hideAction = false,
  className = "",
}: {
  /** Handles of the affected accounts, for a notice that names them. */
  handles?: readonly string[];
  onReconnect?: () => void;
  /**
   * Render the explanation with NO action of its own.
   *
   * For a host that already shows a Reconnect control for the same account —
   * the accounts card, where the card's own button is the one that carries the
   * account's UGC deal. Two reconnect controls on one card drift apart, and
   * the one that drifted here launched OAuth with no deal attached.
   */
  hideAction?: boolean;
  className?: string;
}) {
  const { dismissed, dismiss } = useBannerDismissal(
    null,
    "tiktokBusinessBannerDismissed",
    true,
  );
  if (dismissed) return null;
  const named =
    handles.length === 1
      ? ` for @${handles[0]!.replace(/^@+/, "")}`
      : handles.length > 1
        ? ` for ${handles.length} accounts`
        : "";

  return (
    <div
      data-testid="tiktok-business-reconnect-notice"
      className={`flex items-start gap-2.5 rounded-xl border border-[color-mix(in_srgb,var(--color-primary)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-primary)_8%,transparent)] p-3 ${className}`}
    >
      <PlugZap
        className="mt-0.5 h-4 w-4 shrink-0 text-[var(--color-primary)]"
        aria-hidden="true"
      />
      <p className="text-caption leading-relaxed text-themed-muted">
        <span className="font-medium text-themed">
          Reconnect your TikTok{named}.
        </span>{" "}
        {TIKTOK_BUSINESS_RECONNECT_REASON}{" "}
        {TIKTOK_BUSINESS_RECONNECT_CONSEQUENCE}
        {hideAction ? "" : " "}
        {hideAction ? null : onReconnect ? (
          <button
            type="button"
            onClick={onReconnect}
            className="rounded font-medium text-[var(--link)] underline underline-offset-2 transition-colors duration-state ease-state hover:text-[var(--color-primary-hover)]"
          >
            Reconnect TikTok
          </button>
        ) : (
          <Link
            href={ACCOUNTS_SURFACE_PATH}
            className="rounded font-medium text-[var(--link)] underline underline-offset-2 transition-colors duration-state ease-state hover:text-[var(--color-primary-hover)]"
          >
            Reconnect TikTok
          </Link>
        )}
      </p>
      <button
        type="button"
        onClick={dismiss}
        aria-label="Dismiss TikTok reconnect notice"
        className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-themed-dim transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] hover:text-themed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)] sm:h-6 sm:w-6"
      >
        <X className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
    </div>
  );
}

/**
 * Dashboard wrapper: fetches on its own and renders nothing at all unless the
 * signed-in creator actually has an affected TikTok account.
 */
export function DashboardTikTokBusinessNotice() {
  const affected = useTikTokBusinessReconnect();
  if (affected.length === 0) return null;
  return (
    <TikTokBusinessReconnectNotice handles={affected.map((a) => a.username)} />
  );
}
