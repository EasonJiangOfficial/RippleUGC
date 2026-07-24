/**
 * Campaign-niche inheritance (campaign overhaul Phase 1c).
 *
 * A campaign can carry a Niche (Campaign.nicheId, admin-set). Every creator
 * who connects/joins that campaign inherits it onto their PublicCreator rows
 * — the inspiration-domain identity keyed by (platform, username) — via a
 * FILL-IF-NULL write on `popularNicheId`. This is what populates the niche
 * column on the admin inspiration-creators page for organically-connected
 * creators (previously only admin curation ever set it).
 *
 * The same inheritance also flows the OTHER way: when a PublicCreator is added
 * as an INSPIRATION SOURCE for a campaign (a competitor the campaign tracks via
 * CampaignRefreshLink target publicCreatorId), that creator defaults its niche from the
 * campaign it inspires — see `stampInspirationCreatorNicheFromCampaign` (write
 * path) and `deriveInspirationNichesForCreators` (read/display path).
 *
 * Notes:
 *   - `popularNicheId` alone does NOT mark a creator popular — `isPopular`
 *     is a separate boolean the popular list gates on; we never touch it.
 *   - Fill-if-null: an admin-curated niche is never overwritten.
 *   - Best-effort: callers treat failures as non-fatal (never block a join).
 */
import { prisma } from "@/lib/prisma";

/**
 * Resolve the niche for a campaign: its own nicheId, else its master's
 * (via the exact masterCampaignId link, else the brand's same-name master).
 *
 * Exported for lib/inspiration/connected-account-popular-sync.ts, which
 * resolves a niche per-ConnectedAccount (not per already-existing
 * PublicCreator row like the stamp functions below) — same resolution rule,
 * different write site.
 */
export async function resolveCampaignNicheId(campaignId: string): Promise<string | null> {
  const campaign = await prisma.campaign.findUnique({
    where: { id: campaignId },
    select: {
      nicheId: true,
      masterCampaignId: true,
      brandId: true,
      userId: true,
      name: true,
    },
  });
  if (!campaign) return null;
  if (campaign.nicheId) return campaign.nicheId;

  if (campaign.masterCampaignId) {
    const master = await prisma.campaign.findUnique({
      where: { id: campaign.masterCampaignId },
      select: { nicheId: true },
    });
    if (master?.nicheId) return master.nicheId;
  }
  // Legacy replicas without an exact link: the brand's same-name master.
  if (campaign.brandId && campaign.userId !== campaign.brandId) {
    const master = await prisma.campaign.findFirst({
      where: {
        brandId: campaign.brandId,
        userId: campaign.brandId,
        name: campaign.name,
        archivedAt: null,
      },
      select: { nicheId: true },
    });
    if (master?.nicheId) return master.nicheId;
  }
  return null;
}

/**
 * Stamp the campaign's niche onto the creator's connected accounts'
 * PublicCreator rows (fill-if-null). No-op when the campaign has no niche or
 * the creator has no connected accounts. Never throws.
 */
export async function stampCreatorNicheFromCampaign(
  campaignId: string,
  creatorId: string,
): Promise<void> {
  try {
    const nicheId = await resolveCampaignNicheId(campaignId);
    if (!nicheId) return;

    const accounts = await prisma.connectedAccount.findMany({
      where: { userId: creatorId, disconnectedAt: null },
      select: { platform: true, username: true },
    });
    if (accounts.length === 0) return;

    await prisma.publicCreator.updateMany({
      where: {
        OR: accounts.map((a) => ({
          platform: a.platform,
          username: a.username,
        })),
        popularNicheId: null,
      },
      data: { popularNicheId: nicheId },
    });
  } catch (err) {
    console.error("[niche-stamp] stampCreatorNicheFromCampaign failed:", err);
  }
}

/**
 * Stamp the campaign's niche onto a SINGLE PublicCreator row (fill-if-null) —
 * the inspiration-source path. Called when a PublicCreator is attached to a
 * campaign as an CampaignRefreshLink (a competitor the campaign tracks). Unlike
 * `stampCreatorNicheFromCampaign` (which resolves a Ripple USER's connected
 * accounts to PublicCreators), this operates directly on the PublicCreator id,
 * because an inspiration creator need not have a Ripple account at all.
 *
 * Fill-if-null: the `popularNicheId: null` filter in the WHERE makes the write
 * atomic and non-destructive — an admin-curated (or previously auto-stamped)
 * niche is never overwritten, so the admin dropdown always wins. No-op when the
 * campaign has no niche. Best-effort — never throws, so it can't block the
 * add-inspiration-source request that triggers it.
 */
export async function stampInspirationCreatorNicheFromCampaign(
  campaignId: string,
  publicCreatorId: string,
): Promise<void> {
  try {
    const nicheId = await resolveCampaignNicheId(campaignId);
    if (!nicheId) return;

    await prisma.publicCreator.updateMany({
      where: { id: publicCreatorId, popularNicheId: null },
      data: { popularNicheId: nicheId },
    });
  } catch (err) {
    console.error(
      "[niche-stamp] stampInspirationCreatorNicheFromCampaign failed:",
      err,
    );
  }
}

/**
 * Read-side counterpart of `stampInspirationCreatorNicheFromCampaign`: derive a
 * SUGGESTED niche for each of the given PublicCreators from the campaign(s) they
 * inspire, without writing anything. Used by the admin popular-creators list to
 * default the niche dropdown for rows that have no manually-set niche yet —
 * covering the pre-existing backlog that predates the write-time stamp.
 *
 * Multi-campaign tiebreak: a creator can be an CampaignRefreshLink for several
 * campaigns. We walk that creator's sources MOST-RECENT-FIRST (by
 * CampaignRefreshLink.createdAt) and take the first campaign that resolves to a
 * niche — i.e. the most-recently-tracked campaign that actually has one. A
 * creator whose campaigns all lack a niche is simply absent from the result
 * (we never fabricate a niche).
 *
 * Returns a Map keyed by PublicCreator id → niche id. Never throws — a failure
 * yields an empty map and the dropdown falls back to "No niche".
 */
export async function deriveInspirationNichesForCreators(
  publicCreatorIds: readonly string[],
): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  const ids = [...new Set(publicCreatorIds)].filter(Boolean);
  if (ids.length === 0) return result;

  try {
    // All inspiration-source links for these creators, newest first. Each row
    // carries just enough of its campaign to resolve the niche cheaply (own
    // niche covers the common case; masterCampaignId handles replicas).
    const sources = await prisma.campaignRefreshLink.findMany({
      where: {
        target: { publicCreatorId: { in: ids } },
      },
      orderBy: { createdAt: "desc" },
      select: {
        target: { select: { publicCreatorId: true } },
        campaign: {
          select: { nicheId: true, masterCampaignId: true },
        },
      },
    });

    // Batch-resolve the masters we might need (campaign has no own niche but
    // points at a master via masterCampaignId) so this stays ~2 queries total.
    const masterIds = new Set<string>();
    for (const s of sources) {
      const c = s.campaign;
      if (c && !c.nicheId && c.masterCampaignId) masterIds.add(c.masterCampaignId);
    }
    const masterNiche = new Map<string, string>();
    if (masterIds.size > 0) {
      const masters = await prisma.campaign.findMany({
        where: { id: { in: [...masterIds] } },
        select: { id: true, nicheId: true },
      });
      for (const m of masters) {
        if (m.nicheId) masterNiche.set(m.id, m.nicheId);
      }
    }

    // `sources` is already newest-first: for each creator, the first source
    // whose campaign resolves to a niche wins.
    for (const s of sources) {
      const pcId = s.target.publicCreatorId;
      if (!pcId || result.has(pcId)) continue;
      const c = s.campaign;
      if (!c) continue;
      const niche =
        c.nicheId ??
        (c.masterCampaignId ? masterNiche.get(c.masterCampaignId) ?? null : null);
      if (niche) result.set(pcId, niche);
    }
  } catch (err) {
    console.error(
      "[niche-stamp] deriveInspirationNichesForCreators failed:",
      err,
    );
  }

  return result;
}

export interface DerivedInspirationCampaign {
  campaignId: string;
  campaignName: string;
}

/**
 * Read-side helper: derive the master campaign a PublicCreator inspires for
 * admin display. Uses the same newest-first tiebreak as
 * deriveInspirationNichesForCreators, but resolves to the master row when the
 * source link is on a replica (masterCampaignId set).
 */
export async function deriveInspirationCampaignsForCreators(
  publicCreatorIds: readonly string[],
): Promise<Map<string, DerivedInspirationCampaign>> {
  const result = new Map<string, DerivedInspirationCampaign>();
  const ids = [...new Set(publicCreatorIds)].filter(Boolean);
  if (ids.length === 0) return result;

  try {
    const sources = await prisma.campaignRefreshLink.findMany({
      where: {
        target: { publicCreatorId: { in: ids } },
      },
      orderBy: { createdAt: "desc" },
      select: {
        target: { select: { publicCreatorId: true } },
        campaign: {
          select: {
            id: true,
            name: true,
            masterCampaignId: true,
            isMaster: true,
          },
        },
      },
    });

    const masterIds = new Set<string>();
    for (const s of sources) {
      const c = s.campaign;
      if (c?.masterCampaignId) masterIds.add(c.masterCampaignId);
    }
    const masterInfo = new Map<string, { id: string; name: string }>();
    if (masterIds.size > 0) {
      const masters = await prisma.campaign.findMany({
        where: { id: { in: [...masterIds] } },
        select: { id: true, name: true },
      });
      for (const m of masters) masterInfo.set(m.id, m);
    }

    for (const s of sources) {
      const pcId = s.target.publicCreatorId;
      if (!pcId || result.has(pcId)) continue;
      const c = s.campaign;
      if (!c) continue;
      const masterId = c.masterCampaignId ?? (c.isMaster ? c.id : null);
      const resolved = masterId
        ? (masterInfo.get(masterId) ?? (c.isMaster ? { id: c.id, name: c.name } : null))
        : { id: c.id, name: c.name };
      if (resolved) {
        result.set(pcId, {
          campaignId: resolved.id,
          campaignName: resolved.name,
        });
      }
    }
  } catch (err) {
    console.error(
      "[niche-stamp] deriveInspirationCampaignsForCreators failed:",
      err,
    );
  }

  return result;
}

