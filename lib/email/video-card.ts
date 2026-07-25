/**
 * Shared email "video card" builder — used by the creator performance
 * check-in email and the post-milestone congrats email so both render the
 * same card.
 *
 * Email constraints baked in:
 *  - Table-based layout, inline styles only (no JS, no external CSS).
 *  - ABSOLUTE image URLs only, and ONLY durable hosts. Instagram/TikTok feed
 *    sync stores SIGNED CDN URLs that expire within hours, and the
 *    self-healing /api/thumbnail proxy is session-authed (useless inside an
 *    email client), so an expiring/unknown thumbnail is DROPPED rather than
 *    rendered as a broken image. The card degrades to caption + stats.
 *  - All user-controlled content (captions, usernames) is HTML-escaped here.
 *
 * Money-free by construction: the card carries platform/caption/views only.
 */
import { EMAIL_BRAND } from "./brand";
import {
  isDurableStorageHost,
  normalizeStoredMediaUrl,
} from "@/lib/storage-url";

/** Escape user-controlled text for safe inline-HTML interpolation. */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Hosts whose image URLs do not expire:
 *  - our durable mirror (media.rippleugc.com) and raw S3 buckets — the exact
 *    set `lib/inspiration/thumbnail-mirror.ts#isDurableThumbnailUrl` accepts,
 *  - YouTube's public thumbnail CDN (i.ytimg.com / img.youtube.com), which
 *    serves stable unsigned URLs.
 * Instagram/TikTok CDN URLs are signed + short-lived and never email-safe.
 */
export function isEmailSafeThumbnailUrl(
  url: string | null | undefined,
): boolean {
  if (!url) return false;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false; // relative or garbage — emails need absolute URLs
  }
  if (parsed.protocol !== "https:") return false;
  const host = parsed.hostname.toLowerCase();
  return (
    // Storage we own — CDN host or any S3 host. Shared with the mirror and the
    // thumbnail proxy via lib/storage-url.ts so the three cannot drift.
    isDurableStorageHost(host) ||
    host === "i.ytimg.com" ||
    host === "img.youtube.com"
  );
}

/** Human platform label for the card chip. */
export function platformLabel(platform: string): string {
  const p = platform.toUpperCase();
  if (p === "INSTAGRAM") return "Instagram";
  if (p === "TIKTOK") return "TikTok";
  if (p === "YOUTUBE") return "YouTube";
  if (p === "FACEBOOK") return "Facebook";
  return platform;
}

const MAX_CAPTION_CHARS = 90;

/** Caption snippet — trimmed, truncated with an ellipsis character. */
function captionSnippet(caption: string | null): string {
  const trimmed = (caption ?? "").trim();
  if (trimmed.length === 0) return "Untitled post";
  if (trimmed.length <= MAX_CAPTION_CHARS) return trimmed;
  return `${trimmed.slice(0, MAX_CAPTION_CHARS).trimEnd()}…`;
}

export interface EmailVideoCardInput {
  caption: string | null;
  /** Raw stored thumbnail URL (PlatformPost.mediaUrl) — may be expired CDN. */
  thumbnailUrl: string | null;
  platform: string;
  viewCount: number;
}

/**
 * Render the video card. The thumbnail is included ONLY when its URL is
 * durable + absolute; otherwise the card keeps the caption/stats and no
 * <img> appears at all (graceful degradation, never a broken image).
 */
export function emailVideoCard(input: EmailVideoCardInput): string {
  // Host-swap a bare-bucket S3 URL onto the CDN BEFORE rendering. An email
  // <img> is fetched by the recipient's mail client, potentially days later and
  // with no proxy or heal route available to it — so a bare-bucket src is the
  // one place a private bucket produces a permanently broken image with no
  // recovery path at all. No-ops when MEDIA_CDN_URL is unset.
  const thumbnailUrl = normalizeStoredMediaUrl(input.thumbnailUrl);
  const showThumb = isEmailSafeThumbnailUrl(thumbnailUrl);
  const thumbCell = showThumb
    ? `<td width="84" valign="top" style="padding:14px 0 14px 14px;"><img src="${escapeHtml(thumbnailUrl as string)}" width="72" height="72" alt="Post thumbnail" style="display:block;width:72px;height:72px;border-radius:10px;object-fit:cover;border:1px solid ${EMAIL_BRAND.border};"/></td>`
    : "";
  const views = input.viewCount.toLocaleString("en-US");
  const chip = `<span style="display:inline-block;padding:2px 9px;border-radius:999px;background:${EMAIL_BRAND.surface};border:1px solid ${EMAIL_BRAND.border};color:${EMAIL_BRAND.faint};font-size:11px;font-weight:600;letter-spacing:0.4px;">${escapeHtml(platformLabel(input.platform))}</span>`;

  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:18px 0;background:${EMAIL_BRAND.surface};border:1px solid ${EMAIL_BRAND.border};border-radius:12px;"><tr>${thumbCell}<td valign="top" style="padding:14px;"><p style="margin:0 0 6px;">${chip}</p><p style="margin:0 0 6px;color:${EMAIL_BRAND.ink};font-size:14px;font-weight:600;line-height:1.4;">${escapeHtml(captionSnippet(input.caption))}</p><p style="margin:0;color:${EMAIL_BRAND.body};font-size:13px;"><span style="color:${EMAIL_BRAND.accent};font-weight:700;">${views}</span> views</p></td></tr></table>`;
}
