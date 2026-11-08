import type { ConnectedAccount, Platform, Prisma } from "@prisma/client";
import { differenceInDays } from "date-fns";
import { prisma } from "@/lib/prisma";
import { hasApiRail } from "@/lib/connected-account/rails";
import { syncPostsForAccount, type SyncResult } from "@/lib/providers";
import type { FacebookPublicPost } from "@/lib/scrape/facebook-scraper3";

const PFM_BRIDGE_MAX_POSTS = 200;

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

export type AnalyticsAccountLinkProof = {
  kind: "linked";
  id: string;
  targetAccountId: string;
  sourceAccountId: string;
  metricPlatform: Platform;
  updatedAt: Date;
} | {
  kind: "absent";
  targetAccountId: string;
  sourceAccountId: string;
  metricPlatform: Platform;
};

export type PfmBoostedCounterpart = ConnectedAccount & {
  analyticsLinkProof?: AnalyticsAccountLinkProof;
};

function withAnalyticsLinkProof(account: ConnectedAccount, proof: AnalyticsAccountLinkProof): PfmBoostedCounterpart {
  return Object.defineProperty(account, "analyticsLinkProof", { value: proof, enumerable: false, configurable: true, writable: true });
}

/** Called only after campaign/account locks are held by the final writer. */
export async function lockValidAnalyticsLinkProof(
  tx: Prisma.TransactionClient,
  proof: AnalyticsAccountLinkProof,
): Promise<boolean> {
  if (proof.kind === "absent") {
    // The target account is already locked by the caller. Verification/upsert
    // takes that same lock first, making this negative observation serializable.
    const link = await tx.analyticsAccountLink.findUnique({
      where: { targetAccountId_metricPlatform: { targetAccountId: proof.targetAccountId, metricPlatform: proof.metricPlatform } },
      select: { id: true },
    });
    return link === null;
  }
  await tx.$queryRaw`SELECT "id" FROM "AnalyticsAccountLink" WHERE "id" = ${proof.id} FOR UPDATE`;
  if (proof.metricPlatform === "FACEBOOK") {
    const mapping = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "SwelloAccountMapping"
      WHERE "connectedAccountId" = ${proof.targetAccountId} AND "facebookLinked" = true
      FOR UPDATE`;
    if (mapping.length !== 1) return false;
  }
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT l."id" FROM "AnalyticsAccountLink" l
    JOIN "ConnectedAccount" t ON t."id" = l."targetAccountId"
    JOIN "ConnectedAccount" s ON s."id" = l."sourceAccountId"
    JOIN "Campaign" c ON c."id" = t."campaignId"
    WHERE l."id" = ${proof.id}
      AND l."targetAccountId" = ${proof.targetAccountId}
      AND l."sourceAccountId" = ${proof.sourceAccountId}
      AND l."metricPlatform" = ${proof.metricPlatform}::"Platform"
      AND l."updatedAt" = ${proof.updatedAt} AND l."revokedAt" IS NULL
      AND t."provider" = 'PARTNER' AND t."disconnectedAt" IS NULL
      AND c."fulfilment" = 'BOOSTED' AND c."archivedAt" IS NULL
      AND s."userId" = t."userId" AND s."platform" = l."metricPlatform"
      AND s."provider" = 'POST_FOR_ME' AND s."providerAccountId" IS NOT NULL
      AND btrim(s."accessToken") <> '' AND s."disconnectedAt" IS NULL
      AND ((l."metricPlatform" = 'FACEBOOK' AND t."platform" = 'INSTAGRAM')
        OR (l."metricPlatform" <> 'FACEBOOK' AND t."platform" = l."metricPlatform"))`;
  return rows.length === 1;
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
  orgRefreshAt?: Date,
): Promise<SyncResult> {
  const cached = context.syncs.get(account.id);
  if (cached) return cached;
  const pending = syncPostsForAccount(account, {
    viewFreezeDays,
    ...(orgRefreshAt ? { orgRefreshAt } : {}),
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
): Promise<PfmBoostedCounterpart | null> {
  // A row (including a revoked/stale one) is an explicit operator decision.
  // Never route around it through coincidental native-id equality: invalid
  // links fail closed until an admin replaces or explicitly re-verifies them.
  const explicit = await prisma.analyticsAccountLink?.findUnique({
    where: { targetAccountId_metricPlatform: { targetAccountId: account.id, metricPlatform } },
    include: {
      sourceAccount: true,
      targetAccount: {
        include: {
          campaign: { select: { id: true, fulfilment: true, archivedAt: true } },
          swelloAccountMapping: { select: { facebookLinked: true } },
        },
      },
    },
  }) ?? null;
  if (explicit) {
    const target = explicit.targetAccount;
    const source = explicit.sourceAccount;
    const facebookCapable = metricPlatform !== "FACEBOOK" || (
      target.platform === "INSTAGRAM" &&
      target.swelloAccountMapping?.facebookLinked === true
    );
    const valid =
      explicit.revokedAt === null &&
      explicit.targetAccountId === account.id &&
      explicit.metricPlatform === metricPlatform &&
      target.id === account.id && target.userId === account.userId &&
      target.provider === "PARTNER" && target.disconnectedAt === null &&
      target.campaignId === account.campaignId &&
      target.campaign?.id === account.campaignId &&
      target.campaign.fulfilment === "BOOSTED" && target.campaign.archivedAt === null &&
      (metricPlatform === "FACEBOOK" || target.platform === metricPlatform) &&
      facebookCapable &&
      source.id === explicit.sourceAccountId && source.userId === account.userId &&
      source.platform === metricPlatform && source.provider === "POST_FOR_ME" &&
      !!source.providerAccountId && source.disconnectedAt === null && hasApiRail(source);
    return valid ? withAnalyticsLinkProof(source, {
        kind: "linked",
        id: explicit.id,
        targetAccountId: explicit.targetAccountId,
        sourceAccountId: explicit.sourceAccountId,
        metricPlatform: explicit.metricPlatform,
        updatedAt: explicit.updatedAt,
      }) : null;
  }
  // PFM's TikTok platformUserId is an app-scoped open id, while the public
  // resolver returns a secUid. Post overlap cannot prove full feed coverage.
  // Public Facebook Page/profile ids and PFM's platformUserId have no proven
  // shared namespace. Numeric equality is not identity evidence.
  if (metricPlatform === "TIKTOK" || metricPlatform === "FACEBOOK" || !nativeIdentity) return null;
  const candidates = await prisma.connectedAccount.findMany({
    where: {
      userId: account.userId,
      platform: metricPlatform,
      platformUserId: nativeIdentity,
      provider: "POST_FOR_ME",
      accessToken: { not: "" },
      disconnectedAt: null,
    },
    orderBy: { id: "asc" },
    take: 2,
  });
  const matches = candidates.filter(
    (candidate) =>
      candidate.userId === account.userId &&
      candidate.platform === metricPlatform &&
      candidate.provider === "POST_FOR_ME" &&
      hasApiRail(candidate) &&
      !candidate.disconnectedAt &&
      candidate.platformUserId === nativeIdentity,
  );
  return matches.length === 1 ? withAnalyticsLinkProof(matches[0], {
      kind: "absent",
      targetAccountId: account.id,
      sourceAccountId: matches[0].id,
      metricPlatform,
    }) : null;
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
          : platform === "TIKTOK"
            ? url.hostname === "tiktok.com" || url.hostname.endsWith(".tiktok.com")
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
  // Provider sync can take seconds. Re-read the authorization after it returns
  // so a revoke/remap/unboost during that work cannot reach persistence.
  // Older isolated mocks omit the new delegate; production Prisma always has it.
  if (prisma.analyticsAccountLink) {
    const current = await findPfmBoostedCounterpart(
      requested,
      source.platformUserId,
      metricPlatform,
    );
    if (!current || current.id !== source.id) return null;
  }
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
