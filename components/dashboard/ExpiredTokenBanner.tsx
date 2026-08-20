"use client";

/**
 * Persistent dismissible banner shown on the dashboard when one or more
 * connected social accounts have expired tokens. Stays visible until the
 * user clicks × — dismissal is keyed by the set of expired account IDs,
 * so newly-expired accounts re-trigger the banner even if a previous set
 * was dismissed.
 *
 * Uses /api/accounts (already public to the signed-in user) and reads its
 * `tokenExpired` field, which is computed server-side with a 24h grace
 * window for TikTok (one refresh cycle past expiry) and immediate-on-expiry
 * for Instagram / other long-lived tokens.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ShieldAlert, X } from "lucide-react";
import { ACCOUNTS_SURFACE_PATH } from "@/lib/accounts-surface";
import { InlineReconnectButton } from "@/components/accounts/InlineReconnectButton";

interface AccountSummary {
  id: string;
  platform: string;
  username: string;
  tokenExpired?: boolean;
  campaignId?: string | null;
}

const STORAGE_KEY = "dashboard.expiredTokens.dismissedKey";

function buildDismissKey(expiredIds: readonly string[]): string {
  return [...expiredIds].sort().join("|");
}

export function ExpiredTokenBanner() {
  const [accounts, setAccounts] = useState<AccountSummary[] | null>(null);
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);

  // Hydrate the dismissed-key from localStorage once on mount.
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      setDismissedKey(raw);
    } catch {
      // Private mode / quota — fall through and just don't persist.
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/accounts")
      .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
      .then((data: AccountSummary[]) => {
        if (!cancelled) setAccounts(data);
      })
      .catch(() => {
        if (!cancelled) setAccounts([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const expired = useMemo(
    () => (accounts ?? []).filter((a) => a.tokenExpired === true),
    [accounts],
  );

  const currentKey = useMemo(
    () => buildDismissKey(expired.map((a) => a.id)),
    [expired],
  );

  const handleDismiss = useCallback(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, currentKey);
    } catch {
      // ignore — non-persisting dismissal is acceptable
    }
    setDismissedKey(currentKey);
  }, [currentKey]);

  if (expired.length === 0) return null;
  if (currentKey && currentKey === dismissedKey) return null;

  // Group by platform for the message
  const platforms = Array.from(
    new Set(expired.map((a) => a.platform.toUpperCase())),
  );
  const platformList =
    platforms.length === 1
      ? platforms[0]
      : platforms.length === 2
        ? `${platforms[0]} and ${platforms[1]}`
        : `${platforms.slice(0, -1).join(", ")}, and ${platforms[platforms.length - 1]}`;

  return (
    <div
      role="alert"
      className="flex items-start gap-3 rounded-2xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm"
    >
      <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
      <div className="flex-1">
        <p className="font-medium text-themed">
          {expired.length === 1
            ? `1 connected account has an expired token (${platformList}).`
            : `${expired.length} connected accounts have expired tokens (${platformList}).`}
        </p>
        <p className="mt-0.5 text-themed-muted">
          Posting will fail until you reconnect.{" "}
          <Link
            href={ACCOUNTS_SURFACE_PATH}
            className="underline underline-offset-2 hover:text-themed"
          >
            Reconnect now →
          </Link>
        </p>
        {/* Exactly one expired account → also do it right here, carrying its
            campaign. With several there is no single target, so only the link
            above, which lands where each row has its own button. */}
        {expired.length === 1 && (
          <div className="mt-2">
            <InlineReconnectButton
              platform={expired[0].platform}
              campaignId={expired[0].campaignId}
            />
          </div>
        )}
      </div>
      <button
        onClick={handleDismiss}
        aria-label="Dismiss"
        className="-mr-1 -mt-1 rounded-md p-1 text-themed-muted hover:bg-white/5 hover:text-themed"
      >
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}
