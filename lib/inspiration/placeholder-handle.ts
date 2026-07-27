/**
 * Single source of truth for "is this username an unresolved synthetic
 * placeholder, not a real handle".
 *
 * The `ref:<platform>:<platformVideoId>` shape is minted by
 * `deriveCreatorUsername` (lib/posts/reference-from-url.ts) when a member
 * pastes a video URL that isn't already in our library AND no real author
 * handle could be recovered from the scrape. Until 2026-07-26 the CREATE
 * path always isolated the video under this synthetic, namespaced creator —
 * even when the real handle was recoverable — specifically to keep a pasted
 * video off the popular-creators / trending pages. That blanket isolation is
 * no longer needed now that only an explicit admin promotion can make any row
 * popular, so `resolvePublicCreatorVideoFromUrl` prefers the video's REAL
 * author handle
 * whenever one is recoverable and only falls back to this synthetic shape
 * for the residual unresolved case. See that module's "Pollution guard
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
