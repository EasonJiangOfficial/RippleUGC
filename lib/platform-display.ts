/**
 * Platform display helpers — public post URLs and per-platform styling.
 *
 * Generic across all 4 supported platforms (Instagram / TikTok / YouTube /
 * Facebook). A YouTube/Facebook post must NOT fall through to TikTok
 * styling or a null URL — that was the "video cards don't show YouTube"
 * bug class.
 */
import { isPlaceholderHandle } from "@/lib/inspiration/placeholder-handle";
import { isProviderPublishHandle } from "@/lib/platform-post-identity";

export type SupportedPlatform =
  | "INSTAGRAM"
  | "TIKTOK"
  | "YOUTUBE"
  | "FACEBOOK";

/**
 * Normalizes a stored handle for URL building: trims whitespace and strips a
 * single leading "@" (handles are stored bare, but defensive against legacy
 * rows). Returns "" when nothing usable remains.
 */
function cleanUsername(username: string): string {
  return username.trim().replace(/^@/, "");
}

/**
 * True when `username` is a Post for Me account id standing in for a handle.
 * The PFM webhook and the reconcile store `sa.id.slice(0, 16)` when the
 * platform gave no handle (app/api/webhooks/post-for-me/route.ts,
 * lib/providers/pfm-reconcile.ts fallbackUsername). A PFM id is `sa_` / `spc_`
 * (lib/providers/post-for-me.ts PfmSocialAccount.id) then base62 characters.
 * So the stand-in is that prefix, then letters and digits only, at most 16
 * characters in all, and EITHER exactly 16 long (what the slice writes; the
 * inspiration sync compares it lowercased) OR with a capital or a digit after
 * the prefix (base62 noise).
 *
 * The shape, not the prefix: a real handle that merely starts with `spc_`
 * ("spc_studio", "spc_designs", "sa_maria.lifts") is not an id.
 * ponytail: a real handle of `spc_`/`sa_` plus letters with a digit
 * ("spc_designs2"), or exactly 16 alphanumerics, reads as an id: shown as
 * "TikTok account", not linked, not synced. Tighten it if one turns up.
 *
 * The ONE predicate: profile URLs here, the coach's account labels
 * (components/org/CreatorAccountsPanel.tsx) and the inspiration sync
 * (lib/inspiration/campaign-scope.ts) all ask it.
 */
export function isProviderPlaceholderUsername(username: string | null | undefined): boolean {
  const u = (username ?? "").trim().replace(/^@+/, "");
  const prefix = /^(sa|spc)_/i.exec(u);
  if (!prefix || u.length > 16) return false;
  const body = u.slice(prefix[0].length);
  if (!/^[A-Za-z0-9]+$/.test(body)) return false;
  return u.length === 16 || /[A-Z0-9]/.test(body);
}

/**
 * The ONE way to render a handle to a user. Strips any leading "@"s and
 * surrounding whitespace, then puts exactly one "@" back.
 *
 * YouTube's own handle format INCLUDES the "@", so some ConnectedAccount rows
 * store "@name" while every other platform stores "name". Prepending "@" in
 * the UI turned those into "@@name". Display-only: never normalize the stored
 * column, which `lib/accounts/retire-superseded.ts` matches on.
 *
 * Empty / null / "@" alone yield "" so a caller renders nothing rather than a
 * lone "@".
 */
export function formatHandle(username: string | null | undefined): string {
  const bare = (username ?? "").trim().replace(/^@+/, "").trim();
  return bare ? `@${bare}` : "";
}

/**
 * True when an Instagram media id can be turned into a working
 * `instagram.com/reel/{id}/` URL — i.e. it LOOKS like a shortcode
 * (alphanumeric/`-`/`_`, with at least one letter). The Graph API's NUMERIC
 * media ids (e.g. 18354684430209500) are NOT shortcodes and 404 on
 * instagram.com, and publish-path phantom refs (`v_pub_url~…`) contain
 * characters no shortcode has — both must fall back instead.
 */
function looksLikeInstagramShortcode(id: string): boolean {
  return /^[A-Za-z0-9_-]+$/.test(id) && !/^\d+$/.test(id);
}

/**
 * Returns a stored permalink when it is a usable absolute http(s) URL,
 * otherwise null. Defensive: a sync bug or bad upstream value must never
 * turn into a `javascript:`/relative href on a user-facing link.
 */
function cleanPermalink(permalinkUrl: string | null | undefined): string | null {
  const trimmed = (permalinkUrl ?? "").trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return null;
}

/**
 * Builds the public URL for the VIDEO ITSELF on its platform, or `null` when
 * no working post URL can be produced — NEVER a profile-page substitute.
 *
 * A stored `permalinkUrl` (captured at sync time — IG Graph `permalink`, PFM
 * `platform_url`) ALWAYS wins over constructing: it is the platform's own
 * canonical URL. Without one, the URL is constructed per platform, and any
 * id that cannot construct a WORKING post URL yields `null`:
 *  - an empty id (a payload that didn't carry the external id),
 *  - a publish-path phantom ref (`v_pub_url~…` — no native id yet),
 *  - an Instagram NUMERIC Graph media id (never resolves as /reel/),
 *  - a TikTok row with no stored handle (`tiktok.com/@/video/…` is dead).
 *
 * Use this for affordances that PROMISE the post (e.g. clickable
 * thumbnails): a viewer expecting the video must never land on a profile.
 * {@link getPlatformPostUrl} keeps the IG profile fallback for surfaces
 * where "still useful, never dead" beats "exactly the video".
 */
export function getPlatformVideoUrl(
  platform: string,
  platformPostId: string,
  username: string,
  permalinkUrl?: string | null,
): string | null {
  const permalink = cleanPermalink(permalinkUrl);
  if (permalink) return permalink;

  // No id, or a publish-path phantom ref: nothing constructible — every
  // platform's URL would be dead (e.g. youtu.be/v_pub_url~…). Matches the
  // whole `v_pub_*~` family, not just `v_pub_url` — see
  // isProviderPublishHandle: 211 production rows carry `v_pub_file~`, which
  // the old literal missed and rendered as a dead link.
  if (!platformPostId || isProviderPublishHandle(platformPostId)) return null;

  const p = platform.toUpperCase();
  if (p === "INSTAGRAM") {
    if (looksLikeInstagramShortcode(platformPostId)) {
      return `https://www.instagram.com/reel/${platformPostId}/`;
    }
    // Numeric Graph media id — a /reel/ URL would be a KNOWN-DEAD link, and
    // the profile page is NOT the video. No link.
    return null;
  }
  if (p === "TIKTOK") {
    // A TikTok permalink REQUIRES the handle — `tiktok.com/@/video/{id}` is a
    // broken URL, so a legacy row with no stored username gets no link at all
    // (callers render a non-link) instead of a dead one.
    const u = cleanUsername(username);
    if (!u) return null;
    return `https://www.tiktok.com/@${u}/video/${platformPostId}`;
  }
  if (p === "YOUTUBE") {
    return `https://youtu.be/${platformPostId}`;
  }
  if (p === "FACEBOOK") {
    // We publish FB video as Reels (PFM placement: "reels"); the canonical
    // public URL is facebook.com/reel/{video-id}.
    return `https://www.facebook.com/reel/${platformPostId}`;
  }
  return null;
}

/**
 * Builds the public URL for a posted video on its platform.
 *
 * Same permalink-first construction as {@link getPlatformVideoUrl}, with ONE
 * extra rung: an Instagram row whose id can't make a working /reel/ URL
 * (NUMERIC Graph media id, phantom ref) falls back to the creator's PROFILE
 * page (still useful, never a dead link), or `null` when there is no
 * username either.
 *
 * Returns `null` for unknown platforms so callers can hide the link rather
 * than render a broken one.
 */
export function getPlatformPostUrl(
  platform: string,
  platformPostId: string,
  username: string,
  permalinkUrl?: string | null,
): string | null {
  const videoUrl = getPlatformVideoUrl(
    platform,
    platformPostId,
    username,
    permalinkUrl,
  );
  if (videoUrl) return videoUrl;
  if (platform.toUpperCase() === "INSTAGRAM") {
    return getPlatformProfileUrl("INSTAGRAM", username);
  }
  return null;
}

/**
 * A YouTube channel id (`UC` + 22 url-safe chars). When we hold this, the
 * `youtube.com/channel/{id}` URL ALWAYS resolves to the right channel — unlike
 * `youtube.com/@{title}`, which 404s because our stored YouTube `username` is
 * the channel TITLE (e.g. "Ryan Vee Thomas"), not the @handle.
 */
function isYouTubeChannelId(id: string): boolean {
  return /^UC[A-Za-z0-9_-]{22}$/.test(id);
}

/**
 * Pulls the real TikTok @handle out of a TikTok video permalink
 * (`https://www.tiktok.com/@realhandle/video/123…`). Our stored TikTok
 * `username` is the account's DISPLAY NAME (PFM ships display_name, not the
 * handle — e.g. "Sina" whose real handle is "ssina9"), so the handle in a
 * permalink is the only reliable source for a working profile URL. Returns the
 * bare handle (no "@") or null.
 */
export function extractTikTokHandle(
  url: string | null | undefined,
): string | null {
  if (!url) return null;
  const m = /tiktok\.com\/@([A-Za-z0-9._]+)/i.exec(url);
  return m ? m[1] : null;
}

/** Extra signals that let {@link getPlatformProfileUrl} build a WORKING URL
 *  when the stored `username` isn't the platform's URL handle. */
export interface ProfileUrlHints {
  /** YouTube channel id (`UC…`) — preferred over the title-based @handle. */
  channelId?: string | null;
  /** Any of the account's TikTok video permalinks — carries the real handle. */
  sampleVideoUrl?: string | null;
}

/**
 * Builds the public PROFILE (account) URL for a creator handle on its
 * platform — the account-level companion to {@link getPlatformPostUrl}.
 *
 * `hints` supply the reliable identifier when the stored `username` is NOT the
 * platform's URL handle (the common case for YouTube + TikTok accounts synced
 * through Post for Me): YouTube prefers the channel id, TikTok prefers the
 * handle parsed from a video permalink. Both fall back to the username-based
 * URL when no hint is available, so existing IG/FB callers are unaffected.
 *
 * Returns `null` for unknown platforms or an empty/blank handle so callers
 * can render a non-link rather than a broken one. Also returns `null`, for
 * EVERY platform, when `username` is an unresolved `ref:<platform>:<id>`
 * synthetic placeholder (`isPlaceholderHandle` —
 * lib/inspiration/placeholder-handle.ts): such a row has no real account to
 * link to, so a constructed `instagram.com/ref:instagram:…` URL would 404.
 * Checked before any platform branch so it can never be bypassed by a hint.
 */
export function getPlatformProfileUrl(
  platform: string,
  username: string,
  hints: ProfileUrlHints = {},
): string | null {
  if (isPlaceholderHandle(username)) return null;

  const p = platform.toUpperCase();
  // A provider id is no handle: only a hint (channel id, permalink) can link it.
  const u = isProviderPlaceholderUsername(username) ? "" : cleanUsername(username);

  if (p === "YOUTUBE") {
    // Channel id ALWAYS resolves; the title-based @handle usually doesn't.
    if (hints.channelId && isYouTubeChannelId(hints.channelId)) {
      return `https://www.youtube.com/channel/${hints.channelId}`;
    }
    // Encode the raw handle so an odd character can't break the href (Codex).
    return u ? `https://www.youtube.com/@${encodeURIComponent(u)}` : null;
  }
  if (p === "TIKTOK") {
    // Prefer the real handle from a permalink over the display-name username;
    // a permalink under a provider id is no handle either.
    const fromLink = extractTikTokHandle(hints.sampleVideoUrl);
    const handle = (fromLink && !isProviderPlaceholderUsername(fromLink) ? fromLink : null) ?? u;
    return handle
      ? `https://www.tiktok.com/@${encodeURIComponent(handle)}`
      : null;
  }
  if (!u) return null;
  if (p === "INSTAGRAM") {
    return `https://www.instagram.com/${u}/`;
  }
  if (p === "FACEBOOK") {
    return `https://www.facebook.com/${u}`;
  }
  return null;
}

/** Creator-facing platform names; an unknown enum shows as itself. */
const PLATFORM_DISPLAY_NAME: Record<string, string> = { INSTAGRAM: "Instagram", TIKTOK: "TikTok", YOUTUBE: "YouTube", FACEBOOK: "Facebook", SNAPCHAT: "Snapchat" };
export function platformDisplayName(platform: string): string {
  return PLATFORM_DISPLAY_NAME[platform] ?? platform;
}

/**
 * Two-letter badge label for a stored platform — IG / TT / YT / FB.
 *
 * Exists because the admin creator list derived its badge with a BINARY
 * `platform === "INSTAGRAM" ? "IG" : "TT"`, which silently labelled every
 * YouTube AND Facebook row "TT". Admins then clicked refresh on what looked
 * like a TikTok creator and got back "YouTube scraping is not yet
 * implemented…" (the 501 from PATCH /api/admin/inspiration) — the row's
 * stored platform was correct all along, the BADGE was lying. Same bug class
 * this module's header calls out for post URLs and styling: a
 * YouTube/Facebook row must never fall through to the TikTok branch.
 *
 * Unknown/unsupported values fall back to "?" rather than to any real
 * platform's label — an unrecognized value must look unrecognized, never
 * masquerade as TikTok.
 */
export function platformShortLabel(platform: string): string {
  switch (platform.toUpperCase()) {
    case "INSTAGRAM":
      return "IG";
    case "TIKTOK":
      return "TT";
    case "YOUTUBE":
      return "YT";
    case "FACEBOOK":
      return "FB";
    case "SNAPCHAT":
      return "SC";
    default:
      return "?";
  }
}

/**
 * Platforms the Railway scrape worker can actually fetch videos for.
 * INSTAGRAM (looter2) and TIKTOK (tiktok-api23) have RapidAPI per-account
 * scrapers; YOUTUBE has the official YouTube Data API v3
 * (lib/scrape/youtube-inspiration.ts, added 2026-09-02 — 3 quota units per
 * creator, keyed by GOOGLE_API_KEY). FACEBOOK has NO source at all and none
 * is planned, so it alone hits the `unsupported-platform:` fallback.
 *
 * Surfaces that offer a per-creator refresh consult this so the affordance
 * matches reality instead of promising a refresh that always fails. Kept in
 * lockstep with `isEnrichablePlatform`
 * (lib/inspiration/auto-enrich-policy.ts) by `enrichableMatchesScrapable`.
 */
export function isScrapablePlatform(platform: string): boolean {
  const p = platform.toUpperCase();
  return p === "INSTAGRAM" || p === "TIKTOK" || p === "YOUTUBE";
}

/** Per-platform icon tint + badge background, generic across all 3 platforms. */
export interface PlatformStyle {
  iconClass: string;
  badgeClass: string;
}

export function platformStyles(platform: string): PlatformStyle {
  const p = platform.toUpperCase();
  if (p === "INSTAGRAM") {
    return {
      iconClass: "text-blue-400",
      badgeClass: "bg-blue-500/10 border border-blue-500/20",
    };
  }
  if (p === "YOUTUBE") {
    return {
      iconClass: "text-red-500",
      badgeClass: "bg-red-500/10 border border-red-500/20",
    };
  }
  if (p === "FACEBOOK") {
    // Facebook brand blue — deeper than Instagram's blue-400 tint so the
    // two badges stay visually distinct side by side.
    return {
      iconClass: "text-blue-600",
      badgeClass: "bg-blue-600/10 border border-blue-600/20",
    };
  }
  // TikTok (and any unknown platform) — neutral styling.
  return {
    iconClass: "text-themed-muted",
    badgeClass: "bg-white/10 border border-white/20",
  };
}
