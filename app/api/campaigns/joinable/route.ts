/**
 * GET /api/campaigns/joinable — open campaigns a creator can browse and join
 * (campaign overhaul Phase 2; plan: docs/plans/admin-campaigns-and-join.md).
 *
 * Returns MASTER campaigns flagged `isJoinable` (admin's OPEN join mode — no
 * invite code needed), minus any the creator already holds (exact
 * masterCampaignId link or active same-name campaign). Private brand
 * campaigns keep the existing CODE path (/api/campaigns/connect).
 *
 * COMMUNITY-org masters are excluded from THIS browse/discovery list (nav
 * restructuring): a creator can no longer stumble onto an open community
 * here, mixed in with brand campaigns. This is discovery-only, not a hard
 * join guard — GET /api/campaigns/joinable/[id] + POST .../join still accept
 * a COMMUNITY master by id, so a direct /campaigns/join?master=<id> link (or
 * the invite-code "Join Brand/Community" modal, /api/campaigns/connect) can
 * still join one; the resulting membership lands in the Sidebar's
 * Communities section (components/layout/CreatorProgramNav.tsx), never this
 * page or the campaigns page's own campaign list.
 */
import { NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { isCreatorCapable } from "@/lib/creator/capability";
import { toNumOrNull } from "@/lib/money";
import { createSignedDownloadUrl } from "@/lib/storage";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";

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
 * Sign a campaign logo path so a BROWSING creator (who doesn't own the master)
 * can render it — the admin logo GET is admin-only, so join cards need a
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

export async function GET() {
  const { userId, error } = await requireSession();
  if (error) return error;

  // Dual-account F2: creator-capable = classic CREATOR OR a BRAND owner/community
  // leader who opted into a creator account (isCreatorEnabled). A non-capable
  // account (dedicated VA, non-enabled BRAND) sees an empty list, not an error.
  const me = await prisma.user.findUnique({
    where: { id: userId! },
    select: { role: true, isCreatorEnabled: true },
  });
  if (!isCreatorCapable(me)) {
    return NextResponse.json({ campaigns: [] });
  }

  const [openMasters, mine] = await Promise.all([
    prisma.campaign.findMany({
      where: {
        isJoinable: true,
        archivedAt: null,
        OR: [{ brandId: { not: null } }, { isMaster: true }],
      },
      select: {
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
        niche: { select: { id: true, name: true } },
        brand: { select: { brandName: true, name: true, orgType: true } },
      },
      orderBy: { createdAt: "desc" },
      take: 100,
    }),
    prisma.campaign.findMany({
      where: { userId: userId!, archivedAt: null },
      select: { name: true, masterCampaignId: true },
    }),
  ]);

  const joinedMasterIds = new Set(
    mine.map((c) => c.masterCampaignId).filter(Boolean) as string[],
  );
  // Only hide a master whose same name is ALREADY grouped under some master.
  // An UNLINKED same-name campaign must still surface the open master so
  // joining can LINK it (join-campaign relinks a same-name active row) — the
  // common case, since a group is built FROM existing same-name campaigns.
  // (Was: any same-name campaign hid the master, so a creator who made their
  // own "Lift Off" never saw it in browse-to-join. Owner report 2026-07-02.)
  const linkedNames = new Set(
    mine.filter((c) => c.masterCampaignId).map((c) => c.name),
  );

  const visible = openMasters
    // Branded masters live on the brand org; standalone masters carry isMaster.
    .filter((m) => m.isMaster || (m.brandId !== null && m.userId === m.brandId))
    // Skip only masters the creator already holds (exact link) or already
    // grouped a same-name campaign into. We do NOT hide masters the viewer
    // OWNS here — that hid every open campaign from the admin/owner who created
    // them (owner report 2026-07-02: "no open campaigns show up"). Self-joins
    // are instead rejected at join-time (join-campaign OWN_CAMPAIGN guard),
    // which prevents the self-relink without making the list look empty.
    .filter((m) => !joinedMasterIds.has(m.id) && !linkedNames.has(m.name))
    // Communities are reachable exclusively via the Sidebar's Communities
    // section — never this open-join picker (see module docstring).
    .filter((m) => m.brand?.orgType !== COMMUNITY_ORG_TYPE);

  // Sign logos in parallel so browse cards can render the master's logo, then
  // shape the picker payload (name + logo + payment + view-bonus blocks —
  // owner 2026-07-02: the join cards were bare name + one-line summary).
  const campaigns = await Promise.all(
    visible.map(async (m) => ({
      id: m.id,
      name: m.name,
      description: m.description,
      color: m.color,
      logoUrl: await signLogo(m.logo),
      brandLabel: m.brand?.brandName || m.brand?.name || "Ripple UGC deal",
      brandId: m.brandId,
      niche: m.niche?.name ?? null,
      // Pay lane for the picker card (Decimal → number at the boundary).
      paymentPerVideo: toNumOrNull(m.paymentPerVideo),
      basePayMinViews: m.basePayMinViews ?? 0,
      cpmRate: toNumOrNull(m.cpmRate),
      cpmViewUnit: m.cpmViewUnit,
      cpmCapViews: m.cpmCapViews ?? null,
      viewBonuses: parseViewBonuses(m.viewBonuses),
      requiredPlatforms: m.requiredPlatforms,
    })),
  );

  return NextResponse.json({ campaigns });
}
