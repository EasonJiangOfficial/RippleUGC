/**
 * Single source of truth for "is this username an unresolved synthetic
 * placeholder, not a real handle".
 *
 * The `ref:<platform>:<platformVideoId>` shape is minted by
 * `deriveCreatorUsername` (lib/posts/reference-from-url.ts) when a member
 * pastes a video URL that isn't already in our library: rather than find-or-
 * create under the video's REAL author handle (which would attach the pasted
 * video to that creator's row and risk it surfacing on the popular-creators /
 * trending pages), the CREATE path always isolates the video under this
 * synthetic, namespaced creator instead. See that module's "Pollution guard
 * (codex HIGH-1)" doc comment for the full rationale.
 *
 * Such a row carries no linkable public identity — there is no real account
 * behind `ref:instagram:3917425314200894411` to send a viewer to — so it must
 * never reach a user-facing surface: not the Popular Creators listing, not a
 * profile link, not a rendered handle. This module is the ONE place that
 * decides "is this username one of those rows", so every guard (the
 * popularity derivation, the listing query, the profile-URL builder, the
 * TikTok scrape-validity guard) agrees.
 */

/** The namespace prefix `deriveCreatorUsername` mints synthetic handles under. */
export const PLACEHOLDER_HANDLE_PREFIX = "ref:";

/**
 * True when `username` is an unresolved synthetic placeholder handle (a
 * `ref:<platform>:<id>` row minted by `deriveCreatorUsername`), rather than a
 * real scraped/connected account handle.
 *
 * Trims surrounding whitespace and is case-insensitive on the prefix
 * (production and test data include both `ref:` and `REF:`). Returns `false`
 * for `null`, `undefined`, or an empty/blank string — those are simply not a
 * placeholder, not an error case.
 */
export function isPlaceholderHandle(username: string | null | undefined): boolean {
  if (!username) return false;
  const trimmed = username.trim();
  if (!trimmed) return false;
  return trimmed.toLowerCase().startsWith(PLACEHOLDER_HANDLE_PREFIX);
}
