/**
 * Fixture data for the PopularCreatorCard visual harness — the ref: stub
 * unresolved-profile fix (2026-07-26). See e2e/visual/README.md.
 *
 * `PopularCreatorCard` (components/inspiration/PopularCreatorCard.tsx) is
 * props-in/callback-out (no fetch, no state beyond a local image-error flag),
 * so the harness page IMPORTS THE REAL COMPONENT directly rather than
 * maintaining a structural copy — see the README's "Adding a new surface"
 * step 2.
 *
 * KNOWN LIMITATION — video thumbnail tiles render as the component's own
 * "Preview unavailable" placeholder (InspirationThumb's `unavailable` state),
 * not a decoded image. `topVideos[].thumbnailUrl` is routed through
 * `selfHealingThumbUrl` (lib/inspiration/thumbnail-proxy.ts), which discards
 * any non-durable-host URL — including a `data:` URI — in favor of the
 * SESSION-GATED `/api/thumbnail?id=…` route. The harness page is
 * unauthenticated by design (see e2e/visual/README.md), so that request 401s
 * and the tile's own graceful fallback renders instead. This is orthogonal to
 * the bug this harness verifies (the profile link / name / handle line for an
 * unresolved creator) and requires no external network access to reproduce —
 * the failed request stays same-origin, against the harness's own dev server.
 * The profile-picture avatar is unaffected: `proxiedThumbUrl` passes a
 * `data:` URI through verbatim with no proxy/auth involved.
 */
import type { PopularCreatorCardData } from "@/components/inspiration/PopularCreatorCard";

/** Inline SVG data: URI — renders with zero network access, in any runtime. */
function inlineSvgDataUri(svg: string): string {
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

const PLACEHOLDER_THUMB = inlineSvgDataUri(
  '<svg xmlns="http://www.w3.org/2000/svg" width="270" height="480"><rect width="100%" height="100%" fill="#7c3aed"/></svg>',
);

const PLACEHOLDER_AVATAR = inlineSvgDataUri(
  '<svg xmlns="http://www.w3.org/2000/svg" width="88" height="88"><circle cx="44" cy="44" r="44" fill="#2563eb"/></svg>',
);

function thumb(id: string, viewCount: number, likeCount: number) {
  return {
    id,
    thumbnailUrl: PLACEHOLDER_THUMB,
    postUrl: `https://www.instagram.com/p/${id}/`,
    viewCount,
    likeCount,
  };
}

/** (1) A normal, fully-resolved creator — the control case. */
export const HARNESS_RESOLVED_INSTAGRAM_CREATOR: PopularCreatorCardData = {
  id: "resolved-ig",
  platform: "INSTAGRAM",
  username: "writingwitheason",
  displayName: "Eason Writes",
  profilePicUrl: PLACEHOLDER_AVATAR,
  followerCount: 128_400,
  videoCount: 3,
  recencyFallback: false,
  topVideos: [
    thumb("resolved-v1", 1_200_000, 84_000),
    thumb("resolved-v2", 640_000, 41_000),
    thumb("resolved-v3", 210_500, 9_800),
  ],
};

/**
 * (2) An UNRESOLVED `ref:` placeholder creator — mirrors production exactly.
 * A 2026-07-26 read-only probe found 44 rows in this exact shape: NULL
 * displayName / profilePicUrl / followerCount, exactly one video, one real
 * high-view video. This is the row `getPlatformProfileUrl` must return null
 * for and the card must render with no profile link, no ArrowUpRight icon,
 * "Unknown creator" instead of the raw key, and no @handle line.
 */
export const HARNESS_UNRESOLVED_PLACEHOLDER_CREATOR: PopularCreatorCardData = {
  id: "unresolved-ig-stub",
  platform: "INSTAGRAM",
  username: "ref:instagram:3939052140709388932",
  displayName: null,
  profilePicUrl: null,
  followerCount: null,
  videoCount: 1,
  recencyFallback: false,
  topVideos: [thumb("unresolved-v1", 2_881_207, 138_000)],
};

/** (3) A resolved TikTok creator — confirms the fix is generic across platforms. */
export const HARNESS_RESOLVED_TIKTOK_CREATOR: PopularCreatorCardData = {
  id: "resolved-tt",
  platform: "TIKTOK",
  username: "beschyphrasing",
  displayName: "Beschy",
  profilePicUrl: PLACEHOLDER_AVATAR,
  followerCount: 54_900,
  videoCount: 3,
  recencyFallback: false,
  topVideos: [
    thumb("tt-v1", 980_000, 65_000),
    thumb("tt-v2", 512_000, 33_000),
    thumb("tt-v3", 88_000, 4_200),
  ],
};

export const HARNESS_POPULAR_CREATOR_CARDS: PopularCreatorCardData[] = [
  HARNESS_RESOLVED_INSTAGRAM_CREATOR,
  HARNESS_UNRESOLVED_PLACEHOLDER_CREATOR,
  HARNESS_RESOLVED_TIKTOK_CREATOR,
];
