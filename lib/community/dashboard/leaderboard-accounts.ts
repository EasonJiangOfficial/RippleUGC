/**
 * Leaderboard @handle decoration — attaches each TOP creator's connected-account
 * handles (IG / TikTok / YouTube / FB) to ranked
 * {@link CommunityLeaderboardEntry} rows.
 *
 * NOTE (2026-08-08): the leaderboard VIEWS no longer render these handles —
 * the owner asked for the username lines under each creator name to go ("I
 * only wanted the usernames removed"), so identity there is avatar + name. The
 * decoration stays because `accounts` is part of the entry payload shape
 * (pinned by this module's and the route's own tests) and other consumers may
 * want it; it is simply not painted by `components/leaderboard/*`.
 *
 * Server-only: imports `prisma`. Mirrors the `aggregateTopCreators` accounts
 * pattern exactly (#244): handles come ONLY from currently-connected accounts
 * (`disconnectedAt: null`), pinned to the brand's own campaign accounts when
 * `scopeBrandId` is set (brand dashboard) and UNPINNED for the community lens
 * (a member's accounts across ALL their campaigns — the layer-above-brands
 * model). Deduped per (platform, lowercased handle) with a deterministic
 * platform → handle order so a card's chips don't reshuffle between loads.
 *
 * Only the first `limit` entries get a lookup (default 10); deeper rows pass
 * through with no `accounts` key so a capped consumer pays nothing extra.
 * The unified-leaderboard surfaces (org dashboard payload + the community
 * leaderboard route) pass `limit: entries.length` — their all-creators medal
 * rows render @handles at ANY depth. NEVER selects emails or money — platform
 * + username only. Inputs are never mutated.
 */
import { prisma } from "@/lib/prisma";
import type {
  CommunityLeaderboardEntry,
  LeaderboardAccount,
} from "@/lib/community/types";
import { buildProfileUrlMap } from "@/lib/account-profile-url";

/** How many top entries get handles by default (capped consumers only). */
export const LEADERBOARD_ACCOUNTS_LIMIT = 10;

/** Options bag for {@link attachLeaderboardAccounts}. */
export interface AttachLeaderboardAccountsOptions {
  /** Entries past this rank skip the account lookup. Defaults to
   *  {@link LEADERBOARD_ACCOUNTS_LIMIT}. */
  limit?: number;
  /**
   * BRAND scope — pin handles to accounts on THIS brand's own campaigns
   * (`connectedAccount.campaign.brandId === scopeBrandId`, #244) so a shared
   * creator's accounts on OTHER brands never leak. Omit for the community
   * lens (all the member's connected accounts).
   */
  scopeBrandId?: string;
}

/**
 * Return NEW leaderboard entries where the first `limit` rows carry their
 * creator's deduped per-platform handles (`accounts`, possibly empty) and the
 * remaining rows are shallow copies without the key. Runs NO query when there
 * is nothing to decorate.
 */
export async function attachLeaderboardAccounts(
  entries: ReadonlyArray<CommunityLeaderboardEntry>,
  options: AttachLeaderboardAccountsOptions = {},
): Promise<CommunityLeaderboardEntry[]> {
  const limit = Math.max(
    0,
    Math.floor(options.limit ?? LEADERBOARD_ACCOUNTS_LIMIT),
  );
  const top = entries.slice(0, limit);
  if (top.length === 0) return entries.map((entry) => ({ ...entry }));

  // Handles for the TOP creators only — brand-scoped exactly like the post
  // queries when a brand id is given (#244), community-unpinned otherwise.
  const accountRows = await prisma.connectedAccount.findMany({
    where: {
      userId: { in: top.map((e) => e.creatorId) },
      disconnectedAt: null,
      ...(options.scopeBrandId
        ? { campaign: { brandId: options.scopeBrandId } }
        : {}),
    },
    select: {
      id: true,
      userId: true,
      platform: true,
      username: true,
      platformUserId: true,
    },
    orderBy: [{ platform: "asc" }, { username: "asc" }],
  });

  // Resolve a WORKING profile URL per account (YouTube channel id / TikTok
  // permalink handle); one batched query inside the helper.
  const profileUrls = await buildProfileUrlMap(accountRows);

  // Dedupe per (creator, platform, lowercased handle) — a relinked account or
  // case-variant duplicate renders one chip, in a stable order.
  const byCreator = new Map<string, LeaderboardAccount[]>();
  const seen = new Set<string>();
  for (const a of accountRows) {
    if (!a.username) continue;
    const key = `${a.userId}:${a.platform}:${a.username.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const list = byCreator.get(a.userId) ?? [];
    list.push({
      platform: a.platform as LeaderboardAccount["platform"],
      username: a.username,
      profileUrl: profileUrls.get(a.id) ?? null,
    });
    byCreator.set(a.userId, list);
  }

  return entries.map((entry, i) =>
    i < limit
      ? { ...entry, accounts: byCreator.get(entry.creatorId) ?? [] }
      : { ...entry },
  );
}
