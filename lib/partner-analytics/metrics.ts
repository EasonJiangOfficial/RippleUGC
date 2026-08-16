/**
 * Pure partner-metrics helpers. Never persist a 0. Keep the higher stored
 * view count. Match a guessed partner item back onto a PlatformPost.
 *
 * Callers: worker/partner-analytics-refresh.ts, __tests__/metrics.test.ts.
 * No data files. User: "Never write 0 on miss."
 */
import type { PartnerAnalyticsPost } from "./types";

export function toPositiveCount(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 1) {
    return undefined;
  }
  return Math.trunc(value);
}

export function keepHigherCount(
  stored: number | null | undefined,
  incoming: number | undefined,
): number | undefined {
  if (incoming === undefined) return undefined;
  const current = stored ?? 0;
  if (incoming <= current) return undefined;
  return incoming;
}

export interface PartnerStoredCounts {
  viewCount: number;
  likeCount: number;
  commentCount: number;
}

export interface PartnerIncomingCounts {
  views?: number | null;
  likes?: number | null;
  comments?: number | null;
}

export interface PartnerMetricsUpdate {
  viewCount?: number;
  likeCount?: number;
  commentCount?: number;
  viewsSyncedAt?: Date;
}

export function buildPartnerMetricsUpdate(args: {
  stored: PartnerStoredCounts;
  incoming: PartnerIncomingCounts;
  now?: Date;
}): PartnerMetricsUpdate {
  const now = args.now ?? new Date();
  const update: PartnerMetricsUpdate = {};
  const views = keepHigherCount(args.stored.viewCount, toPositiveCount(args.incoming.views));
  if (views !== undefined) {
    update.viewCount = views;
    update.viewsSyncedAt = now;
  }
  const likes = keepHigherCount(args.stored.likeCount, toPositiveCount(args.incoming.likes));
  if (likes !== undefined) update.likeCount = likes;
  const comments = keepHigherCount(
    args.stored.commentCount,
    toPositiveCount(args.incoming.comments),
  );
  if (comments !== undefined) update.commentCount = comments;
  return update;
}

export function isPartnerManagedAccount(account: {
  provider: string | null | undefined;
  platformUserId: string | null | undefined;
}): boolean {
  if (account.provider === "PARTNER") return true;
  return (account.platformUserId ?? "").startsWith("partner:");
}

export function partnerHandleFromAccount(account: {
  username: string | null | undefined;
  platformUserId: string | null | undefined;
}): string {
  const username = (account.username ?? "").trim();
  if (username.length > 0) return username;
  const id = (account.platformUserId ?? "").trim();
  return id.startsWith("partner:") ? id.slice("partner:".length) : id;
}

export function extractPostIdFromPermalink(
  rawUrl: string,
  platform?: string,
): string | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase().replace(/^(www|m|vm|vt)\./, "");
  const path = parsed.pathname;
  const sniffed =
    platform ??
    (host.includes("tiktok.com")
      ? "TIKTOK"
      : host.includes("youtu")
        ? "YOUTUBE"
        : host.includes("facebook.com") || host === "fb.watch"
          ? "FACEBOOK"
          : host.includes("instagram.com")
            ? "INSTAGRAM"
            : "");

  switch (sniffed) {
    case "TIKTOK": {
      return /\/(?:video|photo)\/(\d+)/.exec(path)?.[1] ?? null;
    }
    case "YOUTUBE": {
      if (host === "youtu.be") {
        const id = path.slice(1).split("/")[0] ?? "";
        return /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null;
      }
      const fromQuery = parsed.searchParams.get("v");
      const fromPath = /^\/(?:shorts|live|embed|v)\/([^/?#]+)/.exec(path)?.[1];
      const id = fromQuery ?? fromPath ?? "";
      return /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null;
    }
    case "FACEBOOK": {
      return (
        /^\/reel\/(\d+)/.exec(path)?.[1] ??
        /\/videos\/(\d+)/.exec(path)?.[1] ??
        null
      );
    }
    case "INSTAGRAM": {
      return (
        /^\/(?:[^/]+\/)?(?:reels?|p|tv)\/([A-Za-z0-9_-]+)/.exec(path)?.[1] ??
        null
      );
    }
    default:
      return null;
  }
}

export interface PartnerMatchRow {
  id: string;
  platformPostId: string;
  permalinkUrl: string | null;
}

export function matchPartnerPostToRow(
  post: Pick<PartnerAnalyticsPost, "id" | "url">,
  rows: readonly PartnerMatchRow[],
): PartnerMatchRow | null {
  const id = typeof post.id === "string" && post.id.trim().length > 0 ? post.id.trim() : null;
  const url = typeof post.url === "string" && post.url.trim().length > 0 ? post.url.trim() : null;
  const parsedId = url ? extractPostIdFromPermalink(url) : null;

  const hits = rows.filter((row) => {
    if (id && row.platformPostId === id) return true;
    if (url && row.permalinkUrl === url) return true;
    if (parsedId && row.platformPostId === parsedId) return true;
    return false;
  });
  if (hits.length === 1) return hits[0];
  return null;
}
