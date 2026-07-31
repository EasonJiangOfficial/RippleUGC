/**
 * Brand dashboard — LATEST POSTS aggregation.
 *
 * Server-only: imports `prisma`, so this module must NEVER be pulled into a
 * client bundle — client components import the types from
 * `@/lib/community/dashboard-types`, never this module.
 *
 * Returns the brand's PlatformPosts newest-first (`postedAt` desc), NOT
 * de-duped per UnifiedVideo — by design: this feed shows posting ACTIVITY, so
 * a video cross-posted to IG + TikTok is TWO rows (one per platform copy).
 * The de-duped per-video ranking lives in the Top-Videos path
 * (`./content.ts`); don't "fix" the duplication here.
 *
 * Brand scope (#244 leak guard): identical to the Top-Videos queries — every
 * post is sourced ONLY from accounts on THIS brand's campaigns
 * (`connectedAccount.campaign.brandId === scopeBrandId`), so a creator shared
 * with another brand never exposes that brand's posts here.
 *
 * NOTE on marked-irrelevant (2026-07-30 correction: `markedIrrelevantAt`
 * DOES exist on `PlatformPost`, `prisma/schema.prisma:1704` — the "column
 * doesn't exist" premise below was stale/wrong): the exclusion is simply NOT
 * WIRED UP here yet — a separate, pre-existing gap from the Top-Videos path
 * (`./content.ts`), which does apply it. Add `markedIrrelevantAt: null` to
 * {@link latestPostsWhere} when this feed is meant to hide brand-marked-
 * irrelevant posts too.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { selfHealingThumbUrl } from "@/lib/inspiration/thumbnail-proxy";
import type {
  DashboardPlatform,
  LatestPost,
  LatestPostsPage,
} from "@/lib/community/dashboard-types";

/** Max posts returnable in one batch (DoS / payload cap). */
export const LATEST_POSTS_MAX_LIMIT = 48;
/** Default batch size — matches the reference card's "(10 total)" first page. */
export const LATEST_POSTS_DEFAULT_LIMIT = 10;

/**
 * Deterministic read order: newest `postedAt` first, `id` (PlatformPost PK,
 * globally unique) as the tiebreak so the order is TOTAL. Same discipline as
 * `TOP_VIDEOS_ORDER_BY` — equal-timestamp rows must sort identically on every
 * call or offset pagination ("View All" / "Show more") could skip/repeat a
 * row across batches.
 */
const LATEST_POSTS_ORDER_BY: Prisma.PlatformPostOrderByWithRelationInput[] = [
  { postedAt: "desc" },
  { id: "asc" },
];

/** Columns the Latest-Posts serializer needs — nothing more (lean payload). */
const LATEST_POSTS_SELECT = {
  id: true,
  platformPostId: true,
  permalinkUrl: true,
  platform: true,
  mediaUrl: true,
  caption: true,
  viewCount: true,
  likeCount: true,
  postedAt: true,
  connectedAccount: { select: { username: true } },
} satisfies Prisma.PlatformPostSelect;

/** Shape of one raw row returned by {@link LATEST_POSTS_SELECT}. */
type RawLatestPostRow = Prisma.PlatformPostGetPayload<{
  select: typeof LATEST_POSTS_SELECT;
}>;

/**
 * Serialize one raw PlatformPost row into the client {@link LatestPost} shape:
 * thumbnail wrapped with {@link proxiedThumbUrl} (the same self-heal byte
 * proxy the Top-Videos path uses), null counts coalesced to 0, `postedAt` as
 * an ISO string.
 */
function toLatestPost(p: RawLatestPostRow): LatestPost {
  return {
    postId: p.id,
    platformPostId: p.platformPostId,
    permalinkUrl: p.permalinkUrl ?? null,
    platform: p.platform as DashboardPlatform,
    username: p.connectedAccount.username ?? null,
    caption: p.caption,
    // Self-healing (re-fetches an expired IG/TikTok mediaUrl) — not the
    // byte-forward proxy, which can't re-sign and 410s into a broken icon.
    thumbnailUrl: selfHealingThumbUrl(p.id, "PLATFORM_POST", p.mediaUrl),
    views: p.viewCount ?? 0,
    likes: p.likeCount ?? 0,
    postedAt: (p.postedAt ?? new Date(0)).toISOString(),
  };
}

/** Inputs for {@link aggregateLatestPosts}. */
export interface LatestPostsQuery {
  /** 0-based offset into the newest-first list (the "View All" cursor). */
  offset?: number;
  /** Page size; clamped to `[1, LATEST_POSTS_MAX_LIMIT]`. */
  limit?: number;
}

/** The org-scoped PlatformPost filter shared by count + page reads. A set
 *  `scopeBrandId` pins reads to that brand's campaign accounts (#244); the
 *  community lens omits it (every member account, across all campaigns). */
function latestPostsWhere(
  memberIds: readonly string[],
  scopeBrandId?: string,
  accountWhere?: Prisma.ConnectedAccountWhereInput,
): Prisma.PlatformPostWhereInput {
  return {
    connectedAccount: {
      userId: { in: [...memberIds] },
      disconnectedAt: null,
      ...(scopeBrandId ? { campaign: { brandId: scopeBrandId } } : {}),
      ...(accountWhere ?? {}),
    },
  };
}

/**
 * Paginated latest posts for a brand — `postedAt` desc, raw rows (no de-dup).
 *
 * Because nothing is de-duped, pagination happens IN THE DATABASE
 * (`skip`/`take` under the deterministic {@link LATEST_POSTS_ORDER_BY}) —
 * unlike the Top-Videos path, which must load + de-dupe in memory before
 * slicing. `total` is the raw matching-row count (the "(N total)" header);
 * `nextOffset` is the cursor for the next batch (null when exhausted).
 */
export async function aggregateLatestPosts(
  memberIds: readonly string[],
  query: LatestPostsQuery,
  /** BRAND scope (#244) — omit for the community lens (all member accounts). */
  scopeBrandId?: string,
  /**
   * Extra `ConnectedAccount` predicate ANDed onto the account filter. The
   * CREATOR dashboard route (`/api/dashboard/latest-posts`) passes the
   * View-as tenant scope here (`connectedAccountScopeWhere`), mirroring how
   * the rest of `/api/dashboard` scopes under impersonation. Omitted
   * everywhere else → the query is byte-identical to before.
   */
  accountWhere?: Prisma.ConnectedAccountWhereInput,
): Promise<LatestPostsPage> {
  const offset = Math.max(0, Math.floor(query.offset ?? 0));
  const limit = Math.min(
    LATEST_POSTS_MAX_LIMIT,
    Math.max(1, Math.floor(query.limit ?? LATEST_POSTS_DEFAULT_LIMIT)),
  );

  if (memberIds.length === 0) {
    return { posts: [], nextOffset: null, total: 0 };
  }

  const where = latestPostsWhere(memberIds, scopeBrandId, accountWhere);
  const [total, rows] = await Promise.all([
    prisma.platformPost.count({ where }),
    prisma.platformPost.findMany({
      where,
      select: LATEST_POSTS_SELECT,
      orderBy: LATEST_POSTS_ORDER_BY,
      skip: offset,
      take: limit,
    }),
  ]);

  const posts = rows.map(toLatestPost);
  const nextOffset =
    offset + posts.length < total ? offset + posts.length : null;

  return { posts, nextOffset, total };
}
