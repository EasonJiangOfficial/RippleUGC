/**
 * One clip, two rails. A boosted deal keeps an admin-set PARTNER account and
 * the creator's own Post-for-Me account for the SAME @handle (one account per
 * platform PER RAIL, by design — PR #1752). Both rails sync the same clip into
 * their own PlatformPost row, with different platformPostId spaces (PARTNER:
 * shortcode/pk, PFM: Graph media id) but the same public permalink.
 *
 * The cross-platform matcher holds at most one post per platform in a group
 * (lib/matching/match.ts "Skip same platform"), so the second copy can never
 * join the first one's UnifiedVideo. /api/finances then listed every such clip
 * twice (prod 2026-10-06: Folk, 5 Instagram clips). This collapses the copies
 * to ONE row before grouping, so a clip is counted once whichever rail
 * imported it.
 *
 * Kept copy: one carrying a creator/brand decision (override, exclude,
 * irrelevant) first, so a decision is never dropped; then the one already in
 * a UnifiedVideo group; then a rate snapshot; then more views; then id.
 * When the kept copy has no group but a dropped copy does, the kept copy
 * takes that group so the clip still sits with its other platforms.
 */
export interface CrossRailPost {
  id: string;
  platform: string;
  connectedAccountId: string;
  permalinkUrl?: string | null;
  viewCount: number;
  excludeFromEarnings: boolean;
  markedIrrelevantAt: Date | null;
  manualEarningsOverride: unknown;
  paymentPerVideoSnapshot: unknown;
  unifiedVideoLink: { unifiedVideoId: string } | null;
}

/** A stable per-clip key from a permalink, or null when there is none. */
export function clipKey(platform: string, permalink: string | null | undefined): string | null {
  if (!permalink) return null;
  let url: URL;
  try {
    url = new URL(permalink);
  } catch {
    return null;
  }
  const path = url.pathname.replace(/\/+$/, "");
  // Instagram serves one media under /p/, /reel/, /reels/ and /tv/.
  const ig = path.match(/\/(?:p|reels?|tv)\/([^/]+)$/);
  if (platform === "INSTAGRAM" && ig) return `INSTAGRAM:${ig[1]}`;
  const host = url.hostname.toLowerCase().replace(/^(www|m)\./, "");
  // YouTube serves one video as watch?v=ID, /shorts/ID, /embed/ID, /live/ID
  // and youtu.be/ID; the id is case-sensitive.
  if (platform === "YOUTUBE") {
    const yt =
      url.searchParams.get("v") ??
      (host === "youtu.be"
        ? path.match(/^\/([^/]+)$/)?.[1]
        : path.match(/^\/(?:shorts|embed|live|v)\/([^/]+)$/)?.[1]);
    if (yt) return `YOUTUBE:${yt}`;
  }
  // These Facebook endpoints name the clip in the query, not the path.
  // Leave reels, page posts and short links on their existing keys.
  if (platform === "FACEBOOK") {
    if (path === "/watch" || path === "/video.php") {
      const video = url.searchParams.get("v");
      if (video) return `FACEBOOK:video:${video}`;
    } else if (path === "/story.php" || path === "/permalink.php") {
      const story = url.searchParams.get("story_fbid");
      if (story) return `FACEBOOK:story:${story}:${url.searchParams.get("id") ?? ""}`;
    } else if (path === "/photo.php") {
      const photo = url.searchParams.get("fbid");
      if (photo) return `FACEBOOK:photo:${photo}`;
    }
  }
  // TikTok: the numeric video id is the clip; the @handle segment varies in
  // case (and is absent from login-sync permalinks).
  const tt = platform === "TIKTOK" ? path.match(/\/(?:video|photo)\/(\d+)$/) : null;
  if (tt) return `TIKTOK:${tt[1]}`;
  return `${platform}:${host}${path}`;
}

/**
 * A substring every permalink with the same {@link clipKey} contains (the
 * Facebook story/photo id, `v` id, else the last path segment), so a reader
 * can find a clip's other rail copies with one `contains` query and confirm
 * each hit with `clipKey`. Null when the permalink has no such segment.
 */
export function clipSearchToken(permalink: string | null | undefined): string | null {
  if (!permalink) return null;
  let url: URL;
  try {
    url = new URL(permalink);
  } catch {
    return null;
  }
  const path = url.pathname.replace(/\/+$/, "");
  const host = url.hostname.toLowerCase().replace(/^(www|m)\./, "");
  if (host === "facebook.com") {
    if (path === "/story.php" || path === "/permalink.php") {
      const story = url.searchParams.get("story_fbid");
      if (story) return story;
    } else if (path === "/photo.php") {
      const photo = url.searchParams.get("fbid");
      if (photo) return photo;
    }
  }
  const v = url.searchParams.get("v");
  if (v) return v;
  const last = path.split("/").pop();
  return last || null;
}

function rank(p: CrossRailPost): number[] {
  const decided =
    p.manualEarningsOverride != null || p.excludeFromEarnings || p.markedIrrelevantAt != null;
  return [
    decided ? 1 : 0,
    p.unifiedVideoLink ? 1 : 0,
    p.paymentPerVideoSnapshot != null ? 1 : 0,
    p.viewCount,
  ];
}

function better(a: CrossRailPost, b: CrossRailPost): boolean {
  const ra = rank(a);
  const rb = rank(b);
  for (let i = 0; i < ra.length; i++) if (ra[i] !== rb[i]) return ra[i] > rb[i];
  return a.id > b.id;
}

/** Same posts, same order, with each extra rail copy of a clip removed. */
export function dropCrossRailCopies<T extends CrossRailPost>(posts: T[]): T[] {
  const byClip = new Map<string, T[]>();
  for (const p of posts) {
    const key = clipKey(p.platform, p.permalinkUrl);
    if (!key) continue;
    const list = byClip.get(key) ?? [];
    list.push(p);
    byClip.set(key, list);
  }
  const dropped = new Set<string>();
  const replaced = new Map<string, T>();
  for (const copies of byClip.values()) {
    // Only copies on DIFFERENT accounts are rail duplicates.
    if (new Set(copies.map((c) => c.connectedAccountId)).size < 2) continue;
    const kept = copies.reduce((a, b) => (better(b, a) ? b : a));
    for (const c of copies) if (c !== kept) dropped.add(c.id);
    if (!kept.unifiedVideoLink) {
      const link = copies.find((c) => c.unifiedVideoLink)?.unifiedVideoLink;
      if (link) replaced.set(kept.id, { ...kept, unifiedVideoLink: link });
    }
  }
  if (dropped.size === 0) return posts;
  return posts.filter((p) => !dropped.has(p.id)).map((p) => replaced.get(p.id) ?? p);
}
