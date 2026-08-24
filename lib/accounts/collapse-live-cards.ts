/**
 * Collapse live ConnectedAccount rows that are the SAME social account
 * (same owner, platform, normalized handle) down to one card.
 *
 * Display-only surfaces can keep the first handle they see. Cards cannot:
 * the composer and campaign-slot UI select against the surviving row, so
 * dropping the working credential hides the account. Prefer the row
 * `isAccountTokenExpired` would call live; when both are dead, prefer the
 * non-retired provider so a reconnectable aggregator is not hidden behind
 * a retired one.
 */
import { isAccountTokenExpired } from "@/lib/accounts/token-expired";
import { isRetiredProvider } from "@/lib/providers/types";

export type LiveAccountCard = {
  id: string;
  platform: string;
  username: string | null;
  provider: string;
  tokenExpiresAt: Date | null;
  needsReauthAt: Date | null;
  userId?: string;
};

/** Trim, strip leading @, lowercase — same identity retire-superseded uses. */
function cardHandle(username: string | null | undefined): string {
  return (username ?? "").trim().replace(/^@+/, "").toLowerCase();
}

function groupKey(row: LiveAccountCard): string {
  const handle = cardHandle(row.username);
  // Nameless rows are not the same account; never fold them together.
  if (!handle) return `__id:${row.id}`;
  return `${row.userId ?? ""}:${row.platform}:${handle}`;
}

function preferUsableCredential<T extends LiveAccountCard>(a: T, b: T): T {
  const aUsable = isAccountTokenExpired(a) ? 0 : 1;
  const bUsable = isAccountTokenExpired(b) ? 0 : 1;
  if (aUsable !== bUsable) return aUsable > bUsable ? a : b;
  const aLiveProvider = isRetiredProvider(a.provider) ? 0 : 1;
  const bLiveProvider = isRetiredProvider(b.provider) ? 0 : 1;
  if (aLiveProvider !== bLiveProvider) {
    return aLiveProvider > bLiveProvider ? a : b;
  }
  return a;
}

export function collapseLiveAccountCards<T extends LiveAccountCard>(
  rows: T[],
): T[] {
  const winnerByKey = new Map<string, T>();
  const order: string[] = [];
  for (const row of rows) {
    const key = groupKey(row);
    const existing = winnerByKey.get(key);
    if (!existing) {
      winnerByKey.set(key, row);
      order.push(key);
      continue;
    }
    winnerByKey.set(key, preferUsableCredential(existing, row));
  }
  return order.map((k) => winnerByKey.get(k)!);
}
