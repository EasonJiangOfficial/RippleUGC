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

interface AccountSummary {
  id: string;
  platform: string;
  username: string;
  tokenExpired?: boolean;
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
    // Depth is structural: a hairline frame with a load-bearing danger edge on
    // the leading side, over an 8% tint. Body copy stays `text-themed`
    // (13.04:1 on the ground) rather than tinting red — the spec puts the
    // status in the mark and the edge, never in the paragraph.
    <div
      role="alert"
      className="flex items-start gap-3 border border-[var(--hairline)] border-l-2 border-l-[var(--color-danger)] bg-[color-mix(in_srgb,var(--color-danger)_8%,transparent)] px-4 py-3 text-body-sm"
    >
      <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-[var(--color-danger)]" />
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
            className="text-[var(--color-primary)] underline underline-offset-2 hover:text-[var(--color-primary-hover)]"
          >
            Reconnect now →
          </Link>
        </p>
      </div>
      <button
        onClick={handleDismiss}
        aria-label="Dismiss"
        className="-mr-1 -mt-1 p-1 text-themed-muted transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] hover:text-themed"
      >
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}
