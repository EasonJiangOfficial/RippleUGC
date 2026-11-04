/**
 * The open UGC deals a creator can browse and join: admin-flagged `isJoinable`
 * MASTERS minus the ones the creator already holds (exact masterCampaignId
 * link or a same-name campaign already grouped under a master). Private brand
 * deals keep the invite-code path (/api/campaigns/connect).
 *
 * Two doors read it, so they can never show different deals:
 *  - GET /api/campaigns/joinable: the creator's own "Join a UGC deal" tab
 *    ({@link toJoinableCard}, its shape unchanged);
 *  - GET /api/org/members/[creatorId]/joinable: a community coach picking a
 *    deal FOR a student ({@link toCoachJoinableDeal}), computed for the
 *    STUDENT, never the coach.
 *
 * COMMUNITY-org masters are excluded from this browse/discovery list (nav
 * restructuring): a creator can no longer stumble onto an open community
 * here, mixed in with brand deals. This is discovery-only, not a hard join
 * guard: GET /api/campaigns/joinable/[id] + POST .../join still accept a
 * COMMUNITY master by id, so a direct /campaigns/join?master=<id> link (or the
 * invite-code "Join Brand/Community" modal, /api/campaigns/connect) can still
 * join one; the resulting membership lands in the Sidebar's Communities
 * section (components/layout/CreatorProgramNav.tsx). A coach's join is held to
 * this list (lib/org/member-deal-join.ts), so a coach never joins a community.
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { isCreatorCapable } from "@/lib/creator/capability";
import { toNumOrNull } from "@/lib/money";
import { createSignedDownloadUrl } from "@/lib/storage";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";
import { isBrandSponsoredCampaign } from "@/lib/posts/warmup-gate";
import type { JoinableDeal } from "@/lib/org/coach-joinable-types";

const OPEN_MASTER_SELECT = {
  id: true,
  userId: true,
  brandId: true,
  isMaster: true,
  name: true,
  description: true,
  color: true,
  logo: true,
  paymentPerVideo: true,
  basePayMinViews: true,
  viewBonuses: true,
  cpmRate: true,
  cpmViewUnit: true,
  cpmCapViews: true,
  requiredPlatforms: true,
  defaultHashtags: true,
  dailyVideos: true,
  niche: { select: { id: true, name: true } },
  brand: { select: { brandName: true, name: true, orgType: true } },
} as const satisfies Prisma.CampaignSelect;

export type JoinableMasterRow = Prisma.CampaignGetPayload<{ select: typeof OPEN_MASTER_SELECT }>;

/** Coerce the Json viewBonuses column into a clean [{views,bonus}] array. */
function parseViewBonuses(raw: unknown): { views: number; bonus: number }[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((r) => {
      const o = (r ?? {}) as Record<string, unknown>;
      return { views: Number(o.views) || 0, bonus: Number(o.bonus) || 0 };
    })
    .filter((t) => t.views > 0 && t.bonus > 0)
    .sort((a, b) => a.views - b.views);
}

/**
 * Sign a deal logo path so a BROWSING creator (who doesn't own the master)
 * can render it: the admin logo GET is admin-only, so join cards need a
 * ready-to-use URL. Full http(s) logos pass through; failures fall back to null
 * (the card shows the color dot instead). Best-effort, never throws.
 */
async function signLogo(logo: string | null): Promise<string | null> {
  if (!logo) return null;
  if (logo.startsWith("http://") || logo.startsWith("https://")) return logo;
  try {
    return await createSignedDownloadUrl(logo);
  } catch {
    return null;
  }
}

/**
 * The open masters `userId` may join, newest first (at most 100). Empty, with
 * no deal query, for an account that is not creator-capable (a dedicated VA, a
 * BRAND owner who never opted into a creator account). `onlyId` narrows the
 * query to one master, through the same rules. `includeHeld` keeps the masters
 * the user already holds: every other rule still applies (open, master-shaped,
 * never a community), so a coach's retry of a join can only bind on a replica
 * of a deal the student could have joined.
 */
export async function listJoinableDeals(
  userId: string,
  opts: { onlyId?: string; includeHeld?: boolean } = {},
): Promise<JoinableMasterRow[]> {
  // Dual-account F2: creator-capable = classic CREATOR OR a BRAND owner/community
  // leader who opted into a creator account (isCreatorEnabled).
  const me = await prisma.user.findUnique({
    where: { id: userId },
    select: { role: true, isCreatorEnabled: true },
  });
  if (!isCreatorCapable(me)) return [];

  const [openMasters, mine] = await Promise.all([
    prisma.campaign.findMany({
      where: {
        ...(opts.onlyId ? { id: opts.onlyId } : {}),
        isJoinable: true,
        archivedAt: null,
        OR: [{ brandId: { not: null } }, { isMaster: true }],
      },
      select: OPEN_MASTER_SELECT,
      orderBy: { createdAt: "desc" },
      take: 100,
    }),
    prisma.campaign.findMany({
      where: { userId, archivedAt: null },
      select: { name: true, masterCampaignId: true },
    }),
  ]);

  const joinedMasterIds = new Set(
    mine.map((c) => c.masterCampaignId).filter(Boolean) as string[],
  );
  // Only hide a master whose same name is ALREADY grouped under some master.
  // An UNLINKED same-name campaign must still surface the open master so
  // joining can LINK it (join-campaign relinks a same-name active row): the
  // common case, since a group is built FROM existing same-name campaigns.
  // (Was: any same-name campaign hid the master, so a creator who made their
  // own "Lift Off" never saw it in browse-to-join. Owner report 2026-07-02.)
  const linkedNames = new Set(
    mine.filter((c) => c.masterCampaignId).map((c) => c.name),
  );

  return (
    openMasters
      // Branded masters live on the brand org; standalone masters carry isMaster.
      .filter((m) => m.isMaster || (m.brandId !== null && m.userId === m.brandId))
      // Skip only masters the creator already holds (exact link) or already
      // grouped a same-name campaign into. We do NOT hide masters the viewer
      // OWNS here: that hid every open deal from the admin/owner who created
      // them (owner report 2026-07-02: "no open campaigns show up"). Self-joins
      // are instead rejected at join-time (join-campaign OWN_CAMPAIGN guard),
      // which prevents the self-relink without making the list look empty.
      .filter((m) => opts.includeHeld || (!joinedMasterIds.has(m.id) && !linkedNames.has(m.name)))
      // Communities are reachable exclusively via the Sidebar's Communities
      // section, never this open-join picker (see module docstring).
      .filter((m) => m.brand?.orgType !== COMMUNITY_ORG_TYPE)
  );
}

const brandLabel = (m: JoinableMasterRow) => m.brand?.brandName || m.brand?.name || "Ripple UGC deal";

/** The pay lane for a picker card (Decimal to number at the boundary). */
function payLane(m: JoinableMasterRow) {
  return {
    paymentPerVideo: toNumOrNull(m.paymentPerVideo),
    basePayMinViews: m.basePayMinViews ?? 0,
    cpmRate: toNumOrNull(m.cpmRate),
    cpmViewUnit: m.cpmViewUnit,
    cpmCapViews: m.cpmCapViews ?? null,
    viewBonuses: parseViewBonuses(m.viewBonuses),
  };
}

/**
 * The creator picker card (GET /api/campaigns/joinable): name + logo + payment
 * + view-bonus blocks (owner 2026-07-02: the join cards were bare name +
 * one-line summary).
 */
export async function toJoinableCard(m: JoinableMasterRow) {
  const pay = payLane(m);
  return {
    id: m.id,
    name: m.name,
    description: m.description,
    color: m.color,
    logoUrl: await signLogo(m.logo),
    brandLabel: brandLabel(m),
    brandId: m.brandId,
    niche: m.niche?.name ?? null,
    paymentPerVideo: pay.paymentPerVideo,
    basePayMinViews: pay.basePayMinViews,
    cpmRate: pay.cpmRate,
    cpmViewUnit: pay.cpmViewUnit,
    cpmCapViews: pay.cpmCapViews,
    viewBonuses: pay.viewBonuses,
    requiredPlatforms: m.requiredPlatforms,
  };
}

/**
 * A coach's popup row: the creator card's display fields, plus whether the
 * brand sets the terms (`brandSponsored`, the isBrandSponsoredCampaign rule)
 * and the master's hashtags and posts per day, so an editable deal can be
 * prefilled.
 */
export async function toCoachJoinableDeal(m: JoinableMasterRow): Promise<JoinableDeal> {
  return {
    id: m.id,
    name: m.name,
    description: m.description,
    color: m.color,
    logoUrl: await signLogo(m.logo),
    brandLabel: brandLabel(m),
    niche: m.niche?.name ?? null,
    brandSponsored: isBrandSponsoredCampaign(m),
    ...payLane(m),
    defaultHashtags: m.defaultHashtags,
    dailyVideos: m.dailyVideos,
  };
}
