/**
 * Query + grouping logic for the worker's daily "token-expiry-alerts" cron
 * (worker/index.ts, "0 9 * * *"). Extracted so it's unit-testable —
 * worker/index.ts has top-level side effects (cron.schedule registration at
 * import time) and can't be imported under vitest.
 *
 * Health-sweep #40: this cron used to blanket-exclude every POST_FOR_ME
 * account (`provider: { not: "POST_FOR_ME" }`) on the assumption that PFM's
 * transparent refresh means there's never a PFM reconnect action for a user
 * to take. True for routine refresh, false for a dead refresh token /
 * revoked permission / invalidated session — those now stamp
 * ConnectedAccount.needsReauthAt (lib/posts/needs-reauth.ts), and THIS cron
 * should nudge the user to reconnect exactly like it always has for direct
 * providers.
 */
import type { Prisma } from "@prisma/client";

/**
 * The `where` clause for the cron's `connectedAccount.findMany`.
 *
 * Non-PFM (direct) accounts: UNCHANGED — tokenExpiresAt within the 7-day
 * window, not soft-disconnected.
 *
 * PFM accounts: included ONLY when needsReauthAt is set (a hard
 * provider-credential failure was detected) — tokenExpiresAt is always null
 * for PFM rows and would never match the direct branch's `lte` filter
 * anyway, so this is the OR arm that replaces the old blanket exclusion.
 */
export function buildTokenExpiryWhereClause(
  sevenDaysFromNow: Date,
): Prisma.ConnectedAccountWhereInput {
  return {
    disconnectedAt: null,
    OR: [
      {
        provider: { not: "POST_FOR_ME" },
        tokenExpiresAt: { lte: sevenDaysFromNow },
      },
      {
        provider: "POST_FOR_ME",
        needsReauthAt: { not: null },
      },
    ],
  };
}

export interface ExpiringAccountRow {
  platform: string;
  username: string;
  tokenExpiresAt: Date | null;
  user: { email: string | null };
}

export interface ExpiringAccountEmailItem {
  platform: string;
  username: string;
  daysUntilExpiry: number;
}

/**
 * Group matched rows by user email, computing `daysUntilExpiry` for the
 * email template.
 *
 * Non-PFM rows: UNCHANGED math — tokenExpiresAt is always present for a row
 * that matched the direct branch's `lte` filter above.
 *
 * PFM rows (tokenExpiresAt null, matched via needsReauthAt): the credential
 * is already dead, not "expiring soon" — reported as 0 days ("Expired" in
 * the existing template, whose `daysUntilExpiry <= 0` branch already reads
 * that way) rather than inventing a fake expiry countdown.
 */
export function groupExpiringAccountsByEmail(
  accounts: readonly ExpiringAccountRow[],
  now: Date,
): Map<string, ExpiringAccountEmailItem[]> {
  const byUser = new Map<string, ExpiringAccountEmailItem[]>();
  for (const account of accounts) {
    if (!account.user.email) continue;
    const daysLeft = account.tokenExpiresAt
      ? Math.max(
          0,
          Math.ceil(
            (account.tokenExpiresAt.getTime() - now.getTime()) /
              (1000 * 60 * 60 * 24),
          ),
        )
      : 0;
    const list = byUser.get(account.user.email) ?? [];
    list.push({
      platform: account.platform,
      username: account.username,
      daysUntilExpiry: daysLeft,
    });
    byUser.set(account.user.email, list);
  }
  return byUser;
}
