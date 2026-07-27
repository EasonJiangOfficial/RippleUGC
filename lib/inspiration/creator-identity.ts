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
 */
export function resolveCreatorIdentityFromConnectedAccount(
  account: ConnectedAccountIdentityInput,
): ResolvedCreatorIdentity | null {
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
