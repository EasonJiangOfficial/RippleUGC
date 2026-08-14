/**
 * lib/discord/membership.ts — "is this Ripple user in OUR Discord guild?"
 *
 * ═══ WHY THIS NEEDED A NEW IDENTITY LINK ═══════════════════════════════════
 * Before this module the repo could not answer the question at all. The only
 * Discord OAuth flow (`app/api/oauth/discord/route.ts`) requests `scope=bot` —
 * a BOT INSTALL grant that hands back a `guild_id` and never identifies the
 * human who clicked it. Nothing anywhere stored a Discord user id. So the
 * answer is a two-step: `User.discordUserId` (set once, by the `identify`-only
 * link flow) plus a live lookup with the BOT token. The user links ONCE; every
 * later check is server-side, so nobody re-OAuths to schedule a video.
 *
 * ═══ FAIL CLOSED, FAIL GRACEFUL ════════════════════════════════════════════
 * Every non-affirmative outcome returns `member: false` with a REASON. There
 * is no "assume yes on error" path and no throw: a gate that opens because
 * Discord had a bad minute is not a gate. The reason is what lets the caller
 * say something honest ("we can't reach Discord right now") instead of
 * accusing the creator of not having joined.
 *
 * ═══ CACHING ═══════════════════════════════════════════════════════════════
 * A per-render lookup on a hot path is how a 429 storm starts. Results are
 * memoised in-process with DIFFERENT TTLs by outcome:
 *   - member         5 min   (a leave is rare and non-urgent to notice)
 *   - not a member   45 s    (a creator who just joined must not be locked out
 *                             for five minutes — that is the moment they are
 *                             most likely to retry)
 *   - rate limited   the retry-after Discord gave us, exactly
 *   - other failures 15 s    (short, so a blip self-heals fast)
 * The cache is per process. Vercel runs many lambdas, so this is a stampede
 * damper, not a global cache — which is the correct ambition: it removes the
 * per-render calls without introducing a shared-state invalidation problem.
 *
 * NO next/*, NO next-auth: importable by the worker as well as the app.
 */
import { prisma } from "@/lib/prisma";
import { getDiscordMembershipConfig } from "./community-config";
import { fetchGuildMember, type DiscordFailure } from "./rest";

/** Why the answer is what it is. */
export type MembershipReason =
  /** Confirmed present in the guild. */
  | "member"
  /** The Ripple account has never linked a Discord account. */
  | "not_linked"
  /** Linked, but Discord says they are not in the guild. */
  | "not_in_guild"
  /** DISCORD_BOT_TOKEN / DISCORD_COMMUNITY_GUILD_ID unset — feature is off. */
  | "not_configured"
  /** 401/403 — our bot token or its privileged intent is wrong. Operator issue. */
  | "bot_misconfigured"
  /** 429 — backing off. */
  | "rate_limited"
  /** Network / 5xx / anything else. */
  | "unreachable";

export interface MembershipCheck {
  readonly member: boolean;
  readonly reason: MembershipReason;
  /** Present when reason === "rate_limited". */
  readonly retryAfterMs?: number;
  /** Present when reason === "not_configured" — which env names are missing. */
  readonly missingConfig?: readonly string[];
}

const MEMBER_TTL_MS = 5 * 60_000;
const NOT_MEMBER_TTL_MS = 45_000;
const FAILURE_TTL_MS = 15_000;

/**
 * Hard cap on distinct cache keys. The worker is a long-lived process and an
 * unbounded Map keyed on user ids is a slow leak; at the cap we drop the
 * oldest-inserted half (Map preserves insertion order), which is a cheap
 * approximation of LRU and cannot be worse than having no cache.
 */
const MAX_CACHE_ENTRIES = 5_000;

interface CacheEntry {
  readonly result: MembershipCheck;
  readonly expiresAt: number;
}

const cache = new Map<string, CacheEntry>();

function cacheKey(guildId: string, discordUserId: string): string {
  return `${guildId}:${discordUserId}`;
}

function readCache(key: string, now: number): MembershipCheck | null {
  const hit = cache.get(key);
  if (!hit) return null;
  if (hit.expiresAt <= now) {
    cache.delete(key);
    return null;
  }
  return hit.result;
}

function writeCache(key: string, result: MembershipCheck, ttlMs: number, now: number): void {
  if (cache.size >= MAX_CACHE_ENTRIES) {
    const drop = Math.ceil(MAX_CACHE_ENTRIES / 2);
    let n = 0;
    for (const k of cache.keys()) {
      cache.delete(k);
      if (++n >= drop) break;
    }
  }
  cache.set(key, { result, expiresAt: now + ttlMs });
}

/**
 * When Discord answers with `global: true` on a 429, the whole bot TOKEN is
 * limited — not just the one member being checked. Every membership check
 * must pause until this deadline, not just the cache key that happened to be
 * looked up when the 429 landed. Per-process, same as `cache` above: a
 * stampede damper on this replica, not a cross-lambda guarantee (an honest
 * limitation this module already documents for the per-key cache).
 */
let tokenPausedUntilMs = 0;

/** Drop every memoised membership answer. Exported for tests and for the link
 *  callback, which must not leave a stale "not_linked" behind. */
export function clearDiscordMembershipCache(): void {
  cache.clear();
  tokenPausedUntilMs = 0;
}

/** Map a transport failure onto a fail-closed check result. */
function failureToCheck(failure: DiscordFailure): MembershipCheck {
  switch (failure.kind) {
    case "not_found":
      return { member: false, reason: "not_in_guild" };
    case "rate_limited":
      return { member: false, reason: "rate_limited", retryAfterMs: failure.retryAfterMs };
    case "unauthorized":
    case "forbidden":
      return { member: false, reason: "bot_misconfigured" };
    default:
      return { member: false, reason: "unreachable" };
  }
}

/** TTL for an outcome — see the module docblock for the reasoning. */
function ttlFor(result: MembershipCheck): number {
  if (result.member) return MEMBER_TTL_MS;
  if (result.reason === "not_in_guild") return NOT_MEMBER_TTL_MS;
  if (result.reason === "rate_limited") return result.retryAfterMs ?? FAILURE_TTL_MS;
  return FAILURE_TTL_MS;
}

/**
 * Check a linked Discord user id against the configured guild. Split out from
 * {@link checkDiscordMembershipForUser} so it can be called with an id the
 * caller already holds (the link callback verifies membership immediately
 * after linking, with no second DB read).
 */
export async function checkDiscordMembershipForDiscordUser(
  discordUserId: string,
  now: number = Date.now(),
): Promise<MembershipCheck> {
  const config = getDiscordMembershipConfig();
  if (!config.configured) {
    return { member: false, reason: "not_configured", missingConfig: config.missing };
  }

  // A prior GLOBAL 429 pauses every check on this token, regardless of which
  // user is being asked about — see `tokenPausedUntilMs`. Checked before the
  // per-key cache so a paused token never even considers a stale cache entry.
  if (tokenPausedUntilMs > now) {
    return { member: false, reason: "rate_limited", retryAfterMs: tokenPausedUntilMs - now };
  }

  const key = cacheKey(config.value.guildId, discordUserId);
  const cached = readCache(key, now);
  if (cached) return cached;

  const lookup = await fetchGuildMember(
    config.value.botToken,
    config.value.guildId,
    discordUserId,
  );

  if (!lookup.ok && lookup.failure.kind === "rate_limited" && lookup.failure.global) {
    tokenPausedUntilMs = Math.max(tokenPausedUntilMs, now + lookup.failure.retryAfterMs);
  }

  const result: MembershipCheck = lookup.ok
    ? { member: true, reason: "member" }
    : failureToCheck(lookup.failure);

  writeCache(key, result, ttlFor(result), now);
  return result;
}

/**
 * The question the auto-editing gate actually asks. Resolves the user's linked
 * Discord id first; an unlinked account short-circuits WITHOUT touching
 * Discord (no wasted request, and the only correct answer is "link first").
 */
export async function checkDiscordMembershipForUser(
  userId: string,
  now: number = Date.now(),
): Promise<MembershipCheck> {
  if (typeof userId !== "string" || userId.length === 0) {
    return { member: false, reason: "not_linked" };
  }

  // Config first: with the feature unconfigured there is no point reading the
  // row, and "not_configured" is a more useful answer than "not_linked".
  const config = getDiscordMembershipConfig();
  if (!config.configured) {
    return { member: false, reason: "not_configured", missingConfig: config.missing };
  }

  let discordUserId: string | null = null;
  try {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { discordUserId: true },
    });
    discordUserId = user?.discordUserId ?? null;
  } catch {
    // A database blip must not open the gate.
    return { member: false, reason: "unreachable" };
  }

  if (!discordUserId) return { member: false, reason: "not_linked" };
  return checkDiscordMembershipForDiscordUser(discordUserId, now);
}
