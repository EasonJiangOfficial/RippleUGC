/**
 * Reference-video UI helpers — pure / synchronous so they can be unit
 * tested without a DOM, React, or a database.
 *
 * The planner's "reference video" is a Pro-gated link from a ScheduledPost
 * to an inspiration video (TrendVideo or PublicCreatorVideo). The backend
 * persists a snapshot (title/thumbnailUrl/videoUrl/platform/createdAt) so
 * the planner card still renders if the source row is later deleted by
 * ingestion churn.
 *
 * This module centralises:
 *   * The wire-format shapes (ReferenceVideoCard, ReferenceVideoSnapshot)
 *   * The infinite-scroll page reducer (mergeInspirationPages)
 *   * The client-side search filter (filterInspirationByQuery)
 *   * Keyboard navigation index math (nextFocusIndex)
 *   * Embed-URL derivation for the viewer
 *   * Snapshot-from-card construction (so optimistic UI matches server)
 *
 * Snapshot shape mirrors `ReferenceVideoSnapshot` in lib/posts/reference-video.ts
 * — kept in sync so the optimistic UI value is byte-identical to what
 * the server responds with on PATCH success.
 */

// ─── Wire shapes ────────────────────────────────────────────────────────────

/** One of the two source tables backing an inspiration video. */
export type ReferenceVideoType = "TREND_VIDEO" | "PUBLIC_CREATOR_VIDEO";

/** Tab filter for the picker (matches the `type` query param on the API). */
export type ReferenceVideoTabFilter = "all" | "trend" | "public_creator";

/**
 * One row in the picker grid. Shape mirrors what GET /api/inspiration/videos
 * returns — must stay in sync with lib/inspiration/videos-list#InspirationVideoCard.
 */
export interface ReferenceVideoCard {
  readonly id: string;
  readonly type: ReferenceVideoType;
  readonly title: string | null;
  readonly thumbnailUrl: string | null;
  readonly videoUrl: string | null;
  /**
   * Permalink to the original post (e.g. instagram.com/reel/…). Non-null for
   * every row the DB can actually produce — `postUrl` is a required column on
   * both backing models — but typed nullable because the wire value is not
   * ours to trust and legacy/mocked rows may omit it.
   *
   * Used for `InlineVideoPlayer`'s "Open on <Platform>" escape hatch in its
   * FAILED state, and as the preferred source for "Copy link".
   */
  readonly postUrl: string | null;
  readonly platform: string;
  /** ISO 8601 — when the source row was created. */
  readonly createdAt: string;
  /** Total views on the source video (0 when unknown). */
  readonly viewCount: number;
  /** Total likes on the source video (0 when unknown). */
  readonly likeCount: number;
}

/** The normalised platform the inspiration player/insights components demand. */
export type PlayerPlatform = "INSTAGRAM" | "TIKTOK" | "YOUTUBE";

/**
 * Normalise an arbitrary platform string into the three-value union
 * `InlineVideoPlayer` / `VideoInsightsPanel` / `VideoDetailBody` accept.
 *
 * Necessary because the wire carries a BARE STRING: `ReferenceVideoCard`
 * and `ReferenceVideoSnapshot` both type `platform` as `string`, casing is
 * inconsistent across sources ("tiktok" from one scraper, "TIKTOK" from
 * another), and the Prisma `Platform` enum has a fourth member (`FACEBOOK`)
 * that no inspiration surface can render.
 *
 * Unknown / absent / FACEBOOK falls back to INSTAGRAM rather than throwing:
 * the value only selects a display label and an icon, and every real
 * inspiration row is IG/TikTok/YouTube. Lives here (a pure module with no
 * React import) so both `components/posts` and `components/inspiration` can
 * reach it without one importing the other.
 */
export function toPlayerPlatform(platform: string | null): PlayerPlatform {
  const upper = (platform ?? "").toUpperCase();
  if (upper === "TIKTOK") return "TIKTOK";
  if (upper === "YOUTUBE") return "YOUTUBE";
  return "INSTAGRAM";
}

/**
 * Compact metric label for a picker tile (e.g. 1_200_000 → "1.2M"). Returns
 * `null` for absent / zero / negative values so the caller HIDES the badge
 * rather than showing a misleading "0". Pure — kept in lib (no client import).
 */
export function formatReferenceMetric(
  n: number | null | undefined,
): string | null {
  if (n == null || !Number.isFinite(n) || n <= 0) return null;
  const v = Math.round(n);
  const fmt = (val: number, suffix: string): string => {
    const s = val.toFixed(1);
    return (s.endsWith(".0") ? s.slice(0, -2) : s) + suffix;
  };
  // Thresholds sit at the ROUNDING boundary, not the raw divisor: picking the
  // unit off `v >= div` and rounding afterwards printed "1000K" for 999,950.
  // Same rule as formatCompactCount (lib/format-views.ts); the ladder stays
  // local because `fmt` strips a trailing ".0" ("1M", not "1.0M").
  if (v >= 1_000_000_000 * 0.99995) return fmt(v / 1_000_000_000, "B");
  if (v >= 1_000_000 * 0.99995) return fmt(v / 1_000_000, "M");
  if (v >= 1_000 * 0.99995) return fmt(v / 1_000, "K");
  return String(v);
}

/**
 * The snapshot persisted on the post at link time. Mirrors
 * ReferenceVideoSnapshot in lib/posts/reference-video.ts.
 */
export interface ReferenceVideoSnapshot {
  readonly title: string | null;
  readonly thumbnailUrl: string | null;
  readonly videoUrl: string | null;
  /**
   * Permalink to the original post. The viewer falls back to this for the
   * embed / "open original" link when `videoUrl` (a direct CDN media URL)
   * is null — always the case for refs scraped from a pasted URL
   * (codex MEDIUM-3). Mirrors the backend snapshot's `postUrl`.
   */
  readonly postUrl: string | null;
  readonly platform: string | null;
  readonly createdAt: string;
}

/** Cursor-paginated page shape. Matches the backend GET response. */
export interface InspirationVideoPage {
  readonly items: readonly ReferenceVideoCard[];
  readonly nextCursor: string | null;
}

// ─── Infinite-scroll merge ───────────────────────────────────────────────────

/**
 * Merge a newly-fetched page of inspiration videos into the existing
 * accumulated list. Pure function — produces a new array, never mutates.
 *
 * De-duplicates on the composite (type, id) key. The backend's cursor uses
 * a 3-tuple `(createdAt, id, type)` to guarantee total ordering across the
 * two source tables — but a network retry or React StrictMode double-mount
 * can still cause the same page to be fetched twice. De-duplicating here
 * is cheap insurance against double-rendered rows in either case.
 *
 * Preserves order: existing items first, new items appended in arrival
 * order. The backend already returns items in DESC ordering, so simple
 * append is correct (no re-sort needed).
 */
export function mergeInspirationPages(
  existing: readonly ReferenceVideoCard[],
  next: readonly ReferenceVideoCard[],
): readonly ReferenceVideoCard[] {
  if (next.length === 0) return existing;
  const seen = new Set<string>();
  for (const card of existing) seen.add(keyForCard(card));
  const out: ReferenceVideoCard[] = [...existing];
  for (const card of next) {
    const key = keyForCard(card);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(card);
  }
  return out;
}

/** Composite identity key — (type, id) — used for de-dup and React keys. */
export function keyForCard(card: Pick<ReferenceVideoCard, "type" | "id">): string {
  return `${card.type}:${card.id}`;
}

// ─── Search filter (client-side) ─────────────────────────────────────────────

/**
 * Filter the accumulated list by a free-text query. Empty query returns
 * the full list. Case-insensitive substring match against title and
 * platform — kept narrow on purpose (server-side search is a follow-up,
 * so we don't try to do anything clever here).
 */
export function filterInspirationByQuery(
  items: readonly ReferenceVideoCard[],
  query: string,
): readonly ReferenceVideoCard[] {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) return items;
  return items.filter((c) => {
    const title = (c.title ?? "").toLowerCase();
    const platform = c.platform.toLowerCase();
    return title.includes(trimmed) || platform.includes(trimmed);
  });
}

// ─── Keyboard navigation ────────────────────────────────────────────────────

/**
 * Compute the next focused index for arrow-key navigation in the picker
 * grid. Returns a clamped index in `[0, count - 1]`, or -1 if `count` is 0.
 *
 * The picker renders a grid with a configurable column count. Up/Down
 * arrows move by `columns`, Left/Right by 1. We clamp instead of wrapping
 * to keep the model simple (Notion does the same in their gallery view).
 */
export function nextFocusIndex(
  current: number,
  key: "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight",
  count: number,
  columns: number,
): number {
  if (count <= 0) return -1;
  if (columns <= 0) return current;
  const safeCurrent = current < 0 ? 0 : Math.min(current, count - 1);
  let target: number;
  switch (key) {
    case "ArrowLeft":
      target = safeCurrent - 1;
      break;
    case "ArrowRight":
      target = safeCurrent + 1;
      break;
    case "ArrowUp":
      target = safeCurrent - columns;
      break;
    case "ArrowDown":
      target = safeCurrent + columns;
      break;
  }
  if (target < 0) return 0;
  if (target >= count) return count - 1;
  return target;
}

// ─── Snapshot construction ──────────────────────────────────────────────────

/**
 * Build the snapshot that will be persisted alongside the link. Matches
 * the backend's snapshot exactly so the optimistic UI value is identical
 * to what PATCH /api/posts/[id]/reference-video returns on success.
 */
export function snapshotFromCard(
  card: ReferenceVideoCard,
): ReferenceVideoSnapshot {
  return {
    title: card.title,
    thumbnailUrl: card.thumbnailUrl,
    videoUrl: card.videoUrl,
    // Picker cards DO carry the post permalink as of the picker-preview
    // unification (2026-07-29) — `GET /api/inspiration/videos` now returns it,
    // because `InlineVideoPlayer` needs it for the "Open on <Platform>" escape
    // hatch it renders when playback fails. Before that it was stripped
    // server-side and this was unconditionally null; the server still fills the
    // authoritative value into the PERSISTED snapshot from the DB row, so this
    // only ever has to be a faithful optimistic guess. `?? null` keeps that
    // guess honest for any caller holding a card from before the field existed.
    postUrl: card.postUrl ?? null,
    platform: card.platform,
    createdAt: card.createdAt,
  };
}

// ─── Snapshot decoding (from the Json column) ───────────────────────────────

/**
 * Decode an unknown JSON value (as it comes off the wire from /api/posts)
 * into a ReferenceVideoSnapshot, or return null if the shape doesn't
 * match. Defensive — handles legacy rows / schema drift without crashing
 * the row.
 */
export function decodeSnapshot(raw: unknown): ReferenceVideoSnapshot | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  // Required: createdAt as ISO string. Everything else is nullable but
  // must be (string | null) when present.
  if (typeof r.createdAt !== "string") return null;
  const stringOrNull = (v: unknown): string | null =>
    typeof v === "string" ? v : v === null ? null : null;
  return {
    title: stringOrNull(r.title),
    thumbnailUrl: stringOrNull(r.thumbnailUrl),
    videoUrl: stringOrNull(r.videoUrl),
    // Legacy snapshots (persisted before MEDIUM-3) won't have `postUrl` — it
    // decodes to null, which the viewer treats as "no permalink fallback".
    postUrl: stringOrNull(r.postUrl),
    platform: stringOrNull(r.platform),
    createdAt: r.createdAt,
  };
}

// ─── Initial reference from a loaded post (slideout hydration) ──────────────

/** The attached-reference shape the planner slideout keeps in local state. */
export interface AttachedReference {
  readonly type: ReferenceVideoType;
  readonly referenceVideoId: string;
  readonly snapshot: ReferenceVideoSnapshot;
}

/**
 * Build the slideout's initial attached-reference state from a post loaded
 * via GET /api/posts/[id] (codex HIGH-2). Returns null when the post has no
 * reference, is missing a type/id, or carries a snapshot that doesn't decode
 * — so a pre-existing reference renders the moment the slideout reopens
 * instead of only when one is attached in the current session.
 *
 * Pure / synchronous so the slideout's hydration is unit-testable without a
 * DOM. The snapshot is decoded with the same `decodeSnapshot` the viewer uses
 * so legacy / malformed JSON degrades to "no reference" rather than crashing.
 */
export function initialReferenceFromPost(post: {
  referenceVideoType?: ReferenceVideoType | null;
  referenceVideoId?: string | null;
  referenceVideoSnapshot?: unknown;
}): AttachedReference | null {
  const type = post.referenceVideoType ?? null;
  const referenceVideoId = post.referenceVideoId ?? null;
  if (!type || !referenceVideoId) return null;
  const snapshot = decodeSnapshot(post.referenceVideoSnapshot);
  if (!snapshot) return null;
  return { type, referenceVideoId, snapshot };
}

// ─── Embed-URL derivation (viewer) ──────────────────────────────────────────

/** What kind of embed widget should the viewer render. */
export type EmbedKind =
  | { kind: "youtube"; embedUrl: string }
  | { kind: "tiktok"; embedUrl: string; canonicalUrl: string }
  | { kind: "instagram"; embedUrl: string; canonicalUrl: string }
  | { kind: "mp4"; src: string }
  | { kind: "thumbnail-fallback" };

/**
 * Derive how the viewer should embed this video. Order of preference:
 *
 *   1. YouTube — extract videoId, use the privacy-enhanced embed URL.
 *   2. TikTok  — embed via tiktok.com/embed/v2/<id> if we can pull the id
 *                out of a tiktok.com URL.
 *   3. Instagram — Instagram's official /embed/ suffix on a permalink.
 *   4. Raw .mp4/.mov/.webm URL — render in a <video> element.
 *   5. None of the above — return thumbnail-fallback (caller shows the
 *      thumbnail + a "View on <platform>" link).
 *
 * Security (codex-review-1):
 *   * Every URL is parsed with `new URL()`; non-http(s) protocols (e.g.
 *     `javascript:`, `data:`) are rejected up front so a hostile snapshot
 *     can't smuggle a non-http embed source into the iframe.
 *   * The hostname is matched against an EXACT allowlist (registered
 *     domain + subdomains). This blocks spoof URLs like
 *     `https://evil.example/instagram.com/reel/abc` that a naive substring
 *     match against the raw string would render under the attacker's
 *     origin via `https://evil.example/.../embed/`.
 *   * For Instagram the canonical permalink is REBUILT from the parsed
 *     hostname + matched path segment — query strings, hashes, and extra
 *     path noise are stripped before the iframe src is constructed.
 *
 * Pure / synchronous so the test suite can exercise every branch.
 */
export function deriveEmbed(input: {
  platform: string | null;
  videoUrl: string | null;
}): EmbedKind {
  const { videoUrl } = input;
  if (!videoUrl) return { kind: "thumbnail-fallback" };

  // Reject anything that isn't a parseable http(s) URL up front. Without
  // this guard the host checks below would silently let through values
  // like "javascript:alert(1)" / "data:text/html,..." which we'd then
  // pass into an <iframe src>.
  let parsed: URL;
  try {
    parsed = new URL(videoUrl);
  } catch {
    return { kind: "thumbnail-fallback" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { kind: "thumbnail-fallback" };
  }
  const host = parsed.hostname.toLowerCase();

  // YouTube — youtube.com / *.youtube.com / youtu.be only.
  if (isYouTubeHost(host)) {
    const id = extractYouTubeId(videoUrl);
    if (id) {
      return {
        kind: "youtube",
        embedUrl: `https://www.youtube-nocookie.com/embed/${id}`,
      };
    }
  }

  // TikTok — tiktok.com / *.tiktok.com only.
  if (isTikTokHost(host)) {
    const id = extractTikTokId(videoUrl);
    if (id) {
      return {
        kind: "tiktok",
        embedUrl: `https://www.tiktok.com/embed/v2/${id}`,
        canonicalUrl: videoUrl,
      };
    }
  }

  // Instagram — instagram.com / *.instagram.com with /reel/<id> or /p/<id>.
  // The canonical permalink is REBUILT from parsed parts so any query
  // string / hash / extra path segments are stripped.
  if (isInstagramHost(host)) {
    // Accept every common permalink shape, not just /reel|/p at the path root:
    //   /reel/<id>/, /reels/<id>/ (plural), /p/<id>/, and the profile-scoped
    //   /<username>/reel/<id>/ form. The id must be the FINAL meaningful path
    //   segment — an optional single leading segment (the username) is allowed,
    //   but a trailing segment AFTER the id (e.g. /reel/<id>/extra) is rejected
    //   as not a real permalink. Query/hash are already separate from pathname,
    //   so the canonical /reel|/p embed URL is rebuilt cleanly. The previous
    //   `^/(reel|p)/<id>/?$` anchor rejected the plural and username-prefixed
    //   forms (valid IG links left un-playable); matching the (type, id)
    //   ANYWHERE over-corrected and embedded junk-suffixed URLs.
    const m = parsed.pathname.match(
      /^\/(?:[^/]+\/)?(reels?|p)\/([A-Za-z0-9_-]+)\/?$/,
    );
    if (m) {
      const kind = m[1] === "p" ? "p" : "reel";
      const canonical = `https://www.instagram.com/${kind}/${m[2]}`;
      return {
        kind: "instagram",
        embedUrl: `${canonical}/embed/`,
        canonicalUrl: videoUrl,
      };
    }
  }

  // Direct media URL — only treat as such if the path actually ends in a
  // recognised video extension. Bare http(s) URLs with no extension fall
  // through to thumbnail-fallback so we don't pipe an HTML page into <video>.
  if (/\.(mp4|mov|webm|m4v)$/i.test(parsed.pathname)) {
    return { kind: "mp4", src: videoUrl };
  }

  return { kind: "thumbnail-fallback" };
}

/** True when the host is youtube.com, *.youtube.com, or youtu.be. */
function isYouTubeHost(host: string): boolean {
  return (
    host === "youtube.com" ||
    host.endsWith(".youtube.com") ||
    host === "youtu.be"
  );
}

/** True when the host is tiktok.com or *.tiktok.com. */
function isTikTokHost(host: string): boolean {
  return host === "tiktok.com" || host.endsWith(".tiktok.com");
}

/** True when the host is instagram.com or *.instagram.com. */
function isInstagramHost(host: string): boolean {
  return host === "instagram.com" || host.endsWith(".instagram.com");
}

/**
 * Extract a YouTube videoId from a /watch?v=, youtu.be/, /shorts/, or
 * /embed/ URL. Returns null on shapes we don't recognise.
 *
 * Hostname is matched exactly (registered domain or subdomain) — a URL
 * like `https://evil.example/youtube.com/watch?v=abc` returns null
 * (codex-review-1).
 */
export function extractYouTubeId(url: string): string | null {
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase();
    if (host === "youtu.be") {
      const id = u.pathname.replace(/^\//, "").split("/")[0];
      return isLikelyYouTubeId(id) ? id : null;
    }
    if (host === "youtube.com" || host.endsWith(".youtube.com")) {
      const v = u.searchParams.get("v");
      if (v && isLikelyYouTubeId(v)) return v;
      const m = u.pathname.match(/^\/(?:embed|shorts)\/([^/?#]+)/);
      if (m && isLikelyYouTubeId(m[1])) return m[1];
    }
    return null;
  } catch {
    return null;
  }
}

function isLikelyYouTubeId(s: string): boolean {
  // YouTube ids are 11 url-safe base64 chars in the modern format.
  return /^[A-Za-z0-9_-]{6,32}$/.test(s);
}

/**
 * Extract a TikTok video id from a tiktok.com permalink. Supports
 * /@username/video/<id> and /v/<id>.html shapes.
 *
 * Hostname is matched exactly (registered domain or subdomain) — a URL
 * like `https://evil.example/tiktok.com/video/123` returns null
 * (codex-review-1).
 */
export function extractTikTokId(url: string): string | null {
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase();
    if (host !== "tiktok.com" && !host.endsWith(".tiktok.com")) return null;
    const m1 = u.pathname.match(/\/video\/(\d+)/);
    if (m1) return m1[1];
    const m2 = u.pathname.match(/\/v\/(\d+)\.html$/);
    if (m2) return m2[1];
    return null;
  } catch {
    return null;
  }
}

// ─── Safe anchor href ───────────────────────────────────────────────────────

/**
 * Return the URL if and only if it's a parseable http(s) URL — otherwise
 * null. Used by the viewer to gate anchor `href`s. Without this guard a
 * poisoned snapshot could ship `javascript:alert(1)` to an <a href> tag
 * and execute on click (codex-review-pass-2).
 */
export function safeExternalHref(url: string | null): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    if (u.protocol === "http:" || u.protocol === "https:") return url;
    return null;
  } catch {
    return null;
  }
}

// ─── Display helpers ────────────────────────────────────────────────────────

/** Friendly truncation for card titles in the cell and grid. */
export function truncateTitle(title: string | null, max: number): string {
  if (!title) return "Untitled";
  const trimmed = title.trim();
  if (!trimmed) return "Untitled";
  if (trimmed.length <= max) return trimmed;
  return `${trimmed.slice(0, max - 1)}…`;
}

/** Build a fallback "View on <platform>" label. */
export function viewOnLabel(platform: string | null): string {
  if (!platform) return "View original";
  const p = platform.toLowerCase();
  if (p === "youtube") return "View on YouTube";
  if (p === "tiktok") return "View on TikTok";
  if (p === "instagram") return "View on Instagram";
  return `View on ${platform}`;
}

// ─── Copy source-link helpers ─────────────────────────────────────────────────
//
// The "copy IG/TikTok link" action copies the original post permalink so the
// user doesn't have to open the thumbnail, land on IG/TikTok, and copy the URL
// by hand. We prefer the permalink (`postUrl`) and fall back to the direct
// media URL (`videoUrl`) only when no permalink exists — that's the same order
// the viewer uses for its "open original" link. The chosen URL is validated
// with `safeExternalHref` so a poisoned snapshot containing e.g.
// `javascript:alert(1)` is never written to the clipboard.

/**
 * Resolve the URL the "copy link" action should copy for a reference-video
 * snapshot. Returns a safe http(s) URL, or null when neither field holds a
 * parseable external link (in which case the copy button is hidden).
 */
export function resolveCopyLinkUrl(
  snapshot: Pick<ReferenceVideoSnapshot, "postUrl" | "videoUrl">,
): string | null {
  return safeExternalHref(snapshot.postUrl ?? snapshot.videoUrl ?? null);
}

/**
 * Button label for the copy-source-link action — names the platform so the
 * user knows exactly what gets copied. Mirrors `viewOnLabel`'s casing rules.
 */
export function copyLinkLabel(platform: string | null): string {
  if (!platform) return "Copy link";
  const p = platform.toLowerCase();
  if (p === "youtube") return "Copy YouTube link";
  if (p === "tiktok") return "Copy TikTok link";
  if (p === "instagram") return "Copy Instagram link";
  return `Copy ${platform} link`;
}
