/**
 * Canonical identity rules for `PublicCreator.username` — the ONE place that
 * decides what string may be stored as a creator's handle, and what the
 * database's case-insensitive uniqueness guarantee folds on.
 *
 * ─── Why this module exists ────────────────────────────────────────────────
 *
 * `PublicCreator.@@unique([platform, username])` is a Postgres unique index,
 * and Postgres unique indexes are CASE-SENSITIVE. So `("YOUTUBE", "Eason
 * Jiang")` and `("YOUTUBE", "eason jiang")` are two legal rows for one
 * creator. A 2026-07-26 production probe found **76 two-row collision groups**
 * under `lower(btrim(username))` (74 under `lower()` alone — the extra two
 * are pure TRAILING-SPACE collisions: `"Jiro "`/`"jiro"` and
 * `"Autonomotion Joshua "`/`"Autonomotion Joshua"`, which is why the fold here
 * is `lower(btrim(…))` and never `lower()` alone).
 *
 * Two producers made them, and the root cause under BOTH is that
 * `ConnectedAccount.username` is NOT a handle:
 *
 *   - `app/api/oauth/youtube/callback/route.ts` stores the YouTube channel
 *     TITLE (`snippet.title`, e.g. "Ryan Vee Thomas") as the account username.
 *   - Post for Me stores a TikTok `display_name` (and, when it has none, a
 *     `spc_…` / `sa_…` provider account id).
 *
 * `lib/platform-display.ts` has known this for a while — see its
 * `isYouTubeChannelId` / `extractTikTokHandle` doc comments, which exist
 * purely to build WORKING profile URLs despite the stored "username" not
 * being a URL handle.
 *
 * ─── The rules ─────────────────────────────────────────────────────────────
 *
 * 1. CANONICAL FORM is `lower(btrim(strip-leading-@(raw)))`. Every producer
 *    writes canonical form; the database index folds on the same expression,
 *    so a lookup can never disagree with the constraint.
 * 2. A canonical username is only a HANDLE when it matches `[a-z0-9._]+` and
 *    is not a Post-for-Me placeholder id. Display-name strings ("Ryan Vee
 *    Thomas", "Loki | Fitness and Health") are NOT handles and must never be
 *    minted as new creator rows — they can never be scraped, can never render
 *    a working profile link, and each one is a fresh duplicate waiting to
 *    happen. Where the real handle is unrecoverable we skip the row rather
 *    than fabricate one.
 * 3. The human-readable string is not thrown away — it goes to
 *    `PublicCreator.displayName`, which is what the cards should have been
 *    rendering all along (it measured NULL on 630/630 rows on 2026-07-26
 *    because NO code path had ever written it).
 *
 * The handle-shape predicate deliberately reuses the SAME rules
 * `lib/inspiration/campaign-scope.ts` already applies to the campaign-scoped
 * inspiration sync (`isSyncableInspirationUsername`) — that module rejected
 * display-name strings and `spc_`/`sa_` placeholders from day one; the
 * connected-account reconciler simply never adopted the same guard.
 */
import type { Platform } from "@prisma/client";
import {
  isSyncableInspirationUsername,
  normalizeInspirationUsername,
} from "@/lib/inspiration/campaign-scope";

/**
 * Fold a raw username into the CANONICAL storage form: strip a leading "@",
 * trim surrounding whitespace, lower-case.
 *
 * Must stay expression-identical to the database's
 * `PublicCreator_platform_username_ci_key` index (`lower(btrim(username))`) —
 * see prisma/migrations/20260726140000_public_creator_ci_unique_username.
 * `normalizeInspirationUsername` already implements exactly this fold; it is
 * reused rather than re-spelled so the two can never drift apart.
 */
export function canonicalCreatorUsername(raw: string): string {
  return normalizeInspirationUsername(raw);
}

/** True when `username` is ALREADY stored in canonical form (idempotent fold). */
export function isCanonicalCreatorUsername(username: string): boolean {
  return username === canonicalCreatorUsername(username);
}

/**
 * True when a canonical username is a real, addressable public handle — i.e.
 * something a scraper could fetch and a profile URL could point at. Rejects
 * empty strings, Post-for-Me placeholder ids (`spc_…` / `sa_…`), and
 * display-name-shaped strings (spaces, "|", emoji, any non-`[a-z0-9._]`).
 *
 * NOT a claim that the handle exists on the platform — only that it has the
 * SHAPE of one. A YouTube channel title that happens to be one bare word
 * ("Lokiemployed") is indistinguishable from a handle by shape alone; nothing
 * in our data can separate those two cases, and this module does not pretend
 * otherwise (see resolveCreatorIdentityFromConnectedAccount's doc).
 */
export function isHandleShapedUsername(username: string): boolean {
  return isSyncableInspirationUsername(username);
}

/**
 * The dedup identity of a creator row: platform + canonical username. Used by
 * the connected-account reconciler for its churn set-difference, and by the
 * dedupe script for grouping. Deliberately the same fold the DB index uses.
 */
export function creatorIdentityKey(
  platform: Platform | string,
  username: string,
): string {
  return `${platform}:${canonicalCreatorUsername(username)}`;
}

/**
 * Platforms whose `ConnectedAccount.username` is CATEGORICALLY not a handle,
 * so no shape test on it can ever be trusted and no creator row may be minted
 * from it.
 *
 * YOUTUBE is the whole list, and it is not a heuristic — it is what the OAuth
 * callback literally stores:
 *
 *     app/api/oauth/youtube/callback/route.ts
 *       const username = channel.snippet?.title ?? "YouTube Channel";
 *
 * `snippet.title` is the channel TITLE. The real handle, `snippet.customUrl`,
 * is declared in that route's own response type and then discarded. So for
 * YouTube the "username" column holds 100% display strings, 0% handles.
 *
 * ─── Why shape alone is not enough (2026-07-26 production measurement) ─────
 *
 * {@link isHandleShapedUsername} already rejects the OBVIOUS titles — "Eason
 * Jiang", "Nick Dominguez" — because they contain a space. Its own doc admits
 * the residue: a one-word channel title ("Lokiemployed", "Maria") is
 * indistinguishable from a handle by shape. Production says that residue is
 * the MAJORITY of the damage, and says it in the one way that admits no
 * argument — by counting distinct real accounts per fold:
 *
 *     YOUTUBE "maria"     -> 5 distinct channels (platformUserId)  shape-passes
 *     YOUTUBE "jake"      -> 4 distinct channels                   shape-passes
 *     YOUTUBE "alex"      -> 3 distinct channels                   shape-passes
 *     YOUTUBE "jordy" / "naomi" / "daniel" / "shehriyar" / "savanaah"
 *                         -> 2 distinct channels each              shape-passes
 *
 * 96 active YouTube accounts; 68 pass the shape guard; those 68 collapse onto
 * just 54 distinct (platform, username) keys — **14 accounts silently
 * conflated onto a shared row**. That is not a duplicate-row problem that a
 * dedupe pass can fix; it is one row asserting it is five different people.
 * `scripts/dedupe-public-creators.ts` correctly refuses to merge all 9 such
 * YouTube fold pairs for exactly this reason, and will keep refusing forever
 * while the producer keeps minting them.
 *
 * ─── Why skipping costs nothing ────────────────────────────────────────────
 *
 * A YOUTUBE `PublicCreator` row has no downstream capability whatsoever:
 *   - YOUTUBE is in `UNSYNCABLE_PLATFORMS` (lib/popular-creator-sync.ts), so
 *     the daily sync never selects it;
 *   - `syncPublicCreatorProfile` returns null for any non-IG/TikTok platform,
 *     so it can never gain a name, follower count, or avatar;
 *   - measured: **0 PublicCreatorVideo rows** exist for any of the 99 YouTube
 *     creator rows in production, and all 33 `source: PLATFORM` ones have 0
 *     videos, 0 refreshTargets, and `isPopular: false`.
 * So the row was never going to do anything except collide. FACEBOOK is
 * absent from this list only because it is already excluded one level up, by
 * `RECONCILABLE_PLATFORMS` in the reconciler.
 *
 * ─── Where this guard is NOT applied, on purpose ───────────────────────────
 *
 * The reconciler's CHURN pass keys on every active account's canonical fold
 * regardless of whether that account would be creatable today. This guard
 * lives in identity RESOLUTION, which only the CREATE/UPDATE path consults —
 * so YouTube accounts still contribute churn keys and the 32 already-live
 * autoActive YouTube rows are NOT mass-deactivated on the first tick after
 * deploy. That asymmetry is the reconciler's documented invariant; putting
 * the guard here preserves it by construction, whereas dropping YOUTUBE from
 * `RECONCILABLE_PLATFORMS` would have broken it.
 */
const TITLE_ONLY_ACCOUNT_USERNAME_PLATFORMS: readonly Platform[] = ["YOUTUBE"];

/**
 * True when `platform`'s `ConnectedAccount.username` is known to hold a
 * display string rather than a public handle — see
 * {@link TITLE_ONLY_ACCOUNT_USERNAME_PLATFORMS}.
 */
export function isTitleOnlyAccountUsernamePlatform(
  platform: Platform | string,
): boolean {
  return TITLE_ONLY_ACCOUNT_USERNAME_PLATFORMS.includes(platform as Platform);
}

/** A ConnectedAccount, reduced to just what identity resolution needs. */
export interface ConnectedAccountIdentityInput {
  platform: Platform;
  /** RAW `ConnectedAccount.username` — often a display name, NOT a handle. */
  username: string;
  /** RAW `ConnectedAccount.displayName` when the provider gave us one. */
  displayName?: string | null;
}

/** What a ConnectedAccount resolves to in `PublicCreator` terms. */
export interface ResolvedCreatorIdentity {
  /** Canonical handle to store in `PublicCreator.username`. */
  username: string;
  /**
   * Human-readable name for `PublicCreator.displayName`, or null when the
   * account gave us nothing beyond the handle itself.
   */
  displayName: string | null;
}

/**
 * Resolve the `PublicCreator` identity backing a ConnectedAccount, or `null`
 * when this account has no usable handle and therefore must NOT mint a
 * creator row.
 *
 * Returning `null` is the point of this function. Before it existed, the
 * reconciler wrote `account.username.toLowerCase()` unconditionally — which is
 * how 62 `spc_*` TikTok placeholder ids and dozens of YouTube channel titles
 * became "handles" in the corpus, each of them a row that can never be
 * scraped and can never render a working link. We would rather have no row
 * than a fabricated one; the account is still fully functional for posting,
 * it simply has no public-creator analog until we learn its real handle.
 *
 * `displayName` prefers the provider's own display name when we have one
 * (TikTok via Post for Me sets `ConnectedAccount.displayName`) and otherwise
 * falls back to the raw username STRING — which, for exactly the accounts
 * where it differs from the canonical handle, IS the display name (a YouTube
 * channel title, a TikTok display name). When raw and canonical are the same
 * string there is no display name to record and this stays null, leaving the
 * field for `lib/scrape/public-creator-profile-sync.ts` to fill from the
 * provider's profile endpoint.
 *
 * TWO independent reasons to return null, checked in this order:
 *   1. PLATFORM — the account's `username` column is known to hold a display
 *      string on this platform, so no shape test on it means anything. See
 *      {@link TITLE_ONLY_ACCOUNT_USERNAME_PLATFORMS} for the production
 *      measurement that forced this rung (one YouTube "username" worn by up
 *      to 5 distinct real channels, 7 of the 9 unmergeable fold pairs
 *      passing the shape guard).
 *   2. SHAPE — the canonical string doesn't look like a handle at all.
 * The platform check is FIRST because it is categorical: on YouTube a
 * shape-passing string is still a title, so letting shape decide would leak
 * exactly the one-word titles that do the damage.
 */
export function resolveCreatorIdentityFromConnectedAccount(
  account: ConnectedAccountIdentityInput,
): ResolvedCreatorIdentity | null {
  if (isTitleOnlyAccountUsernamePlatform(account.platform)) return null;
  const username = canonicalCreatorUsername(account.username);
  if (!username) return null;
  if (!isHandleShapedUsername(username)) return null;

  const rawTrimmed = account.username.trim().replace(/^@/, "").trim();
  const providerDisplayName = account.displayName?.trim();
  const displayName =
    (providerDisplayName ? providerDisplayName : null) ??
    (rawTrimmed !== username ? rawTrimmed : null);

  return { username, displayName };
}
