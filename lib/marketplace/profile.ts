/**
 * Creator Marketplace — server-only profile builder + save logic.
 *
 * SERVER ONLY (imports prisma). EVERY non-hidden CREATOR has a public profile,
 * resolved by `User.marketplaceSlug` (a legacy listed-portfolio slug also still
 * resolves). The profile is auto-pulled LIVE from the creator's connected
 * accounts + posts (views, videos, followers, the all-time "viral" set, the
 * recent "trending" set) and the brands they've worked with (campaign linkage).
 * A creator WITH a listed portfolio layers their curated headline/bio/tags/
 * selection + generated-site link on top; a creator WITHOUT one gets a default
 * profile built entirely from that live data. The same data feeds the bespoke
 * generated portfolio site (on its next regeneration) — this module is the
 * single source.
 *
 * SECURITY: the public profile DTO is strictly public — it never reads or
 * echoes email, contactEmail, payout/payment data, OAuth tokens, or storage
 * paths. Campaign brands carry only the brand's name + (public) logo. Curated
 * ids are re-validated against the creator's OWN entities before use, so a
 * stale/tampered id can never surface another creator's content. Mutations
 * resolve the target portfolio from the session creatorId (no IDOR).
 */
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import {
  PortfolioFormSchema,
  type PortfolioFormValues,
} from "@/lib/portfolio/schema";
import { buildPlatformVideos } from "@/lib/community/dashboard/content";
import {
  marketplaceThumbUrl,
  proxiedThumbUrl,
} from "@/lib/inspiration/thumbnail-proxy";
import { buildProfileUrlMap } from "@/lib/account-profile-url";
import { getPublicUrl } from "@/lib/storage";
import { revalidatePath } from "next/cache";
import { getOrCreateMarketplaceSlug } from "./slug";
import { visibleText } from "./visible-text";
import {
  buildPublicAnalyticsForRange,
  type PublicAnalyticsPost,
  type PublicPortfolioCharts,
} from "./public-analytics";
import {
  hasSavedMarketplaceOverlay,
  normalizePortfolioDisplay,
  openDealToBrand,
  parseMarketplaceOverlay,
  resolveShowcaseDeals,
  type OpenUgcDeal,
  type OverlayShowcaseBrand,
  type PortfolioDisplay,
} from "./profile-display";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";
import { listNiches } from "@/lib/inspiration/niches";
import { hasNoViewReading } from "@/lib/format-views";
import { getPublicUrlSafe } from "@/lib/media/safe-url";
import type {
  CreatorProfileEditorData,
  CreatorProfileSettings,
  CreatorPublicProfile,
  MarketplaceAccount,
  MarketplaceBrand,
  MarketplacePlatform,
  MarketplacePlatformSplit,
  MarketplaceVideo,
} from "./types";

// ─── Caps ────────────────────────────────────────────────────────────────────

/** Featured videos shown on the public profile. */
const TOP_VIDEOS = 12;
/** Viral / top-performing videos shown on a DEFAULT (portfolio-less) profile. */
const VIRAL_VIDEOS = 8;
/** Recently-trending videos shown on every profile. */
const TRENDING_VIDEOS = 8;
/** Trailing window (days) that counts as "trending" — a recent post. */
const TRENDING_WINDOW_DAYS = 60;
/** Candidate videos offered to the creator in the editor's "pick work" pool —
 *  also the cap on the full-field display fetch (stats come from a separate
 *  uncapped light pass, so this never undercounts totals). */
const POOL_VIDEOS = 48;
/** Portfolio statuses whose generated site is live + linkable. */
const LIVE_STATUSES = new Set(["LIVE_TRIAL", "PAID"]);

const ZERO_SPLIT: MarketplacePlatformSplit = {
  INSTAGRAM: 0,
  TIKTOK: 0,
  YOUTUBE: 0,
  FACEBOOK: 0,
};

const KNOWN_PLATFORMS: ReadonlySet<string> = new Set([
  "INSTAGRAM",
  "TIKTOK",
  "YOUTUBE",
  "FACEBOOK",
]);

function isKnownPlatform(p: string): p is MarketplacePlatform {
  return KNOWN_PLATFORMS.has(p);
}

/**
 * Resolve a creator avatar to a SAFE public URL. `User.image` is dual-format:
 * a full https URL (Google OAuth `profile.picture`) or a Supabase storage path
 * (credential signups, e.g. "avatars/<id>/profile.jpg"). A raw storage path is
 * NOT a usable URL and would leak the bare key, so paths go through
 * `getPublicUrl` (the same public CDN URL the rest of the app serves avatars
 * from) and full URLs through the CDN proxy. Never returns the raw stored value.
 */
export function resolveAvatarUrl(image: string | null): string | null {
  const trimmed = image?.trim();
  if (!trimmed) return null;
  if (/^https?:\/\//i.test(trimmed)) return proxiedThumbUrl(trimmed);
  // getPublicUrlSafe, not getPublicUrl: this is called once PER CREATOR while
  // building the marketplace directory, so a single avatar stored as a bare
  // storage path that cannot be resolved used to throw out of the loop and
  // fail the ENTIRE listing. Same shape as the planner bug (e134a6b7).
  return getPublicUrlSafe(trimmed);
}

/**
 * Resolve a brand's stored logo (`User.brandLogo`) to a SAFE public URL — same
 * dual-format handling as {@link resolveAvatarUrl} (full https URL through the
 * CDN proxy, Supabase storage path through the public CDN URL). A durable PUBLIC
 * URL (not a short-lived signed one) is used deliberately: the marketplace
 * profile page is SSR + ISR, so a TTL'd signed URL would expire inside a cached
 * render. Never returns the raw stored key.
 */
function resolveBrandLogoUrl(logo: string | null): string | null {
  return resolveAvatarUrl(logo);
}

// ─── Internal row shapes (selected subsets — never the full models) ──────────

interface AccountRow {
  id: string;
  platform: string;
  username: string;
  platformUserId: string | null;
  displayName: string | null;
  profilePictureUrl: string | null;
  followersCount: number | null;
}

interface PostRow {
  id: string;
  platform: string;
  viewCount: number;
  likeCount: number;
  commentCount: number;
  mediaUrl: string | null;
  permalinkUrl: string | null;
  caption: string | null;
  postedAt: Date;
  unifiedVideoLink: { unifiedVideoId: string } | null;
}

/** Lightweight row for the UNCAPPED stats pass (sum views + dedupe count). */
interface StatsRow {
  platform: string;
  viewCount: number;
  likeCount: number;
  commentCount: number;
  viewsSyncedAt: Date | null;
  /** Campaign membership lives on ConnectedAccount, not PlatformPost. */
  connectedAccount: {
    campaignId: string | null;
    campaign: { name: string } | null;
  } | null;
  unifiedVideoLink: { unifiedVideoId: string } | null;
  postedAt: Date;
}

// ─── Queries ─────────────────────────────────────────────────────────────────

function loadAccounts(creatorId: string): Promise<AccountRow[]> {
  return prisma.connectedAccount.findMany({
    where: { userId: creatorId, disconnectedAt: null },
    select: {
      id: true,
      platform: true,
      username: true,
      platformUserId: true,
      displayName: true,
      profilePictureUrl: true,
      followersCount: true,
    },
  }) as unknown as Promise<AccountRow[]>;
}

/** Owned posts the creator actually posted. Display tiles still require a
 *  media URL (no thumbnail otherwise). Stats include synced posts without one. */
function ownedPostWhere(creatorId: string) {
  return {
    connectedAccount: { userId: creatorId, disconnectedAt: null },
    markedIrrelevantAt: null,
  } as const;
}

function displayPostWhere(creatorId: string) {
  return {
    ...ownedPostWhere(creatorId),
    mediaUrl: { not: null },
  } as const;
}

const DISPLAY_POST_SELECT = {
  id: true,
  platform: true,
  viewCount: true,
  likeCount: true,
  commentCount: true,
  mediaUrl: true,
  permalinkUrl: true,
  caption: true,
  postedAt: true,
  unifiedVideoLink: { select: { unifiedVideoId: true } },
} as const;

/** UNCAPPED light pass: every owned post's view + likes/comments + campaign
 *  membership (via the connected account) + dedupe key, for exact totalViews,
 *  campaignViews, engagementRate, and deduped videoCount. */
function loadStatsRows(creatorId: string): Promise<StatsRow[]> {
  return prisma.platformPost.findMany({
    where: ownedPostWhere(creatorId),
    select: {
      platform: true,
      viewCount: true,
      likeCount: true,
      commentCount: true,
      viewsSyncedAt: true,
      connectedAccount: {
        select: { campaignId: true, campaign: { select: { name: true } } },
      },
      unifiedVideoLink: { select: { unifiedVideoId: true } },
      postedAt: true,
    },
    orderBy: [{ postedAt: "desc" }],
  }) as unknown as Promise<StatsRow[]>;
}

/** Top-N owned posts with full display fields (default ordering + editor pool). */
function loadDisplayPosts(creatorId: string): Promise<PostRow[]> {
  return prisma.platformPost.findMany({
    where: displayPostWhere(creatorId),
    select: DISPLAY_POST_SELECT,
    orderBy: [{ viewCount: "desc" }, { postedAt: "desc" }, { id: "asc" }],
    take: POOL_VIDEOS,
  }) as unknown as Promise<PostRow[]>;
}

/** Fetch specific curated posts by id, STILL scoped to the creator's owned set
 *  — so a featured id outside the display cap is honored, and a foreign/tampered
 *  id contributes nothing. */
function loadPostsByIds(
  creatorId: string,
  ids: readonly string[],
): Promise<PostRow[]> {
  if (ids.length === 0) return Promise.resolve([]);
  return prisma.platformPost.findMany({
    where: { ...displayPostWhere(creatorId), id: { in: [...ids] } },
    select: DISPLAY_POST_SELECT,
  }) as unknown as Promise<PostRow[]>;
}

/**
 * RECENT top-performing owned posts: posts within the trending window
 * (`postedAt >= now - TRENDING_WINDOW_DAYS`) ordered by views desc. This is the
 * "trending" feed — DISTINCT from the all-time viral set, since the window
 * deliberately excludes older hits regardless of how many views they have.
 */
function loadTrendingPosts(
  creatorId: string,
  now: Date,
): Promise<PostRow[]> {
  const since = new Date(now.getTime() - TRENDING_WINDOW_DAYS * 24 * 60 * 60 * 1000);
  return prisma.platformPost.findMany({
    where: { ...displayPostWhere(creatorId), postedAt: { gte: since } },
    select: DISPLAY_POST_SELECT,
    orderBy: [{ viewCount: "desc" }, { postedAt: "desc" }, { id: "asc" }],
    take: TRENDING_VIDEOS,
  }) as unknown as Promise<PostRow[]>;
}

/** A brand account row (the public-safe subset — name + logo only). */
interface BrandRow {
  id: string;
  brandName: string | null;
  brandLogo: string | null;
  orgType: "BRAND" | "COMMUNITY" | string | null;
}

/**
 * UGC deals a creator has done, derived from LIVE campaign linkage:
 *   1. brand-sponsored campaigns the creator's connected accounts belong to
 *   2. explicit BrandMembership rows
 *   3. the creator's own active UGC deals (joined or created)
 * Deduped by brand account id when a brand exists, else by master/deal id.
 * Archived/left deals drop out because they are not in this query.
 */
async function loadCampaignAffiliations(creatorId: string): Promise<{
  brands: MarketplaceBrand[];
  communities: MarketplaceBrand[];
}> {
  const brandSelect = {
    select: { id: true, brandName: true, brandLogo: true, orgType: true },
  } as const;

  const [memberships, accounts, myDeals] = await Promise.all([
    prisma.brandMembership.findMany({
      where: { creatorId },
      select: { brand: brandSelect },
    }) as unknown as Promise<{ brand: BrandRow | null }[]>,
    prisma.connectedAccount.findMany({
      where: {
        userId: creatorId,
        disconnectedAt: null,
        campaign: { brandId: { not: null } },
      },
      select: { campaign: { select: { brand: brandSelect } } },
    }) as unknown as Promise<{ campaign: { brand: BrandRow | null } | null }[]>,
    prisma.campaign.findMany({
      where: { userId: creatorId, archivedAt: null },
      select: {
        id: true,
        name: true,
        logo: true,
        masterCampaignId: true,
        brand: brandSelect,
      },
    }) as unknown as Promise<
      {
        id: string;
        name: string;
        logo: string | null;
        masterCampaignId: string | null;
        brand: BrandRow | null;
      }[]
    >,
  ]);

  const brandSeen = new Map<string, MarketplaceBrand>();
  const communitySeen = new Map<string, MarketplaceBrand>();
  const addBrand = (brand: BrandRow | null): void => {
    if (!brand) return;
    const name = brand.brandName?.trim();
    if (!name) return;
    const item: MarketplaceBrand = {
      key: brand.id,
      name,
      logoUrl: resolveBrandLogoUrl(brand.brandLogo),
      websiteUrl: null,
    };
    if (brand.orgType === "COMMUNITY") {
      if (!communitySeen.has(brand.id)) communitySeen.set(brand.id, item);
    } else if (!brandSeen.has(brand.id)) {
      brandSeen.set(brand.id, item);
    }
  };
  for (const m of memberships) addBrand(m.brand);
  for (const a of accounts) addBrand(a.campaign?.brand ?? null);
  for (const deal of myDeals) {
    if (deal.brand) {
      addBrand(deal.brand);
      continue;
    }
    const name = deal.name.trim();
    if (!name) continue;
    const key = deal.masterCampaignId ?? deal.id;
    if (brandSeen.has(key) || communitySeen.has(key)) continue;
    brandSeen.set(key, {
      key,
      name,
      logoUrl: resolveBrandLogoUrl(deal.logo),
      websiteUrl: null,
    });
  }
  const byName = (a: MarketplaceBrand, b: MarketplaceBrand) =>
    a.name.localeCompare(b.name);
  return {
    brands: [...brandSeen.values()].sort(byName),
    communities: [...communitySeen.values()].sort(byName),
  };
}

/**
 * Open UGC Deal catalog lookup. Unknown keys are dropped. Name/logo come
 * from the joinable master, never from the client body.
 */
async function verifiedShowcaseBrands(
  submitted: readonly OverlayShowcaseBrand[],
): Promise<Map<string, OverlayShowcaseBrand>> {
  const out = new Map<string, OverlayShowcaseBrand>();
  if (submitted.length === 0) return out;
  const openIds: string[] = [];
  const brandIds: string[] = [];
  for (const b of submitted) {
    if (b.key.startsWith("open:")) {
      const id = b.key.slice("open:".length);
      if (id) openIds.push(id);
    } else {
      brandIds.push(b.key);
    }
  }
  const or: Array<{ id?: { in: string[] }; brandId?: { in: string[] } }> = [];
  if (openIds.length > 0) or.push({ id: { in: openIds } });
  if (brandIds.length > 0) or.push({ brandId: { in: brandIds } });
  if (or.length === 0) return out;

  const rows = await prisma.campaign.findMany({
    where: {
      archivedAt: null,
      isJoinable: true,
      OR: or,
    },
    select: {
      id: true,
      name: true,
      logo: true,
      brandId: true,
      isMaster: true,
      userId: true,
      brand: {
        select: {
          brandName: true,
          brandLogo: true,
          orgType: true,
        },
      },
    },
  });

  for (const row of rows) {
    const brandedMaster =
      row.isMaster || (row.brandId !== null && row.userId === row.brandId);
    if (!brandedMaster) continue;
    if (row.brand?.orgType === COMMUNITY_ORG_TYPE) continue;
    const deal: OpenUgcDeal = {
      id: row.id,
      name: row.name,
      color: "#3b82f6",
      logoUrl:
        resolveBrandLogoUrl(row.logo) ??
        resolveBrandLogoUrl(row.brand?.brandLogo ?? null),
      brandLabel: row.brand?.brandName ?? "Ripple UGC Deal",
      niche: null,
      brandId: row.brandId,
    };
    const brand = openDealToBrand(deal);
    out.set(brand.key, { ...brand, websiteUrl: null });
  }
  return out;
}

async function overlayWithVerifiedShowcase(
  overlay: ReturnType<typeof parseMarketplaceOverlay>,
): Promise<ReturnType<typeof parseMarketplaceOverlay>> {
  const verified = await verifiedShowcaseBrands(overlay.showcaseBrands);
  return {
    ...overlay,
    showcaseBrands: overlay.showcaseBrands
      .map((b) => verified.get(b.key))
      .filter((b): b is OverlayShowcaseBrand => Boolean(b)),
  };
}

// ─── Mappers ─────────────────────────────────────────────────────────────────

function toVideo(p: PostRow): MarketplaceVideo {
  return {
    postId: p.id,
    platform: isKnownPlatform(p.platform) ? p.platform : "INSTAGRAM",
    // Public self-heal (NOT the byte-forwarder): the profile page is
    // unauthenticated, so an expiring IG/TikTok mediaUrl would blank out. This
    // route recovers + durably mirrors it. See marketplaceThumbUrl.
    thumbnailUrl: marketplaceThumbUrl(p.id, p.mediaUrl),
    permalinkUrl: p.permalinkUrl,
    caption: p.caption,
    views: p.viewCount,
    likes: p.likeCount,
    comments: p.commentCount,
    postedAt: p.postedAt.toISOString(),
  };
}

/**
 * Collapse cross-platform copies of one clip (sharing a UnifiedVideo) down to a
 * single representative — the highest-view instance, carrying each count's
 * best-platform figure (max, never a sum) — so a grid never repeats
 * the same thumbnail. Standalone (unlinked) posts each stay distinct (keyed by
 * their own id). Input order is otherwise preserved (the caller already ranked
 * it), so the first-seen representative wins ties. Mirrors the de-dup the
 * community Top-Videos grid does.
 */
function dedupeVideoRows(rows: readonly PostRow[]): PostRow[] {
  const bestByKey = new Map<string, PostRow>();
  const order: string[] = [];
  for (const r of rows) {
    const key = r.unifiedVideoLink
      ? `uv::${r.unifiedVideoLink.unifiedVideoId}`
      : `post::${r.id}`;
    const prev = bestByKey.get(key);
    if (!prev) {
      bestByKey.set(key, r);
      order.push(key);
    } else {
      // Each count is its best platform, never the sum (owner 2026-11-03);
      // identity fields stay the most-viewed copy's.
      const best = r.viewCount > prev.viewCount ? r : prev;
      bestByKey.set(key, {
        ...best,
        likeCount: Math.max(prev.likeCount, r.likeCount),
        commentCount: Math.max(prev.commentCount, r.commentCount),
      });
    }
  }
  return order.map((k) => bestByKey.get(k)!);
}

function toAccount(
  a: AccountRow,
  profileUrl: string | null,
): MarketplaceAccount {
  return {
    id: a.id,
    platform: isKnownPlatform(a.platform) ? a.platform : "INSTAGRAM",
    username: a.username,
    displayName: a.displayName,
    profilePictureUrl: proxiedThumbUrl(a.profilePictureUrl),
    followers: a.followersCount ?? 0,
    profileUrl,
  };
}

// ─── Curation ordering ───────────────────────────────────────────────────────

/**
 * Order `items` by a curated id list: featured ids first (in their given order,
 * skipping ids the creator no longer owns), then the rest by the default order
 * already present in `items`. With no featured ids, returns the default order.
 */
function applyCuration<T>(
  items: readonly T[],
  keyOf: (item: T) => string,
  featuredIds: readonly string[],
): T[] {
  if (featuredIds.length === 0) return [...items];
  const byKey = new Map(items.map((it) => [keyOf(it), it]));
  const out: T[] = [];
  const used = new Set<string>();
  for (const id of featuredIds) {
    const hit = byKey.get(id);
    if (hit && !used.has(id)) {
      out.push(hit);
      used.add(id);
    }
  }
  for (const it of items) {
    if (!used.has(keyOf(it))) out.push(it);
  }
  return out;
}

// ─── Assembly ────────────────────────────────────────────────────────────────

interface AssembledPortfolio {
  id: string;
  slug: string;
  status: string;
  headline: string | null;
  marketplaceTags: string[];
  marketplaceListed: boolean;
  subdomain: string | null;
  customDomain: string | null;
  customDomainVerified: boolean;
  vercelDeploymentUrl: string | null;
  form: PortfolioFormValues;
}

function generatedSiteUrl(p: AssembledPortfolio): string | null {
  if (!LIVE_STATUSES.has(p.status)) return null;
  if (p.customDomain && p.customDomainVerified) return `https://${p.customDomain}`;
  if (p.subdomain) return `https://${p.subdomain}`;
  return p.vercelDeploymentUrl;
}

interface AssembleResult {
  profile: CreatorPublicProfile;
  pool: CreatorProfileEditorData["pool"];
}

/**
 * The live data shared by EVERY profile (portfolio-enriched or default): the
 * creator's connected accounts (+ resolved profile URLs), exact uncapped stats,
 * the all-time viral display set, the editor pool, the recent-trending set, and
 * the campaign-derived brands. Pure of any portfolio/curation concern, so both
 * the portfolio and default builders layer their own headline/bio/tags/curation
 * on top of one identical live pass.
 */
interface LiveProfileData {
  totalViews: number;
  campaignViews: number;
  engagementRate: number;
  videoCount: number;
  followers: number;
  followersByPlatform: MarketplacePlatformSplit;
  /** All accounts, sorted by followers desc, mapped to the public shape. */
  allAccounts: MarketplaceAccount[];
  /** The display set (viewCount-desc cap) as videos — the editor pool + viral base. */
  displayPosts: PostRow[];
  displayVideos: MarketplaceVideo[];
  /** Recently-trending videos (window-bounded, views-desc, deduped, capped). */
  trendingVideos: MarketplaceVideo[];
  /** Real brands from open campaigns / memberships (orgType BRAND). */
  campaignBrands: MarketplaceBrand[];
  /** Community orgs (orgType COMMUNITY). */
  campaignCommunities: MarketplaceBrand[];
  viewsSeries: { date: string; views: number }[];
  charts: PublicPortfolioCharts;
  analyticsPosts: PublicAnalyticsPost[];
}

async function buildLiveProfileData(
  creatorId: string,
  now: Date,
): Promise<LiveProfileData> {
  const [accounts, statsRows, displayPosts, trendingPosts, affiliations] =
    await Promise.all([
      loadAccounts(creatorId),
      loadStatsRows(creatorId),
      loadDisplayPosts(creatorId),
      loadTrendingPosts(creatorId, now),
      loadCampaignAffiliations(creatorId),
    ]);
  const campaignBrands = affiliations.brands;
  const campaignCommunities = affiliations.communities;

  // ── Analytics rows: EVERY stats row, with only the unknown field nulled.
  //    `hasNoViewReading` asks a question about VIEWS, so it may null a view
  //    count — it must never drop the whole row. `likeCount`/`commentCount`
  //    are synced independently of `viewsSyncedAt` and are real readings on a
  //    row whose views never landed. Built HERE, above the totals, because the
  //    totals now read their engagement numbers back out of it.
  const analyticsPosts: PublicAnalyticsPost[] = statsRows.map((r) => ({
    platform: r.platform,
    viewCount: hasNoViewReading(r) ? null : r.viewCount,
    likeCount: r.likeCount,
    commentCount: r.commentCount,
    postedAt: r.postedAt ? r.postedAt.toISOString() : null,
    unifiedVideoId: r.unifiedVideoLink?.unifiedVideoId ?? null,
    dealId: r.connectedAccount?.campaignId ?? null,
    dealName: r.connectedAccount?.campaign?.name ?? null,
  }));
  const allTime = buildPublicAnalyticsForRange(analyticsPosts, "all", { now });

  // ── Stats (exact — computed over the uncapped light pass, never the display
  //    cap, so totalViews + campaignViews + engagementRate + deduped
  //    videoCount are not undercounts) ──
  //
  // ONE SOURCE FOR ENGAGEMENT. The "Engagement" KPI tile (its rate) and the
  // "Engagement" chart card (its "N likes · M comments" subtitle) render one
  // above the other on /portfolio/[slug]. They used to be two independent sums
  // over the SAME rows under two DIFFERENT inclusion rules: this loop dropped
  // whole rows on `hasNoViewReading`, `buildPublicPortfolioCharts` dropped
  // none. Measured on production 2026-08-25 that discarded 3968 likes and 705
  // comments across 1927 rows, and put two disagreeing engagement totals on one
  // public sales document (worst portfolio: subtitle "38384 likes · 2946
  // comments", tile rate computed from 36769 interactions → 3.94% instead of
  // 4.43%). The rate is now DERIVED from the chart totals, so the two numbers
  // cannot diverge again.
  //
  // The view sums keep the skip: a never-measured row must not assert 0 views.
  let totalViews = 0;
  let campaignViews = 0;
  for (const r of statsRows) {
    if (hasNoViewReading(r)) continue;
    totalViews += r.viewCount;
    if (r.connectedAccount?.campaignId) campaignViews += r.viewCount;
  }
  const likes = allTime.charts.totalLikes;
  const comments = allTime.charts.totalComments;
  const engagementRate = totalViews === 0 ? 0 : (likes + comments) / totalViews;

  const { totalVideosDeduped: videoCount } = buildPlatformVideos(
    statsRows.map((r) => ({
      platform: r.platform as never,
      unifiedVideoId: r.unifiedVideoLink?.unifiedVideoId ?? null,
    })),
  );

  const followersByPlatform: MarketplacePlatformSplit = { ...ZERO_SPLIT };
  let followers = 0;
  for (const a of accounts) {
    const n = a.followersCount ?? 0;
    followers += n;
    if (isKnownPlatform(a.platform)) followersByPlatform[a.platform] += n;
  }

  // ── Accounts (followers desc) ──
  const profileUrlMap = await buildProfileUrlMap(
    accounts.map((a) => ({
      id: a.id,
      platform: a.platform,
      username: a.username,
      platformUserId: a.platformUserId,
    })),
  );
  const accountsByFollowers = [...accounts].sort(
    (a, b) => (b.followersCount ?? 0) - (a.followersCount ?? 0),
  );
  const allAccounts = accountsByFollowers.map((a) =>
    toAccount(a, profileUrlMap.get(a.id) ?? null),
  );

  // ── Trending ── window-bounded, already views-desc from the query; dedupe
  // cross-posts so a clip shown on three platforms occupies one tile, then cap.
  const trendingVideos = dedupeVideoRows(trendingPosts)
    .slice(0, TRENDING_VIDEOS)
    .map(toVideo);

  return {
    totalViews,
    campaignViews,
    engagementRate,
    videoCount,
    followers,
    followersByPlatform,
    allAccounts,
    displayPosts,
    displayVideos: displayPosts.map(toVideo),
    trendingVideos,
    campaignBrands,
    campaignCommunities,
    analyticsPosts,
    viewsSeries: allTime.viewsSeries,
    charts: allTime.charts,
  };
}

function overlayDisplay(
  formDisplay: unknown,
  rawOverlay: unknown,
): PortfolioDisplay {
  if (hasSavedMarketplaceOverlay(rawOverlay)) {
    return parseMarketplaceOverlay(rawOverlay).display;
  }
  return normalizePortfolioDisplay(formDisplay);
}

/**
 * Core builder: given a creator + their portfolio, assemble the resolved public
 * profile (and, for the editor, the full candidate pools). Public-safe.
 */
async function assemble(
  creatorId: string,
  portfolio: AssembledPortfolio,
  creatorName: string | null,
  creatorImage: string | null,
  now: Date = new Date(),
): Promise<AssembleResult> {
  const curation = portfolio.form.profileCuration;
  const featuredPostIds = curation?.featuredPostIds ?? [];

  const live = await buildLiveProfileData(creatorId, now);

  // ── Accounts (curated) ──
  const topAccounts = applyCuration(
    live.allAccounts,
    (a) => a.id,
    curation?.featuredAccountIds ?? [],
  );

  // ── Videos ── default order is viewCount desc (display cap). Honor any
  // featured post that falls OUTSIDE that cap by fetching it within the owned
  // scope, so curation is never silently dropped. The editor pool stays the
  // display set (the candidate list the creator picks from).
  const displayIds = new Set(live.displayPosts.map((p) => p.id));
  const missingFeatured = featuredPostIds.filter((id) => !displayIds.has(id));
  const extraVideos = (await loadPostsByIds(creatorId, missingFeatured)).map(
    toVideo,
  );
  const topVideos = applyCuration(
    [...live.displayVideos, ...extraVideos],
    (v) => v.postId,
    featuredPostIds,
  ).slice(0, TOP_VIDEOS);

  // Live memberships are the source of truth. Form-saved brands do not keep
  // a left/deleted deal on the public slider. Overlay hide + catalog extras
  // are applied at the public/editor call sites via resolveShowcaseDeals.
  const communityKeys = new Set(live.campaignCommunities.map((c) => c.key));
  const communityNames = new Set(
    live.campaignCommunities.map((c) => c.name.trim().toLowerCase()),
  );
  const brands = live.campaignBrands.filter(
    (b) =>
      !communityKeys.has(b.key) &&
      !communityNames.has(b.name.trim().toLowerCase()),
  );
  const niches = (portfolio.form.niches ?? [])
    .map((n) => n.trim())
    .filter(Boolean);

  const profile: CreatorPublicProfile = {
    slug: portfolio.slug,
    displayName: portfolio.form.displayName || creatorName || portfolio.slug,
    headline: visibleText(portfolio.headline ?? portfolio.form.tagline ?? null),
    bio: visibleText(portfolio.form.bio ?? null),
    location: visibleText(portfolio.form.location ?? null),
    avatarUrl: resolveAvatarUrl(creatorImage),
    tags:
      portfolio.marketplaceTags.length > 0
        ? portfolio.marketplaceTags
        : niches,
    totalViews: live.totalViews,
    campaignViews: live.campaignViews,
    engagementRate: live.engagementRate,
    videoCount: live.videoCount,
    followers: live.followers,
    followersByPlatform: live.followersByPlatform,
    topVideos,
    trendingVideos: live.trendingVideos,
    topAccounts: topAccounts.slice(0, TOP_VIDEOS),
    brands,
    communities: live.campaignCommunities,
    niches,
    viewsSeries: live.viewsSeries,
    platformViews: live.charts.platformViews,
    platformVideos: live.charts.platformVideos,
    viewDistribution: live.charts.viewDistribution,
    dealViews: live.charts.dealViews,
    engagementSeries: live.charts.engagementSeries,
    totalLikes: live.charts.totalLikes,
    totalComments: live.charts.totalComments,
    publicEmail: visibleText(portfolio.form.contactEmail ?? null),
    display: normalizePortfolioDisplay(portfolio.form.profileDisplay),
    analyticsPosts: live.analyticsPosts,
    generatedSiteUrl: generatedSiteUrl(portfolio),
    acceptsInquiries: true,
  };

  const pool: CreatorProfileEditorData["pool"] = {
    videos: live.displayVideos,
    accounts: live.allAccounts,
    brands: live.campaignBrands,
  };

  return { profile, pool };
}

/**
 * Default builder for a creator with NO listed portfolio. The profile is pulled
 * from live data plus User.creatorHeadline / User.creatorBio when set. Viral =
 * the all-time top display set (capped), trending = the recent top set, brands =
 * the campaign brands. Public-safe by construction.
 */
async function assembleDefault(
  creatorId: string,
  slug: string,
  creatorName: string | null,
  creatorImage: string | null,
  now: Date = new Date(),
  about: { headline: string | null; bio: string | null } = {
    headline: null,
    bio: null,
  },
  overlayRaw: unknown = null,
): Promise<CreatorPublicProfile> {
  const live = await buildLiveProfileData(creatorId, now);
  const overlay = parseMarketplaceOverlay(overlayRaw);
  return {
    slug,
    displayName: creatorName?.trim() || slug,
    headline: visibleText(about.headline),
    bio: visibleText(about.bio),
    location: null,
    avatarUrl: resolveAvatarUrl(creatorImage),
    tags: [],
    totalViews: live.totalViews,
    campaignViews: live.campaignViews,
    engagementRate: live.engagementRate,
    videoCount: live.videoCount,
    followers: live.followers,
    followersByPlatform: live.followersByPlatform,
    // Viral = all-time top, deduped + capped (the display set is already
    // views-desc); the editor's curation doesn't exist on a portfolio-less profile.
    topVideos: dedupeVideoRows(live.displayPosts).slice(0, VIRAL_VIDEOS).map(toVideo),
    trendingVideos: live.trendingVideos,
    topAccounts: live.allAccounts.slice(0, TOP_VIDEOS),
    brands: live.campaignBrands,
    communities: live.campaignCommunities,
    niches: overlay.niches,
    viewsSeries: live.viewsSeries,
    platformViews: live.charts.platformViews,
    platformVideos: live.charts.platformVideos,
    viewDistribution: live.charts.viewDistribution,
    dealViews: live.charts.dealViews,
    engagementSeries: live.charts.engagementSeries,
    totalLikes: live.charts.totalLikes,
    totalComments: live.charts.totalComments,
    publicEmail: visibleText(overlay.publicEmail),
    display: overlay.display,
    analyticsPosts: live.analyticsPosts,
    generatedSiteUrl: null,
    acceptsInquiries: false,
  };
}

// ─── Portfolio loading ───────────────────────────────────────────────────────

const PORTFOLIO_SELECT = {
  id: true,
  slug: true,
  status: true,
  headline: true,
  marketplaceTags: true,
  marketplaceListed: true,
  subdomain: true,
  customDomain: true,
  customDomainVerified: true,
  vercelDeploymentUrl: true,
  formData: true,
} as const;

function toAssembled(row: {
  id: string;
  slug: string;
  status: string;
  headline: string | null;
  marketplaceTags: string[];
  marketplaceListed: boolean;
  subdomain: string | null;
  customDomain: string | null;
  customDomainVerified: boolean;
  vercelDeploymentUrl: string | null;
  formData: unknown;
}): AssembledPortfolio | null {
  const parsed = PortfolioFormSchema.safeParse(row.formData);
  if (!parsed.success) return null;
  return {
    id: row.id,
    slug: row.slug,
    status: row.status,
    headline: row.headline,
    marketplaceTags: row.marketplaceTags,
    marketplaceListed: row.marketplaceListed,
    subdomain: row.subdomain,
    customDomain: row.customDomain,
    customDomainVerified: row.customDomainVerified,
    vercelDeploymentUrl: row.vercelDeploymentUrl,
    form: parsed.data,
  };
}

/** A resolved creator (identity) + their best portfolio (or null) to build from. */
interface ResolvedCreator {
  userId: string;
  name: string | null;
  image: string | null;
  /** The slug the public profile is keyed on (the creator's marketplaceSlug
   *  when resolved that way, else the matched listed portfolio slug). */
  slug: string;
  /** Persisted User.marketplaceSlug, or null when the creator still lacks one. */
  marketplaceSlug: string | null;
  creatorHeadline: string | null;
  creatorBio: string | null;
  /** Overlay for niches / publicEmail / display when no Portfolio row. */
  marketplaceProfile: unknown;
  /** The creator's LISTED (or most-recent non-deleted) portfolio, or null. */
  portfolio: AssembledPortfolio | null;
}

/** The creator's listed (else most-recent non-deleted) portfolio, parsed, or null. */
async function loadCreatorPortfolio(
  userId: string,
): Promise<AssembledPortfolio | null> {
  const row = await prisma.portfolio.findFirst({
    where: { userId, status: { not: "DELETED" } },
    orderBy: [{ marketplaceListed: "desc" }, { createdAt: "desc" }],
    select: PORTFOLIO_SELECT,
  });
  if (!row) return null;
  return toAssembled(row);
}

/**
 * Resolve `slug` to a publicly-visible creator. Resolution order:
 *
 *  1. By `User.marketplaceSlug` — the canonical public identifier (Phase A).
 *     The creator must be `role = CREATOR` and NOT `marketplaceHidden`. This is
 *     why EVERY creator (portfolio or not) gets a profile.
 *  2. Fall back to a LISTED `Portfolio.slug` match (legacy /creators/[portfolioSlug]
 *     links). The portfolio's owner must STILL be a non-hidden creator, so an
 *     opted-out creator's old portfolio link 404s the same as their slug page.
 *
 * Returns null when neither resolves (missing / hidden / not a creator).
 */
async function resolveCreatorBySlug(
  slug: string,
): Promise<ResolvedCreator | null> {
  // (1) marketplaceSlug — every non-hidden creator, portfolio or not.
  const user = await prisma.user.findFirst({
    where: { marketplaceSlug: slug, role: "CREATOR", marketplaceHidden: false },
    select: {
      id: true,
      name: true,
      image: true,
      marketplaceSlug: true,
      creatorHeadline: true,
      creatorBio: true,
      marketplaceProfile: true,
    },
  });
  if (user) {
    return {
      userId: user.id,
      name: user.name,
      image: user.image,
      slug,
      marketplaceSlug: user.marketplaceSlug,
      creatorHeadline: user.creatorHeadline,
      creatorBio: user.creatorBio,
      marketplaceProfile: user.marketplaceProfile,
      portfolio: await loadCreatorPortfolio(user.id),
    };
  }

  // (2) Legacy listed-portfolio-slug fallback. Re-guard the owner is a
  // non-hidden creator (defense-in-depth — an opted-out creator must 404).
  const row = await prisma.portfolio.findFirst({
    where: {
      slug,
      marketplaceListed: true,
      status: { not: "DELETED" },
      user: { is: { role: "CREATOR", marketplaceHidden: false } },
    },
    select: {
      ...PORTFOLIO_SELECT,
      userId: true,
      user: {
        select: {
          name: true,
          image: true,
          marketplaceSlug: true,
          creatorHeadline: true,
          creatorBio: true,
          marketplaceProfile: true,
        },
      },
    },
  });
  if (!row || !row.userId) return null;
  return {
    userId: row.userId,
    name: row.user?.name ?? null,
    image: row.user?.image ?? null,
    slug: row.slug,
    marketplaceSlug: row.user?.marketplaceSlug ?? null,
    creatorHeadline: row.user?.creatorHeadline ?? null,
    creatorBio: row.user?.creatorBio ?? null,
    marketplaceProfile: row.user?.marketplaceProfile ?? null,
    portfolio: toAssembled(row),
  };
}

/**
 * The PUBLIC profile for a creator, resolved by slug (see
 * {@link resolveCreatorBySlug}). EVERY non-hidden creator gets a profile:
 *  - WITH a listed portfolio → the portfolio-enriched profile (headline/bio/
 *    tags/curation/generated-site link) PLUS the trending split + campaign brands.
 *  - WITHOUT one → a DEFAULT profile built entirely from live data (viral +
 *    trending + campaign brands; null headline/bio, empty tags).
 * Returns null when the slug doesn't resolve, the creator is hidden, or isn't a
 * creator. Powers /portfolio/[slug] + its generateMetadata. Public-safe.
 */
export async function getPublicCreatorProfile(
  slug: string,
): Promise<CreatorPublicProfile | null> {
  const resolved = await resolveCreatorBySlug(slug);
  if (!resolved) return null;

  let publicSlug = resolved.marketplaceSlug ?? resolved.slug;
  if (!resolved.marketplaceSlug) {
    publicSlug =
      (await getOrCreateMarketplaceSlug(resolved.userId)) ?? publicSlug;
  }

  if (resolved.portfolio) {
    const { profile } = await assemble(
      resolved.userId,
      resolved.portfolio,
      resolved.name,
      resolved.image,
    );
    // Pin the public slug to the marketplace slug (share link), minting one
    // lazily when a legacy portfolio-slug resolution still lacks one.
    // Settings overlay is the save target. Prefer it once the creator has
    // saved, so a stale Portfolio form cannot wipe email or niches.
    const overlay = await overlayWithVerifiedShowcase(
      parseMarketplaceOverlay(resolved.marketplaceProfile),
    );
    const saved = hasSavedMarketplaceOverlay(resolved.marketplaceProfile);
    return {
      ...profile,
      slug: publicSlug,
      publicEmail: saved
        ? overlay.publicEmail
        : (profile.publicEmail ?? overlay.publicEmail),
      niches: saved
        ? overlay.niches
        : (profile.niches.length > 0 ? profile.niches : overlay.niches),
      brands: resolveShowcaseDeals(profile.brands, overlay),
      display: overlayDisplay(
        resolved.portfolio.form.profileDisplay,
        resolved.marketplaceProfile,
      ),
    };
  }

  const assembledDefault = await assembleDefault(
    resolved.userId,
    publicSlug,
    resolved.name,
    resolved.image,
    new Date(),
    {
      headline: resolved.creatorHeadline,
      bio: resolved.creatorBio,
    },
    resolved.marketplaceProfile,
  );
  return {
    ...assembledDefault,
    brands: resolveShowcaseDeals(
      assembledDefault.brands,
      await overlayWithVerifiedShowcase(
        parseMarketplaceOverlay(resolved.marketplaceProfile),
      ),
    ),
  };
}

// ─── Settings ────────────────────────────────────────────────────────────────

function toSettings(
  p: AssembledPortfolio,
  hidden: boolean,
  overlayRaw: unknown = null,
): CreatorProfileSettings {
  const c = p.form.profileCuration;
  const overlay = parseMarketplaceOverlay(overlayRaw);
  const formEmail = visibleText(p.form.contactEmail ?? null);
  const formNiches = (p.form.niches ?? []).map((n) => n.trim()).filter(Boolean);
  const saved = hasSavedMarketplaceOverlay(overlayRaw);
  return {
    hidden,
    listed: p.marketplaceListed,
    tags: p.marketplaceTags,
    headline: p.headline,
    displayName: p.form.displayName,
    bio: p.form.bio ?? null,
    tagline: p.form.tagline ?? null,
    niches: saved ? overlay.niches : (formNiches.length > 0 ? formNiches : overlay.niches),
    publicEmail: saved ? overlay.publicEmail : (formEmail ?? overlay.publicEmail),
    display: overlayDisplay(p.form.profileDisplay, overlayRaw),
    curation: {
      featuredPostIds: c?.featuredPostIds ?? [],
      featuredAccountIds: c?.featuredAccountIds ?? [],
      featuredBrandIds: c?.featuredBrandIds ?? [],
      hiddenBrandIds: overlay.hiddenBrandIds,
      showcaseBrands: overlay.showcaseBrands,
    },
  };
}

/** The session creator's identity + opt-out state (always loaded — the editor
 *  works with OR without a portfolio, so this is the canonical source for the
 *  Hide toggle, the preview avatar/name, and the default preview slug). */
const EDITOR_USER_SELECT = {
  name: true,
  image: true,
  marketplaceHidden: true,
  marketplaceSlug: true,
  creatorHeadline: true,
  creatorBio: true,
  marketplaceProfile: true,
} as const;

/**
 * The creator's OWN editable profile (GET /api/portfolio/profile).
 *
 * EVERY creator gets an editable payload — they are in the all-creators
 * marketplace whether or not they have a portfolio:
 *  - WITH a portfolio → full settings (basics + listing + curation) + the
 *    portfolio-enriched preview + the curation pools.
 *  - WITHOUT one → hasPortfolio:false + empty portfolio fields, BUT still their
 *    real `hidden` opt-out state + a DEFAULT live preview, so the Hide toggle
 *    and preview always render.
 *
 * The `hidden` flag is read from User.marketplaceHidden (the only visibility
 * control). Session-scoped to creatorId (no IDOR).
 */
export async function getCreatorProfileEditorData(
  creatorId: string,
): Promise<CreatorProfileEditorData> {
  const [user, row] = await Promise.all([
    prisma.user.findUnique({
      where: { id: creatorId },
      select: EDITOR_USER_SELECT,
    }),
    prisma.portfolio.findFirst({
      where: { userId: creatorId, status: { not: "DELETED" } },
      orderBy: [{ marketplaceListed: "desc" }, { createdAt: "desc" }],
      select: PORTFOLIO_SELECT,
    }),
  ]);

  const hidden = user?.marketplaceHidden ?? false;
  const name = user?.name ?? null;
  const image = user?.image ?? null;
  let slug = user?.marketplaceSlug ?? null;
  if (!slug) slug = await getOrCreateMarketplaceSlug(creatorId);

  const assembled = row ? toAssembled(row) : null;

  // No usable portfolio → still a first-class marketplace member. Build a
  // DEFAULT preview from live data so the Hide toggle + preview render; the
  // portfolio-only fields stay empty.
  if (!assembled) {
    const overlay = await overlayWithVerifiedShowcase(
      parseMarketplaceOverlay(user?.marketplaceProfile),
    );
    const preview = await assembleDefault(
      creatorId,
      slug ?? "",
      name,
      image,
      new Date(),
      {
        headline: user?.creatorHeadline ?? null,
        bio: user?.creatorBio ?? null,
      },
      user?.marketplaceProfile,
    );
    return {
      hasPortfolio: false,
      slug,
      status: null,
      settings: {
        hidden,
        listed: false,
        tags: [],
        headline: user?.creatorHeadline ?? null,
        displayName: name ?? "",
        bio: user?.creatorBio ?? null,
        tagline: null,
        niches: overlay.niches,
        publicEmail: overlay.publicEmail,
        display: overlay.display,
        curation: {
          featuredPostIds: [],
          featuredAccountIds: [],
          featuredBrandIds: overlay.featuredBrandIds,
          hiddenBrandIds: overlay.hiddenBrandIds,
          showcaseBrands: overlay.showcaseBrands,
        },
      },
      preview: {
        ...preview,
        brands: resolveShowcaseDeals(preview.brands, overlay),
      },
      pool: { videos: [], accounts: [], brands: preview.brands },
      suggestedNiches: await loadSuggestedNicheNames(),
    };
  }

  const { profile, pool } = await assemble(creatorId, assembled, name, image);
  const overlay = await overlayWithVerifiedShowcase(
    parseMarketplaceOverlay(user?.marketplaceProfile),
  );
  const settings = toSettings(assembled, hidden, user?.marketplaceProfile);
  settings.curation.showcaseBrands = overlay.showcaseBrands;
  return {
    hasPortfolio: true,
    slug: slug ?? assembled.slug,
    status: assembled.status,
    settings,
    preview: {
      ...profile,
      brands: resolveShowcaseDeals(profile.brands, overlay),
    },
    pool,
    suggestedNiches: await loadSuggestedNicheNames(),
  };
}

async function loadSuggestedNicheNames(): Promise<string[]> {
  try {
    const rows = await listNiches();
    return rows.map((n) => n.name).filter(Boolean);
  } catch {
    return [];
  }
}

// ─── Save ────────────────────────────────────────────────────────────────────

const TAG_MAX = 10;
/** User.creatorBio is VarChar(1000). Reject over-limit; never silent-slice. */
export const CREATOR_BIO_MAX = 1000;

/** Input contract for PUT /api/portfolio/profile. */
export const savePortfolioProfileSchema = z.object({
  /** marketplaceHidden — the opt-OUT. true = hide me from the marketplace. */
  hidden: z.boolean(),
  /** Legacy listing flag — only meaningful when a portfolio exists (it ENRICHES
   *  the profile); no longer gates marketplace presence. */
  listed: z.boolean().default(false),
  tags: z.array(z.string().trim().min(1).max(48)).max(TAG_MAX).default([]),
  headline: z.string().trim().max(160).nullable().default(null),
  displayName: z.string().trim().min(1, "Name is required").max(80),
  bio: z.string().trim().max(CREATOR_BIO_MAX).nullable().default(null),
  tagline: z.string().trim().max(160).nullable().default(null),
  niches: z.array(z.string().trim().min(1).max(48)).max(8).default([]),
  publicEmail: z.preprocess(
    (v) => (typeof v === "string" && !v.trim() ? null : v),
    z.string().trim().email().max(254).nullable().optional().default(null),
  ),
  display: z
    .object({
      stats: z.record(z.boolean()).optional(),
      charts: z.record(z.boolean()).optional(),
    })
    .optional(),
  curation: z
    .object({
      featuredPostIds: z.array(z.string().min(1).max(64)).max(12).default([]),
      featuredAccountIds: z.array(z.string().min(1).max(64)).max(8).default([]),
      featuredBrandIds: z.array(z.string().min(1).max(120)).max(30).default([]),
      hiddenBrandIds: z.array(z.string().min(1).max(120)).max(30).default([]),
      showcaseBrands: z
        .array(
          z.object({
            key: z.string().trim().min(1).max(120),
            name: z.string().trim().min(1).max(80),
            logoUrl: z.preprocess(
              (v) => (typeof v === "string" && v.trim() ? v.trim() : null),
              z.string().max(2000).nullable(),
            ),
            websiteUrl: z.preprocess(
              (v) => (typeof v === "string" && v.trim() ? v.trim() : null),
              z.string().max(2000).nullable(),
            ),
          }),
        )
        .max(30)
        .default([]),
    })
    .default({
      featuredPostIds: [],
      featuredAccountIds: [],
      featuredBrandIds: [],
      hiddenBrandIds: [],
      showcaseBrands: [],
    }),
});
export type SavePortfolioProfileInput = z.infer<typeof savePortfolioProfileSchema>;

export type SaveResult =
  | { ok: true; data: CreatorProfileEditorData }
  | { ok: false; status: number; error: string; reasons?: string[] };

/** Lower-case + de-dupe + cap marketplace tags. */
function normalizeTags(tags: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of tags) {
    const k = t.trim().toLowerCase();
    if (k && !seen.has(k)) {
      seen.add(k);
      out.push(k);
    }
  }
  return out.slice(0, TAG_MAX);
}

/**
 * Persist a creator's marketplace profile edits. Resolves everything from the
 * SESSION creatorId (no IDOR).
 *
 * The `hidden` opt-out, `User.name`, `User.creatorHeadline`, and
 * `User.creatorBio` ALWAYS persist — they do not require a Portfolio row.
 * When the creator HAS a portfolio, tags/headline/curation are also saved
 * onto that row.
 *
 * Does NOT trigger a site regeneration — the public profile reads live; the
 * generated static site picks up the new curation on its next regen.
 */
export async function savePortfolioProfile(
  creatorId: string,
  input: SavePortfolioProfileInput,
): Promise<SaveResult> {
  const row = await prisma.portfolio.findFirst({
    where: { userId: creatorId, status: { not: "DELETED" } },
    orderBy: [{ marketplaceListed: "desc" }, { createdAt: "desc" }],
    select: PORTFOLIO_SELECT,
  });
  const assembled = row ? toAssembled(row) : null;

  // A row that exists but fails to parse is a real data error — surface it
  // rather than silently dropping the creator's portfolio edits. (A creator
  // with NO portfolio row at all is fine — they just save the hide flag.)
  if (row && !assembled)
    return { ok: false, status: 409, error: "Portfolio data is invalid." };

  const catalog = await verifiedShowcaseBrands(input.curation.showcaseBrands);
  const submittedKeys = [
    ...new Set(input.curation.showcaseBrands.map((b) => b.key)),
  ];
  if (submittedKeys.some((key) => !catalog.has(key))) {
    return { ok: false, status: 400, error: "Unknown UGC Deal." };
  }
  const showcaseBrands = submittedKeys.map((key) => catalog.get(key)!);

  // Always persist visibility, name, headline, bio, and the marketplace
  // overlay (niches / publicEmail / display). Those fields must save even
  // when the creator has no Portfolio row — otherwise Connect with me
  // never appears on the public page.
  const marketplaceProfile = {
    niches: input.niches,
    publicEmail: input.publicEmail,
    display: normalizePortfolioDisplay(input.display),
    featuredBrandIds: input.curation.featuredBrandIds,
    hiddenBrandIds: input.curation.hiddenBrandIds,
    showcaseBrands,
  };
  const userData = {
    marketplaceHidden: input.hidden,
    name: input.displayName,
    creatorHeadline: input.headline,
    creatorBio: input.bio,
    marketplaceProfile: marketplaceProfile as object,
  };

  // When a portfolio exists, User + Portfolio must land in ONE transaction so
  // a failed tags/listing write cannot leave visibility/name/bio/overlay saved.
  if (assembled) {
    const nextForm: PortfolioFormValues = {
      ...assembled.form,
      displayName: input.displayName,
      bio: input.bio ?? undefined,
      tagline: input.tagline ?? undefined,
      niches: input.niches,
      contactEmail: input.publicEmail ?? undefined,
      profileDisplay: marketplaceProfile.display,
      profileCuration: {
        featuredPostIds: input.curation.featuredPostIds,
        featuredAccountIds: input.curation.featuredAccountIds,
        featuredBrandIds: input.curation.featuredBrandIds,
      },
    };

    await prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: creatorId },
        data: userData,
      });
      if (input.listed) {
        await tx.portfolio.updateMany({
          where: { userId: creatorId, id: { not: assembled.id }, marketplaceListed: true },
          data: { marketplaceListed: false },
        });
      }
      await tx.portfolio.update({
        where: { id: assembled.id },
        data: {
          marketplaceListed: input.listed,
          marketplaceTags: normalizeTags(input.tags),
          headline: input.headline,
          formData: nextForm as unknown as object,
          briefVersion: { increment: 1 },
        },
      });
    });
  } else {
    await prisma.user.update({
      where: { id: creatorId },
      data: userData,
    });
  }

  const data = await getCreatorProfileEditorData(creatorId);
  // Echo the write onto the editor payload. GET can still see a stale
  // Portfolio form or a User row that has not re-read marketplaceProfile;
  // hydrate must not wipe the fields the creator just saved.
  const display = normalizePortfolioDisplay(input.display);
  data.settings.niches = input.niches;
  data.settings.publicEmail = input.publicEmail ?? null;
  data.settings.display = display;
  data.settings.curation = {
    ...data.settings.curation,
    featuredBrandIds: input.curation.featuredBrandIds,
    hiddenBrandIds: input.curation.hiddenBrandIds,
    showcaseBrands,
  };
  if (data.preview) {
    data.preview.niches = input.niches;
    data.preview.publicEmail = input.publicEmail ?? null;
    data.preview.display = display;
    data.preview.brands = resolveShowcaseDeals(data.pool.brands, {
      ...input.curation,
      showcaseBrands,
    });
  }
  if (data.slug) revalidatePath(`/portfolio/${data.slug}`);
  return { ok: true, data };
}
