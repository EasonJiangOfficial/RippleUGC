/**
 * `PublicCreator.displayName` — the ONE definition of what counts as a usable
 * human-readable name, and the ONE rule for when a scrape may write it.
 *
 * This is the twin of `lib/inspiration/creator-identity.ts` (which owns
 * `username`). That module's rule 3 says the human-readable string "is not
 * thrown away — it goes to `PublicCreator.displayName`". This module is where
 * the receiving end of that rule lives.
 *
 * ─── Why it exists (2026-07-26, measured) ──────────────────────────────────
 *
 * `displayName` measured NULL on **457 of 572** production rows — and 296 of
 * those NULL rows have at least one video, i.e. they are live on the
 * inspiration surfaces right now, rendering a raw handle where a name belongs.
 *
 * Two producers were supposed to fill it and only one of them could:
 *
 *   - `lib/scrape/public-creator-profile-sync.ts` reads the PROFILE endpoint
 *     (IG `full_name`, TikTok `nickname`). Real, but CADENCE-GATED to once
 *     every `PROFILE_SYNC_INTERVAL_DAYS` per creator and BILLED per call.
 *   - `lib/inspiration/connected-account-popular-sync.ts` copies the backing
 *     `ConnectedAccount`'s human string. Only ever covers auto-sourced rows.
 *
 * Nothing filled it from the FEED scrape — the call the daily sync
 * (`lib/popular-creator-sync.ts`) and the rotation refresh
 * (`lib/scrape/refresh-public-creator.ts`) already pay for on EVERY tick. PR
 * #1119 flagged exactly this as a free-win follow-up it was out of scope for:
 * the scrape return type (`InspirationVideoData`) carried no author name, so
 * the name sitting in the very payload we already parse was discarded.
 *
 * It is now carried on `InspirationVideoData.authorDisplayName`, extracted by
 * the same guarded rules below, and applied by {@link feedDisplayNameFill} —
 * which is FILL-IF-NULL, never an overwrite. Cost: **zero extra API calls**;
 * same billed request, same cadence gate, same budget gate.
 *
 * PRECEDENCE, high to low, when more than one source has a name for a row:
 *   1. whatever is already on the row (admin edit, or a previous profile sync)
 *   2. the provider's PROFILE endpoint (`syncPublicCreatorProfile`)
 *   3. the FEED scrape (this module)
 * Enforced at the call sites by field-spread order, and by this module never
 * returning a patch for a row that already has a name.
 */

/** Normalize a handle for comparison: trim, strip a leading "@", lower-case. */
function cleanHandle(username: string): string {
  return username.trim().replace(/^@/, "").trim().toLowerCase();
}

/**
 * Pull a usable display name out of a provider field.
 *
 * Returns `null` for a non-string, an empty/whitespace-only value, and — the
 * case actually worth guarding — a value that is just the handle again. Every
 * provider commonly echoes the username back when the account has set no real
 * name (IG `full_name: "maria_lifts"` for `@maria_lifts`; TikTok `nickname`
 * does the same). Storing that would make `displayName` look populated while
 * carrying no information the `username` column does not already have, which
 * then defeats every "displayName is still null, try to fill it" backfill
 * query. Comparison is on the same fold {@link cleanHandle} applies, so
 * "Maria_Lifts" vs "maria_lifts" is correctly treated as an echo rather than
 * a real name.
 *
 * Lives here (rather than in lib/scrape/public-creator-profile-sync.ts, where
 * it was introduced) so the FEED mappers can reuse it without dragging that
 * module's axios / S3-mirror / budget-gate import graph into
 * `lib/scrape/tiktok-inspiration.ts` and `lib/scrape/instagram-inspiration.ts`.
 * This module is deliberately dependency-free. `public-creator-profile-sync`
 * re-exports it under its original name, so its own tests and callers are
 * unchanged.
 */
export function extractProviderDisplayName(
  raw: unknown,
  expectedHandle: string,
): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (cleanHandle(trimmed) === cleanHandle(expectedHandle)) return null;
  return trimmed;
}

/** The only part of a scraped video this module reads. */
export interface AuthorNamedVideo {
  /**
   * The video author's human-readable name when the provider's FEED payload
   * carried one — IG `user.full_name` / `owner.full_name`, TikTok
   * `author.nickname`. Already run through
   * {@link extractProviderDisplayName} by the mapper, so it is either a real
   * name or `null` — never a handle echo, never whitespace.
   */
  authorDisplayName?: string | null;
}

/**
 * Build the `displayName` slice of a `PublicCreator` update from a feed-scrape
 * batch. Returns an EMPTY object — not `{ displayName: null }` — whenever
 * there is nothing to write, so it is always safe to spread into a Prisma
 * `data` payload.
 *
 * FILL-IF-NULL, deliberately, on both arms:
 *
 *   - A row that already has a name is never touched. The name it holds came
 *     from a strictly better source (an admin edit, or the provider's own
 *     profile endpoint) — see the precedence list in this module's doc.
 *   - `null` is returned rather than a blank when the batch carries no name.
 *     A scrape that simply didn't include an author object must not blank a
 *     name we already hold; this mirrors the "OMITTED rather than written as
 *     null" contract `syncPublicCreatorProfile` already follows for
 *     followerCount / profilePicUrl.
 *
 * The FIRST non-null name in the batch wins. Every video in a creator-feed
 * scrape is by construction the same author, so "first" is simply "the one
 * whose payload happened to include the author object"; there is no
 * meaningful tie to break.
 */
export function feedDisplayNameFill(
  existingDisplayName: string | null | undefined,
  scraped: readonly AuthorNamedVideo[],
): { displayName?: string } {
  if (existingDisplayName != null && existingDisplayName.trim() !== "") {
    return {};
  }
  for (const video of scraped) {
    const name = video.authorDisplayName;
    if (typeof name === "string" && name.trim() !== "") {
      return { displayName: name.trim() };
    }
  }
  return {};
}
