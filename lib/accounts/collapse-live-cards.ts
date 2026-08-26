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
  /**
   * REQUIRED, deliberately. It used to be optional with a `?? ""` fallback in
   * `groupKey`, which meant a multi-user caller that forgot `userId: true` in
   * its Prisma select would silently merge two creators' identically-handled
   * accounts into one card. No caller does that today; making the field
   * mandatory is what keeps it that way — the next one fails to compile.
   * A single-user caller passes its own scoping id (see
   * app/api/accounts/route.ts).
   */
  userId: string;
};

/** Trim, strip leading @, lowercase — same identity retire-superseded uses. */
function cardHandle(username: string | null | undefined): string {
  return (username ?? "").trim().replace(/^@+/, "").toLowerCase();
}

function groupKey(row: LiveAccountCard): string {
  const handle = cardHandle(row.username);
  // Nameless rows are not the same account; never fold them together.
  if (!handle) return `__id:${row.id}`;
  return `${row.userId}:${row.platform}:${handle}`;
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
  // Full tie. Callers order by `platform` only, which is not a total order, so
  // "first wins" makes the survivor depend on whatever order the DB returned.
  // Break on id so the same two rows always collapse to the same card.
  return a.id <= b.id ? a : b;
}

/**
 * One collapsed card plus the ids of EVERY live row it stands for.
 *
 * ⚠️ A collapsed card hides rows, it does not retire them. The hidden rows
 * still carry their own PlatformPosts, so anything that reads or refreshes
 * per-account data must use `memberIds`, not `card.id` — a roll-up over the
 * winner alone reports the survivor's freshness as if it were the group's,
 * and a refresh loop over the winner alone can never reach the hidden rows.
 * `memberIds[0]` is the winner.
 */
export interface LiveAccountGroup<T extends LiveAccountCard> {
  card: T;
  memberIds: string[];
}

export function groupLiveAccountCards<T extends LiveAccountCard>(
  rows: T[],
): LiveAccountGroup<T>[] {
  const winnerByKey = new Map<string, T>();
  const idsByKey = new Map<string, string[]>();
  const order: string[] = [];
  for (const row of rows) {
    const key = groupKey(row);
    const existing = winnerByKey.get(key);
    if (!existing) {
      winnerByKey.set(key, row);
      idsByKey.set(key, [row.id]);
      order.push(key);
      continue;
    }
    idsByKey.get(key)!.push(row.id);
    winnerByKey.set(key, preferUsableCredential(existing, row));
  }
  return order.map((k) => {
    const card = winnerByKey.get(k)!;
    const ids = idsByKey.get(k)!;
    // Winner first, then the rows it hides.
    return { card, memberIds: [card.id, ...ids.filter((i) => i !== card.id)] };
  });
}

export function collapseLiveAccountCards<T extends LiveAccountCard>(
  rows: T[],
): T[] {
  return groupLiveAccountCards(rows).map((g) => g.card);
}
