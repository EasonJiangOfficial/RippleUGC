import type { ConnectedAccount, Platform } from "@prisma/client";
import { differenceInDays } from "date-fns";
import { prisma } from "@/lib/prisma";
import { hasApiRail } from "@/lib/connected-account/rails";
import { syncPostsForAccount, type SyncResult } from "@/lib/providers";
import type { FacebookPublicPost } from "@/lib/scrape/facebook-scraper3";

const PFM_BRIDGE_MAX_POSTS = 200;
const PFM_COUNTERPART_CANDIDATE_LIMIT = 20;

export type PfmBoostedTargetAccount = Pick<
  ConnectedAccount,
  "id" | "userId" | "platform" | "campaignId"
>;

export type PfmBoostedBridgePost = FacebookPublicPost & {
  /** Trusted internal provenance; raw scraper parsers never populate it. */
  metricsObservedAt?: Date;
  /** The target counting window is closed, so these last-known metrics are final. */
  metricsFinal?: true;
};

export interface PfmBoostedBridgePage {
  posts: PfmBoostedBridgePost[];
  cursor: null;
}

export interface PfmBoostedBridgeContext {
  /** One PFM feed drain per source account for the whole refresh request/pass. */
  syncs: Map<string, Promise<SyncResult>>;
}

export function createPfmBoostedBridgeContext(): PfmBoostedBridgeContext {
  return { syncs: new Map() };
}

export function syncPfmBoostedSource(
  account: ConnectedAccount,
  context: PfmBoostedBridgeContext,
  viewFreezeDays?: number,
): Promise<SyncResult> {
  const cached = context.syncs.get(account.id);
  if (cached) return cached;
  const pending = syncPostsForAccount(account, {
    viewFreezeDays,
    includeFeedCoverage: true,
  });
  context.syncs.set(account.id, pending);
  return pending;
}

export function nativeIdentityFromBoostedPageId(
  platform: Platform,
  pageId: string,
): string | null {
  if (platform !== "YOUTUBE") return pageId;
  try {
    const parsed = JSON.parse(pageId) as { actor?: unknown };
    return typeof parsed.actor === "string" ? parsed.actor : null;
  } catch {
    return null;
  }
}

export async function findPfmBoostedCounterpart(
  account: PfmBoostedTargetAccount,
  nativeIdentity: string | null,
  metricPlatform: Platform = account.platform,
): Promise<ConnectedAccount | null> {
  // PFM's TikTok platformUserId is an app-scoped open id, while the public
  // resolver returns a secUid. Post overlap cannot prove full feed coverage.
  // Public Facebook Page/profile ids and PFM's platformUserId have no proven
  // shared namespace. Numeric equality is not identity evidence.
  if (metricPlatform === "TIKTOK" || metricPlatform === "FACEBOOK" || !nativeIdentity) return null;
  const candidates = await prisma.connectedAccount.findMany({
    where: {
      userId: account.userId,
      platform: metricPlatform,
      provider: "POST_FOR_ME",
      accessToken: { not: "" },
      disconnectedAt: null,
    },
    orderBy: { id: "asc" },
    take: PFM_COUNTERPART_CANDIDATE_LIMIT + 1,
  });
  if (candidates.length > PFM_COUNTERPART_CANDIDATE_LIMIT) return null;
  const matches = candidates.filter(
    (candidate) =>
      candidate.userId === account.userId &&
      candidate.platform === metricPlatform &&
      candidate.provider === "POST_FOR_ME" &&
      hasApiRail(candidate) &&
      !candidate.disconnectedAt &&
      candidate.platformUserId === nativeIdentity,
  );
  return matches.length === 1 ? matches[0] : null;
}

function safeBridgeUrl(
  platform: Platform,
  platformPostId: string,
  raw: string | null,
): string | null {
  if (raw) {
    try {
      const url = new URL(raw);
      const allowed = platform === "INSTAGRAM"
        ? url.hostname === "instagram.com" || url.hostname.endsWith(".instagram.com")
        : platform === "FACEBOOK"
          ? url.hostname === "facebook.com" || url.hostname.endsWith(".facebook.com") || url.hostname === "fb.watch"
          : url.hostname === "youtube.com" || url.hostname.endsWith(".youtube.com") || url.hostname === "youtu.be";
      if (url.protocol === "https:" && !url.username && !url.password && allowed)
        return url.toString();
    } catch {
      // Unsafe/malformed stored URLs make coverage incomplete. The caller
      // falls back to its bounded public adapter.
    }
  }
  return platform === "YOUTUBE" && /^[A-Za-z0-9_-]+$/.test(platformPostId)
    ? `https://www.youtube.com/watch?v=${encodeURIComponent(platformPostId)}`
    : null;
}

export async function buildCompletePfmBoostedPage(
  requested: PfmBoostedTargetAccount,
  source: ConnectedAccount,
  coverage: NonNullable<SyncResult["feedCoverage"]>,
  metricPlatform: Platform = requested.platform,
  options: { targetFreezeDays?: number } = {},
): Promise<PfmBoostedBridgePage | null> {
  const ids = [...new Set(coverage.platformPostIds)];
  const refreshedIds = new Set(coverage.refreshedPlatformPostIds);
  if (
    !coverage.complete ||
    ids.length !== coverage.platformPostIds.length ||
    refreshedIds.size !== coverage.refreshedPlatformPostIds.length ||
    [...refreshedIds].some((id) => !ids.includes(id)) ||
    ids.length > PFM_BRIDGE_MAX_POSTS ||
    ids.some((id) => !id)
  ) return null;
  if (!source.platformUserId || !source.providerAccountId) return null;
  const currentSource = await prisma.connectedAccount.findFirst({
    where: {
      id: source.id,
      userId: requested.userId,
      platform: metricPlatform,
      platformUserId: source.platformUserId,
      providerAccountId: source.providerAccountId,
      provider: "POST_FOR_ME",
      accessToken: { not: "" },
      disconnectedAt: null,
    },
    select: { id: true },
  });
  if (!currentSource) return null;
  if (ids.length === 0) return { posts: [], cursor: null };
  const rows = await prisma.platformPost.findMany({
    where: {
      connectedAccountId: source.id,
      platform: metricPlatform,
      platformPostId: { in: ids },
    },
    select: {
      platformPostId: true,
      platform: true,
      permalinkUrl: true,
      caption: true,
      mediaUrl: true,
      mediaType: true,
      postedAt: true,
      viewCount: true,
      likeCount: true,
      commentCount: true,
      shareCount: true,
      viewsSyncedAt: true,
      viewsFrozen: true,
    },
  });
  if (rows.length !== ids.length) return null;
  const byId = new Map(rows.map((row) => [row.platformPostId, row]));
  const safeUrlById = new Map<string, string>();
  for (const id of ids) {
    const row = byId.get(id);
    if (!row) return null;
    const url = safeBridgeUrl(metricPlatform, id, row.permalinkUrl);
    if (!url) return null;
    safeUrlById.set(id, url);
  }
  const targetRows = await prisma.platformPost.findMany({
    where: {
      connectedAccountId: requested.id,
      platform: metricPlatform,
      OR: [
        { platformPostId: { in: ids } },
        { permalinkUrl: { in: [...safeUrlById.values()] } },
      ],
    },
    select: {
      connectedAccountId: true,
      platform: true,
      platformPostId: true,
      permalinkUrl: true,
      postedAt: true,
      viewsFrozen: true,
    },
  });
  const observedAtMs = Date.parse(coverage.observedAt);
  if (!Number.isFinite(observedAtMs)) return null;
  const posts: PfmBoostedBridgePost[] = [];
  for (const id of ids) {
    const row = byId.get(id);
    if (
      !row ||
      row.platform !== metricPlatform ||
      !Number.isFinite(row.postedAt.getTime())
    ) return null;
    const freshlyObserved =
      refreshedIds.has(id) &&
      !row.viewsFrozen &&
      !!row.viewsSyncedAt &&
      row.viewsSyncedAt.getTime() >= observedAtMs;
    let finalizedMetadata: Pick<
      PfmBoostedBridgePost,
      "metricsObservedAt" | "metricsFinal"
    > = {};
    if (!freshlyObserved) {
      const targetFreezeDays = options.targetFreezeDays;
      if (
        !row.viewsSyncedAt ||
        row.viewsSyncedAt.getTime() < row.postedAt.getTime() ||
        typeof targetFreezeDays !== "number" ||
        !Number.isSafeInteger(targetFreezeDays) ||
        targetFreezeDays < 1 ||
        differenceInDays(new Date(observedAtMs), row.postedAt) <= targetFreezeDays
      ) return null;
      const url = safeUrlById.get(id)!;
      const matchingTargets = targetRows.filter(
        (target) =>
          target.connectedAccountId === requested.id &&
          target.platform === metricPlatform &&
          (target.platformPostId === id || target.permalinkUrl === url),
      );
      if (matchingTargets.length > 1) return null;
      const target = matchingTargets[0];
      if (
        target &&
        !target.viewsFrozen &&
        differenceInDays(new Date(observedAtMs), target.postedAt) <= targetFreezeDays
      ) return null;
      finalizedMetadata = {
        metricsObservedAt: row.viewsSyncedAt,
        metricsFinal: true,
      };
    }
    const url = safeUrlById.get(id)!;
    posts.push({
      id,
      sourceId: id,
      url,
      postedAt: row.postedAt,
      caption: row.caption,
      thumbnail: row.mediaUrl,
      mediaType: row.mediaType === "IMAGE" || row.mediaType === "CAROUSEL"
        ? row.mediaType
        : row.mediaType ? "VIDEO" : null,
      views: row.viewCount,
      likes: row.likeCount,
      comments: row.commentCount,
      shares: row.shareCount,
      ...finalizedMetadata,
    });
  }
  return { posts, cursor: null };
}
