/**
 * Turn what a coach types into a public username Ripple can track.
 *
 * CLIENT-SAFE: no prisma, no next. The coach form and the server route run the
 * SAME function, so the form can echo the exact string that will be saved.
 *
 * Accepts `name`, `@name`, and a profile link (`instagram.com/name`,
 * `tiktok.com/@name`, `youtube.com/@name`, with or without https, www or m.).
 * Facebook and Snapchat are refused: they have no public feed to read.
 *
 * This is a USERNAME, not a login. Spaces and the characters a password uses
 * fail on purpose.
 */

export const TRACKABLE_HANDLE_PLATFORMS = ["INSTAGRAM", "TIKTOK", "YOUTUBE"] as const;

export type TrackableHandlePlatform = (typeof TRACKABLE_HANDLE_PLATFORMS)[number];

export type NormalizeHandleResult =
  | { ok: true; handle: string }
  | { ok: false; error: string };

interface HandleRule {
  readonly label: string;
  readonly host: string;
  readonly min: number;
  readonly max: number;
  readonly chars: RegExp;
  readonly charsCopy: string;
  /** Profile links put an `@` before the name (TikTok, YouTube). */
  readonly urlAt: boolean;
}

// Platform username rules, as each platform documents them.
const RULES: Record<TrackableHandlePlatform, HandleRule> = {
  INSTAGRAM: {
    label: "Instagram",
    host: "instagram.com",
    min: 1,
    max: 30,
    chars: /^[A-Za-z0-9._]+$/,
    charsCopy: "letters, numbers, periods and underscores",
    urlAt: false,
  },
  TIKTOK: {
    label: "TikTok",
    host: "tiktok.com",
    min: 2,
    max: 24,
    chars: /^[A-Za-z0-9._]+$/,
    charsCopy: "letters, numbers, periods and underscores",
    urlAt: true,
  },
  YOUTUBE: {
    label: "YouTube",
    host: "youtube.com",
    min: 3,
    max: 30,
    chars: /^[A-Za-z0-9._-]+$/,
    charsCopy: "letters, numbers, periods, underscores and hyphens",
    urlAt: true,
  },
};

/** Instagram paths that are not a profile. */
const INSTAGRAM_NON_PROFILE = new Set([
  "p",
  "reel",
  "reels",
  "stories",
  "explore",
  "tv",
  "accounts",
  "direct",
]);

export function isTrackableHandlePlatform(
  value: string,
): value is TrackableHandlePlatform {
  return (TRACKABLE_HANDLE_PLATFORMS as readonly string[]).includes(value);
}

const KNOWN_HOST = /^(?:https?:\/\/)?(?:(?:www|m|mobile)\.)?(?:instagram|tiktok|youtube)\.com(?:[/?#]|$)/i;

/**
 * `undefined` = not a link (treat as a plain username).
 * `null` = a link, but not a profile link for this platform.
 */
function handleFromLink(rule: HandleRule, value: string): string | null | undefined {
  if (!value.includes("://") && !KNOWN_HOST.test(value)) return undefined;
  let url: URL;
  try {
    url = new URL(value.includes("://") ? value : `https://${value}`);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase().replace(/^(?:www|m|mobile)\./, "");
  if (host !== rule.host) return null;
  const first = url.pathname.split("/").filter(Boolean)[0];
  if (!first) return null;
  let segment: string;
  try {
    segment = decodeURIComponent(first);
  } catch {
    return null;
  }
  if (rule.urlAt) return segment.startsWith("@") ? segment.slice(1) : null;
  return INSTAGRAM_NON_PROFILE.has(segment.toLowerCase()) ? null : segment;
}

export function normalizeHandle(platform: string, raw: string): NormalizeHandleResult {
  if (!isTrackableHandlePlatform(platform)) {
    return {
      ok: false,
      error: "Only Instagram, TikTok and YouTube accounts can be added by username.",
    };
  }
  const rule = RULES[platform];
  let value = raw.trim();

  const fromLink = handleFromLink(rule, value);
  if (fromLink === null) {
    return {
      ok: false,
      error: `That is not a profile link for ${rule.label}. Paste the profile link or just the username.`,
    };
  }
  if (fromLink !== undefined) value = fromLink;

  value = value.replace(/^@+/, "");
  if (!value) return { ok: false, error: "Enter a username." };
  if (value.length < rule.min || value.length > rule.max) {
    return {
      ok: false,
      error: `${rule.label} usernames are ${rule.min} to ${rule.max} characters.`,
    };
  }
  if (!rule.chars.test(value)) {
    return { ok: false, error: `${rule.label} usernames use only ${rule.charsCopy}.` };
  }
  return { ok: true, handle: value };
}
