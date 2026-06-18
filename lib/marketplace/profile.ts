/**
 * Creator Marketplace — server-only profile builder + save logic.
 *
 * SERVER ONLY (imports prisma). The "profile == portfolio" model: one creator
 * profile is auto-pulled LIVE from the creator's connected accounts + posts
 * (views, videos, followers), curated by their hand-picked selection, and keyed
 * on their listed portfolio's `slug`. The same data feeds the bespoke generated
 * portfolio site (on its next regeneration) — this module is the single source.
 *
 * SECURITY: `assemblePublicProfile` returns a strictly public DTO — it never
 * reads or echoes email, contactEmail, payout/payment data, OAuth tokens, or
 * storage paths. Curated ids are re-validated against the creator's OWN entities
 * before use, so a stale/tampered id can never surface another creator's
 * content. Mutations resolve the target portfolio from the session creatorId
 * (no IDOR).
 */
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import {
  PortfolioFormSchema,
  type PortfolioFormValues,
} from "@/lib/portfolio/schema";
import { buildPlatformVideos } from "@/lib/community/dashboard/content";
import { proxiedThumbUrl } from "@/lib/inspiration/thumbnail-proxy";
import { buildProfileUrlMap } from "@/lib/account-profile-url";
import { getPublicUrl } from "@/lib/storage";
import type {
  CreatorProfileEditorData,
  CreatorProfileSettings,
  CreatorPublicProfile,
  ListingEligibility,
  MarketplaceAccount,
  MarketplaceBrand,
  MarketplacePlatform,
  MarketplacePlatformSplit,
  MarketplaceVideo,
} from "./types";

// ─── Caps ────────────────────────────────────────────────────────────────────

/** Featured videos shown on the public profile. */
const TOP_VIDEOS = 12;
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
  return getPublicUrl(trimmed);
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
  unifiedVideoLink: { unifiedVideoId: string } | null;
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

/** The owned-content scope shared by every post query (the ownership boundary
 *  that makes curated ids safe — they can only ever reorder THIS set). */
function ownedPostWhere(creatorId: string) {
  return {
    connectedAccount: { userId: creatorId, disconnectedAt: null },
    markedIrrelevantAt: null,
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

/** UNCAPPED light pass: every owned post's view + dedupe key, for exact
 *  totalViews + deduped videoCount (no display fields, so it stays cheap). */
function loadStatsRows(creatorId: string): Promise<StatsRow[]> {
  return prisma.platformPost.findMany({
    where: ownedPostWhere(creatorId),
    select: {
      platform: true,
      viewCount: true,
      unifiedVideoLink: { select: { unifiedVideoId: true } },
    },
  }) as unknown as Promise<StatsRow[]>;
}

/** Top-N owned posts with full display fields (default ordering + editor pool). */
function loadDisplayPosts(creatorId: string): Promise<PostRow[]> {
  return prisma.platformPost.findMany({
    where: ownedPostWhere(creatorId),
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
    where: { ...ownedPostWhere(creatorId), id: { in: [...ids] } },
    select: DISPLAY_POST_SELECT,
  }) as unknown as Promise<PostRow[]>;
}

// ─── Mappers ─────────────────────────────────────────────────────────────────

function toVideo(p: PostRow): MarketplaceVideo {
  return {
    postId: p.id,
    platform: isKnownPlatform(p.platform) ? p.platform : "INSTAGRAM",
    thumbnailUrl: proxiedThumbUrl(p.mediaUrl),
    permalinkUrl: p.permalinkUrl,
    caption: p.caption,
    views: p.viewCount,
    likes: p.likeCount,
    comments: p.commentCount,
    postedAt: p.postedAt.toISOString(),
  };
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

/** Stable curation key for a portfolio brand: admin brandId when present, else
 *  its (trimmed) name. Mirrors the curation key the editor sends. */
function brandKey(b: PortfolioFormValues["brands"][number]): string {
  return b.brandId ?? b.name.trim();
}

function toBrand(b: PortfolioFormValues["brands"][number]): MarketplaceBrand {
  return {
    key: brandKey(b),
    name: b.name,
    // Logo resolution (signed S3 / admin-library lookup) lands with the public
    // page in Phase 2; the name + link are public-safe and sufficient here.
    logoUrl: null,
    websiteUrl: b.websiteUrl ?? null,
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
 * Core builder: given a creator + their portfolio, assemble the resolved public
 * profile (and, for the editor, the full candidate pools). Public-safe.
 */
async function assemble(
  creatorId: string,
  portfolio: AssembledPortfolio,
  creatorName: string | null,
  creatorImage: string | null,
): Promise<AssembleResult> {
  const curation = portfolio.form.profileCuration;
  const featuredPostIds = curation?.featuredPostIds ?? [];

  const [accounts, statsRows, displayPosts] = await Promise.all([
    loadAccounts(creatorId),
    loadStatsRows(creatorId),
    loadDisplayPosts(creatorId),
  ]);

  // ── Stats (exact — computed over the uncapped light pass, never the display
  //    cap, so totalViews + deduped videoCount are not undercounts) ──
  let totalViews = 0;
  for (const r of statsRows) totalViews += r.viewCount;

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

  // ── Accounts (curated) ──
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
  const topAccounts = applyCuration(
    allAccounts,
    (a) => a.id,
    curation?.featuredAccountIds ?? [],
  );

  // ── Videos ── default order is viewCount desc (display cap). Honor any
  // featured post that falls OUTSIDE that cap by fetching it within the owned
  // scope, so curation is never silently dropped. The editor pool stays the
  // display set (the candidate list the creator picks from).
  const displayVideos = displayPosts.map(toVideo);
  const displayIds = new Set(displayPosts.map((p) => p.id));
  const missingFeatured = featuredPostIds.filter((id) => !displayIds.has(id));
  const extraVideos = (await loadPostsByIds(creatorId, missingFeatured)).map(
    toVideo,
  );
  const topVideos = applyCuration(
    [...displayVideos, ...extraVideos],
    (v) => v.postId,
    featuredPostIds,
  ).slice(0, TOP_VIDEOS);

  // ── Brands (from curated portfolio brands) ──
  const allBrands = portfolio.form.brands.map(toBrand);
  const brands = applyCuration(
    allBrands,
    (b) => b.key,
    curation?.featuredBrandIds ?? [],
  );

  const profile: CreatorPublicProfile = {
    slug: portfolio.slug,
    displayName: portfolio.form.displayName || creatorName || portfolio.slug,
    headline: portfolio.headline ?? portfolio.form.tagline ?? null,
    bio: portfolio.form.bio ?? null,
    location: portfolio.form.location ?? null,
    avatarUrl: resolveAvatarUrl(creatorImage),
    tags:
      portfolio.marketplaceTags.length > 0
        ? portfolio.marketplaceTags
        : portfolio.form.niches,
    totalViews,
    videoCount,
    followers,
    followersByPlatform,
    topVideos,
    topAccounts: topAccounts.slice(0, TOP_VIDEOS),
    brands,
    generatedSiteUrl: generatedSiteUrl(portfolio),
  };

  const pool: CreatorProfileEditorData["pool"] = {
    videos: displayVideos,
    accounts: allAccounts,
    brands: allBrands,
  };

  return { profile, pool };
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

/**
 * The PUBLIC profile for a listed creator, resolved by slug. Returns null when
 * no portfolio matches, it isn't claimed/listed, or it's deleted. Phase 2's
 * /creators/[slug] and the directory card use this.
 */
export async function getPublicCreatorProfile(
  slug: string,
): Promise<CreatorPublicProfile | null> {
  const row = await prisma.portfolio.findFirst({
    where: {
      slug,
      marketplaceListed: true,
      userId: { not: null },
      status: { not: "DELETED" },
    },
    select: { ...PORTFOLIO_SELECT, userId: true, user: { select: { name: true, image: true } } },
  });
  if (!row || !row.userId) return null;
  const assembled = toAssembled(row);
  if (!assembled) return null;
  const { profile } = await assemble(
    row.userId,
    assembled,
    row.user?.name ?? null,
    row.user?.image ?? null,
  );
  return profile;
}

// ─── Eligibility ─────────────────────────────────────────────────────────────

/** Minimum DISTINCT works (deduped by UnifiedVideo) required to list. */
const MIN_WORKS_TO_LIST = 3;

/** Whether the creator may opt their profile into the public directory. Uses the
 *  DEDUPED video count (cross-posts of one UnifiedVideo count once) so three
 *  copies of the same clip don't satisfy the "≥3 works" bar. */
function computeEligibility(
  settings: CreatorProfileSettings,
  counts: { videoCount: number; accountsCount: number },
  status: string,
): ListingEligibility {
  const reasons: string[] = [];
  if (!settings.displayName.trim()) reasons.push("Add a display name.");
  if (!settings.bio || settings.bio.trim().length < 1)
    reasons.push("Add a short bio.");
  if (counts.accountsCount === 0)
    reasons.push("Connect at least one social account.");
  if (counts.videoCount < MIN_WORKS_TO_LIST)
    reasons.push(`You need at least ${MIN_WORKS_TO_LIST} pieces of work to list.`);
  if (status === "DELETED" || status === "TAKEN_DOWN")
    reasons.push("Your portfolio is not active.");
  return { canList: reasons.length === 0, reasons };
}

function toSettings(p: AssembledPortfolio): CreatorProfileSettings {
  const c = p.form.profileCuration;
  return {
    listed: p.marketplaceListed,
    tags: p.marketplaceTags,
    headline: p.headline,
    displayName: p.form.displayName,
    bio: p.form.bio ?? null,
    tagline: p.form.tagline ?? null,
    niches: p.form.niches,
    curation: {
      featuredPostIds: c?.featuredPostIds ?? [],
      featuredAccountIds: c?.featuredAccountIds ?? [],
      featuredBrandIds: c?.featuredBrandIds ?? [],
    },
  };
}

/**
 * The creator's OWN editable profile (GET /api/portfolio/profile). Resolves the
 * session creator's claimed portfolio; returns hasPortfolio:false when they
 * have none to edit.
 */
export async function getCreatorProfileEditorData(
  creatorId: string,
): Promise<CreatorProfileEditorData> {
  const row = await prisma.portfolio.findFirst({
    where: { userId: creatorId, status: { not: "DELETED" } },
    orderBy: [{ marketplaceListed: "desc" }, { createdAt: "desc" }],
    select: { ...PORTFOLIO_SELECT, user: { select: { name: true, image: true } } },
  });
  const empty: CreatorProfileEditorData = {
    hasPortfolio: false,
    slug: null,
    status: null,
    eligibility: { canList: false, reasons: ["Create a portfolio first."] },
    settings: {
      listed: false,
      tags: [],
      headline: null,
      displayName: "",
      bio: null,
      tagline: null,
      niches: [],
      curation: { featuredPostIds: [], featuredAccountIds: [], featuredBrandIds: [] },
    },
    preview: null,
    pool: { videos: [], accounts: [], brands: [] },
  };
  if (!row) return empty;
  const assembled = toAssembled(row);
  if (!assembled) return empty;

  const { profile, pool } = await assemble(
    creatorId,
    assembled,
    row.user?.name ?? null,
    row.user?.image ?? null,
  );
  const settings = toSettings(assembled);
  return {
    hasPortfolio: true,
    slug: assembled.slug,
    status: assembled.status,
    eligibility: computeEligibility(
      settings,
      { videoCount: profile.videoCount, accountsCount: pool.accounts.length },
      assembled.status,
    ),
    settings,
    preview: profile,
    pool,
  };
}

// ─── Save ────────────────────────────────────────────────────────────────────

const TAG_MAX = 10;

/** Input contract for PUT /api/portfolio/profile. */
export const savePortfolioProfileSchema = z.object({
  listed: z.boolean(),
  tags: z.array(z.string().trim().min(1).max(48)).max(TAG_MAX).default([]),
  headline: z.string().trim().max(160).nullable().default(null),
  displayName: z.string().trim().min(1, "Name is required").max(80),
  bio: z.string().trim().max(1200).nullable().default(null),
  tagline: z.string().trim().max(160).nullable().default(null),
  niches: z.array(z.string().trim().min(1).max(48)).min(1).max(8),
  curation: z
    .object({
      featuredPostIds: z.array(z.string().min(1).max(64)).max(12).default([]),
      featuredAccountIds: z.array(z.string().min(1).max(64)).max(8).default([]),
      featuredBrandIds: z.array(z.string().min(1).max(120)).max(30).default([]),
    })
    .default({ featuredPostIds: [], featuredAccountIds: [], featuredBrandIds: [] }),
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
 * Persist a creator's marketplace profile edits. Resolves the portfolio from
 * the SESSION creatorId (no IDOR). When opting into the directory, enforces the
 * eligibility gate and unlists the creator's other portfolios in the same
 * transaction (defense-in-depth for the one-listed-per-creator partial unique).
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
    select: { ...PORTFOLIO_SELECT, user: { select: { name: true, image: true } } },
  });
  if (!row) return { ok: false, status: 404, error: "No portfolio to edit." };
  const assembled = toAssembled(row);
  if (!assembled)
    return { ok: false, status: 409, error: "Portfolio data is invalid." };

  // Merge the editable subset into the validated formData (unknown keys are
  // already stripped by the parse in toAssembled).
  const nextForm: PortfolioFormValues = {
    ...assembled.form,
    displayName: input.displayName,
    bio: input.bio ?? undefined,
    tagline: input.tagline ?? undefined,
    niches: input.niches,
    profileCuration: {
      featuredPostIds: input.curation.featuredPostIds,
      featuredAccountIds: input.curation.featuredAccountIds,
      featuredBrandIds: input.curation.featuredBrandIds,
    },
  };

  // Gate the opt-in on EVERY listed:true save (not just the first transition) —
  // a profile that has since lost its accounts/works must not stay/re-save as
  // listed. Re-derive eligibility against live content + the incoming edits.
  if (input.listed) {
    const { profile, pool } = await assemble(
      creatorId,
      { ...assembled, form: nextForm },
      row.user?.name ?? null,
      row.user?.image ?? null,
    );
    const settings = toSettings({ ...assembled, form: nextForm, marketplaceListed: true });
    const elig = computeEligibility(
      settings,
      { videoCount: profile.videoCount, accountsCount: pool.accounts.length },
      assembled.status,
    );
    if (!elig.canList)
      return {
        ok: false,
        status: 422,
        error: "Not eligible to list yet.",
        reasons: elig.reasons,
      };
  }

  await prisma.$transaction(async (tx) => {
    if (input.listed) {
      // Keep at most one listed portfolio per creator.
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

  const data = await getCreatorProfileEditorData(creatorId);
  return { ok: true, data };
}
