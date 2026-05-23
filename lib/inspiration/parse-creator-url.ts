/**
 * Parse a public-creator input from the admin UI into `(platform, handle)`.
 *
 * Accepts either:
 *   - A full URL — `https://www.instagram.com/babblershii/`,
 *     `https://www.tiktok.com/@khaby.lame/video/123`, `https://youtube.com/@mkbhd`
 *   - A bare `@handle` or plain `username` — requires `platformHint`
 *
 * Strips leading `@`, lowercases for case-insensitive matching, validates that
 * the handle is a reasonable platform-style identifier.
 *
 * Returns `{ platform, handle }` on success or `{ error }` on validation
 * failure — never throws.
 */
export type Platform = "INSTAGRAM" | "TIKTOK" | "YOUTUBE";

export type ParseResult =
  | { platform: Platform; handle: string }
  | { error: string };

// Handle character set:
//   Instagram allows letters, numbers, periods, underscores (1–30 chars).
//   TikTok allows letters, numbers, periods, underscores (2–24 chars).
//   YouTube `@handle` allows letters, numbers, period, underscore, dash (3–30).
// We use a permissive superset and rely on the scraper to reject ones that
// don't actually exist on the platform.
const HANDLE_REGEX = /^[a-zA-Z0-9._-]{1,60}$/;

// Reserved first-path segments per platform. These are Instagram/YouTube
// pages that look like usernames in the URL path but aren't profiles — we
// must reject them up-front so the admin doesn't accidentally upsert a
// bogus PublicCreator row like `@accounts` or `@explore` (codex-review-P1).
//
// Instagram: anything under /accounts/, /explore/, /direct/, /about/, /developer/,
//   /legal/, /press/, /blog/, /api/, /web/, /tv/, /reel/, /reels/, /stories/,
//   /p/ (post URL), and a few more like /challenge/, /emails/.
const IG_RESERVED = new Set([
  "accounts",
  "explore",
  "direct",
  "about",
  "developer",
  "developers",
  "legal",
  "press",
  "blog",
  "api",
  "web",
  "tv",
  "reel",
  "reels",
  "stories",
  "p",
  "challenge",
  "emails",
  "session",
  "logout",
  "signup",
  "login",
  "ajax",
  "graphql",
  "static",
  "favicon.ico",
  "robots.txt",
  "sitemap.xml",
]);

// YouTube reserved first segments — anything that isn't a profile shape
// (@handle, /c/<name>, /user/<name>). Listed defensively so future URL
// shapes don't slip through as fake handles.
const YOUTUBE_RESERVED = new Set([
  "watch",
  "shorts",
  "v",
  "embed",
  "live",
  "channel",
  "playlist",
  "results",
  "feed",
  "account",
  "about",
  "t",
  "tos",
  "legal",
  "static",
  "favicon.ico",
  "robots.txt",
  "sitemap.xml",
  "premium",
  "youtubei",
  "api",
  "redirect",
  "iframe_api",
]);

/**
 * Normalize a handle: lowercase, trim, strip leading `@`.
 * Empty result indicates invalid input.
 */
function normalizeHandle(raw: string): string {
  return raw.trim().replace(/^@+/, "").toLowerCase();
}

function isValidHandle(handle: string): boolean {
  return HANDLE_REGEX.test(handle);
}

/**
 * Try to interpret the input as a URL and extract `{ platform, handle }`.
 * Returns null if the input isn't a URL at all (caller can fall back to handle).
 * Returns an error result if the input parses as a URL but the host or path
 * shape isn't supported.
 */
function parseAsUrl(input: string): ParseResult | null {
  // Normalize protocol-less URLs like `www.instagram.com/foo` so URL() works.
  let candidate = input.trim();
  if (!candidate) return null;
  if (!/^https?:\/\//i.test(candidate)) {
    if (!/^(www\.)?(instagram\.com|tiktok\.com|youtube\.com|youtu\.be)/i.test(candidate)) {
      return null;
    }
    candidate = `https://${candidate}`;
  }

  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return null;
  }

  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  const segments = url.pathname.split("/").filter(Boolean);

  // Instagram — profile or reel/post URL
  if (host === "instagram.com") {
    // /<handle>/                         → profile
    // /<handle>/reel/<id>/               → reel
    // /<handle>/p/<id>/                  → post
    // /reel/<id>/  or /p/<id>/           → standalone post (no handle in path)
    // /accounts/, /explore/, …          → reserved, not a handle
    if (segments.length === 0) {
      return { error: "Instagram URL missing handle" };
    }
    const first = segments[0]!.toLowerCase();
    // Match the legacy post/reel detection first for a clearer message.
    if (first === "reel" || first === "p" || first === "tv" || first === "reels" || first === "stories") {
      return {
        error: "Instagram post/reel URL doesn't include the creator's handle — paste the profile URL or the creator's @handle instead",
      };
    }
    if (IG_RESERVED.has(first)) {
      return {
        error: `Instagram URL points to "/${first}" — that's a reserved page, not a profile`,
      };
    }
    const handle = normalizeHandle(first);
    if (!isValidHandle(handle)) {
      return { error: `Invalid Instagram handle "${first}"` };
    }
    return { platform: "INSTAGRAM", handle };
  }

  // TikTok
  if (host === "tiktok.com") {
    // /@<handle>/                       → profile
    // /@<handle>/video/<id>             → video on profile
    // /t/<shortcode>                    → short link (no handle)
    // /v/<id>                           → video (no handle in path)
    const handleSeg = segments.find((s) => s.startsWith("@"));
    if (handleSeg) {
      const handle = normalizeHandle(handleSeg);
      if (!isValidHandle(handle)) {
        return { error: `Invalid TikTok handle "${handleSeg}"` };
      }
      return { platform: "TIKTOK", handle };
    }
    return {
      error: "TikTok URL doesn't include @handle — paste the profile URL (tiktok.com/@username) or the @handle directly",
    };
  }

  // YouTube
  if (host === "youtube.com") {
    // /@<handle>                         → channel (new style)
    // /@<handle>/videos                  → channel page
    // /c/<name>                          → custom URL (legacy)
    // /user/<name>                       → legacy user URL
    // /channel/<UCxxx>                   → channel by id (not a handle — reject)
    // /watch?v=<id>                      → video URL (no handle)
    // /shorts/<id>                       → shorts (no handle)
    if (segments.length === 0) {
      return { error: "YouTube URL missing handle" };
    }
    const first = segments[0]!;
    const firstLc = first.toLowerCase();
    if (first.startsWith("@")) {
      const handle = normalizeHandle(first);
      if (!isValidHandle(handle)) {
        return { error: `Invalid YouTube handle "${first}"` };
      }
      return { platform: "YOUTUBE", handle };
    }
    if ((firstLc === "c" || firstLc === "user") && segments[1]) {
      const handle = normalizeHandle(segments[1]);
      if (!isValidHandle(handle)) {
        return { error: `Invalid YouTube custom URL "${segments[1]}"` };
      }
      return { platform: "YOUTUBE", handle };
    }
    if (firstLc === "channel") {
      return {
        error: "YouTube /channel/UCxxx URLs are channel IDs — paste the @handle URL instead",
      };
    }
    if (firstLc === "watch" || firstLc === "shorts" || firstLc === "v") {
      return {
        error: "YouTube video URL doesn't include the channel handle — paste the channel @handle instead",
      };
    }
    if (YOUTUBE_RESERVED.has(firstLc)) {
      return {
        error: `YouTube URL points to "/${first}" — that's a reserved page, not a channel`,
      };
    }
    return { error: `Unsupported YouTube URL shape: /${first}` };
  }

  // youtu.be is a video shortlink domain only — never carries a channel
  // handle (codex-review-P1).
  if (host === "youtu.be") {
    return {
      error: "youtu.be links are video shortlinks — they don't include the channel handle. Paste the youtube.com/@handle URL instead.",
    };
  }

  return { error: `Unsupported host "${host}" — paste an instagram.com, tiktok.com, or youtube.com URL` };
}

/**
 * Public entry point — see file header.
 */
export function parseCreatorInput(
  input: string,
  platformHint?: Platform,
): ParseResult {
  const trimmed = (input ?? "").trim();
  if (!trimmed) {
    return { error: "Input is required" };
  }

  const urlResult = parseAsUrl(trimmed);
  if (urlResult !== null) {
    // If the URL parsed AND the caller passed a platformHint, prefer the URL's
    // platform — the URL is more specific. If the two disagree we still
    // surface the URL's choice since the URL is authoritative.
    return urlResult;
  }

  // Not a URL — treat as a bare handle. PlatformHint is required.
  if (!platformHint) {
    return {
      error: "Platform is required when entering a bare @handle (no URL)",
    };
  }

  const handle = normalizeHandle(trimmed);
  if (!handle) {
    return { error: "Handle is empty after normalization" };
  }
  if (!isValidHandle(handle)) {
    return {
      error: `"${trimmed}" doesn't look like a valid handle (allowed: letters, digits, dot, underscore, dash)`,
    };
  }

  return { platform: platformHint, handle };
}
