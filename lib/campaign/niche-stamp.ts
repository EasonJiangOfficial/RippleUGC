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
/**
 * True when this came from THIS handle's ConnectedAccount.campaignId resolving
 * to an OPEN (joinable, non-community) master — not from other campaigns the
 * same Ripple user joined on other handles, and not from a CampaignRefreshLink.
 * Admin auto-assign persists only these (owner 2026-07-29: only assign when
 * that account is attached to the open campaign).
 */
  fromOpenMembership: boolean;
}

interface OpenMasterCandidate {
  id: string;
  name: string;
  nicheId: string | null;
}

/**
 * Read-side helper: derive the master campaign a PublicCreator is associated
 * with for admin display + auto-assign.
 *
 * Preference (owner 2026-07-29):
 *   1. The open joinable non-community master this handle's
 *      ConnectedAccount.campaignId points at (account attachment — NOT every
 *      open campaign the Ripple user has joined via other handles).
 *   2. Else newest COMMUNITY CampaignRefreshLink for chip display only
 *      (`fromOpenMembership: false`). Brand refresh links are NOT used — they
 *      mean "someone scrapes this creator as inspiration", not membership.
 */
export async function deriveInspirationCampaignsForCreators(
  publicCreatorIds: readonly string[],
): Promise<Map<string, DerivedInspirationCampaign>> {
  const result = new Map<string, DerivedInspirationCampaign>();
  const ids = [...new Set(publicCreatorIds)].filter(Boolean);
  if (ids.length === 0) return result;

  try {
    const creators = await prisma.publicCreator.findMany({
      where: { id: { in: ids } },
      select: {
        id: true,
        platform: true,
        username: true,
        popularNicheId: true,
      },
    });
    if (creators.length === 0) return result;

    // ── Open attachment via ConnectedAccount.campaignId ───────────────────
    const openByCreator = await resolveOpenMembershipsForCreators(creators);
    for (const c of creators) {
      const pick = openByCreator.get(c.id)?.[0] ?? null;
      if (pick) {
        result.set(c.id, {
          campaignId: pick.id,
          campaignName: pick.name,
          fromOpenMembership: true,
        });
      }
    }

    // ── Community refresh-link fallback for anyone still unset ────────────
    // Brand refresh links are deliberately ignored (inspiration scrape ≠
    // membership). Community programmes still surface as display-only chips.
    const needLink = creators.filter((c) => !result.has(c.id)).map((c) => c.id);
    if (needLink.length === 0) return result;

    const sources = await prisma.campaignRefreshLink.findMany({
      where: {
        target: { publicCreatorId: { in: needLink } },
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
            brand: { select: { orgType: true } },
          },
        },
      },
    });

    const masterIds = new Set<string>();
    for (const s of sources) {
      const c = s.campaign;
      if (c?.masterCampaignId) masterIds.add(c.masterCampaignId);
    }
    const masterInfo = new Map<
      string,
      { id: string; name: string; orgType: string | null }
    >();
    if (masterIds.size > 0) {
      const masters = await prisma.campaign.findMany({
        where: { id: { in: [...masterIds] } },
        select: {
          id: true,
          name: true,
          brand: { select: { orgType: true } },
        },
      });
      for (const m of masters) {
        masterInfo.set(m.id, {
          id: m.id,
          name: m.name,
          orgType: m.brand?.orgType ?? null,
        });
      }
    }

    for (const s of sources) {
      const pcId = s.target.publicCreatorId;
      if (!pcId || result.has(pcId)) continue;
      const c = s.campaign;
      if (!c) continue;
      const masterId = c.masterCampaignId ?? (c.isMaster ? c.id : null);
      const resolved = masterId
        ? (masterInfo.get(masterId) ??
          (c.isMaster
            ? {
                id: c.id,
                name: c.name,
                orgType: c.brand?.orgType ?? null,
              }
            : null))
        : {
            id: c.id,
            name: c.name,
            orgType: c.brand?.orgType ?? null,
          };
      if (!resolved) continue;
      // Community programmes only — never brand refresh links as "Campaign:".
      if (resolved.orgType !== "COMMUNITY") continue;
      result.set(pcId, {
        campaignId: resolved.id,
        campaignName: resolved.name,
        fromOpenMembership: false,
      });
    }
  } catch (err) {
    console.error(
      "[niche-stamp] deriveInspirationCampaignsForCreators failed:",
      err,
    );
  }

  return result;
}

/**
 * For each PublicCreator, resolve the open (joinable, non-community) master
 * THIS handle's ConnectedAccount.campaignId points at. Other open campaigns
 * the same Ripple user joined on other handles are ignored — that was the
 * false "Campaign: Composio" bug when @maria's account was actually on Nook.
 */
async function resolveOpenMembershipsForCreators(
  creators: readonly {
    id: string;
    platform: string;
    username: string;
  }[],
): Promise<Map<string, OpenMasterCandidate[]>> {
  const out = new Map<string, OpenMasterCandidate[]>();
  if (creators.length === 0) return out;

  const accounts = await prisma.connectedAccount.findMany({
    where: {
      disconnectedAt: null,
      campaignId: { not: null },
      OR: creators.map((c) => ({
        platform: c.platform as "INSTAGRAM" | "TIKTOK" | "YOUTUBE",
        username: { equals: c.username, mode: "insensitive" as const },
      })),
    },
    select: {
      platform: true,
      username: true,
      campaignId: true,
    },
  });
  if (accounts.length === 0) return out;

  const campaignIds = [
    ...new Set(accounts.map((a) => a.campaignId).filter(Boolean)),
  ] as string[];
  const campaignRows = await prisma.campaign.findMany({
    where: { id: { in: campaignIds }, archivedAt: null },
    select: {
      id: true,
      name: true,
      isMaster: true,
      masterCampaignId: true,
      nicheId: true,
      isJoinable: true,
      brand: { select: { orgType: true } },
    },
  });
  const campaignById = new Map(campaignRows.map((c) => [c.id, c]));

  const masterIds = new Set<string>();
  for (const row of campaignRows) {
    const masterId = row.masterCampaignId ?? (row.isMaster ? row.id : null);
    if (masterId) masterIds.add(masterId);
  }
  const masters = masterIds.size
    ? await prisma.campaign.findMany({
        where: {
          id: { in: [...masterIds] },
          archivedAt: null,
          isJoinable: true,
          OR: [
            { brandId: null },
            { brand: { is: { orgType: { not: "COMMUNITY" } } } },
          ],
        },
        select: { id: true, name: true, nicheId: true },
      })
    : [];
  const masterById = new Map(masters.map((m) => [m.id, m]));

  const norm = (p: string, u: string) => `${p}::${u.toLowerCase()}`;
  const masterByKey = new Map<string, OpenMasterCandidate>();
  for (const a of accounts) {
    if (!a.campaignId) continue;
    const row = campaignById.get(a.campaignId);
    if (!row) continue;
    // Skip community-owned attachment rows at the replica level too.
    if (row.brand?.orgType === "COMMUNITY") continue;
    const masterId = row.masterCampaignId ?? (row.isMaster ? row.id : null);
    if (!masterId) continue;
    const master = masterById.get(masterId);
    if (!master) continue;
    masterByKey.set(norm(a.platform, a.username), {
      id: master.id,
      name: master.name,
      nicheId: master.nicheId,
    });
  }

  for (const c of creators) {
    const cand = masterByKey.get(norm(c.platform, c.username));
    if (cand) out.set(c.id, [cand]);
  }

  return out;
}

