/**
 * Automatic Boosted link (owner, 2026-10-03: "Why do I have to enter a number
 * ID? Just do that automatically next time. For all accounts").
 *
 * Each account-sync tick finds every live BOOSTED deal whose admin-set PARTNER
 * handles are not yet adopted, matches them to the posting-service creator by
 * platform + normalised handle, and only when that is unambiguous:
 *   1. links the creator with `verifySwelloCreatorMapping` (the admin "Verify
 *      creator link" path), then
 *   2. adopts the matched accounts with `reconcileSwelloLegacyAccounts` (the
 *      admin "Use existing Ripple accounts" path). No second implementation.
 *
 * ⛳ RACE GUARD: `SwelloCreatorMapping.campaignId` and `.remoteCreatorId` are
 * both UNIQUE, and the link runs in a Serializable transaction; adoption is
 * Serializable with a compare-and-set on the account row and UNIQUE
 * `SwelloAccountMapping.remoteAccountId/connectedAccountId`. A lost race
 * surfaces as P2002/P2034 or a refusal; this step defers it to the next tick.
 * ⛳ CRASH RESUME: a deal that already has a link (from a crashed tick, or an
 * admin) skips step 1 and adopts within that linked creator only.
 * ⛔ A revoked link is never re-linked automatically.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { isRetryableTxConflict } from "@/lib/db/tx-conflict";
import { SwelloMappingRefusal, verifySwelloCreatorMapping } from "./account-mapping";
import { LegacyAdoptionRefusal, reconcileSwelloLegacyAccounts } from "./legacy-account-adoption";
import type { SwelloCreators } from "./types";

export type AutoLinkRefusal =
  | "no_match" | "platform_mismatch" | "several_creators_match" | "creator_linked_elsewhere"
  | "creator_matches_several_deals" | "partner_not_ready" | "creator_link_revoked"
  | "no_admin_attach_record" | "link_conflict" | "adoption_refused" | "retry_next_tick";

export interface AutoLinkDeal {
  readonly campaignId: string;
  readonly creatorUserId: string;
  /** The deal's non-revoked creator link, if it already has one. */
  readonly mappedRemoteCreatorId: number | null;
  readonly accounts: readonly { id: string; platform: string; username: string; platformUserId: string; providerAccountId: string | null }[];
}
export type AutoLinkAccount = { connectedAccountId: string; remoteAccountId: number; platform: "INSTAGRAM" | "TIKTOK" | "YOUTUBE" };
export type AutoLinkPlan = { campaignId: string; creatorUserId: string; remoteCreatorId: number; needsMapping: boolean; accounts: AutoLinkAccount[] };
export type AutoLinkResult = AutoLinkPlan | { campaignId: string; refusal: AutoLinkRefusal };

const ADOPTABLE = new Set(["INSTAGRAM", "TIKTOK", "YOUTUBE"]);
export const normaliseHandle = (handle: string) => handle.trim().replace(/^@+/, "").replace(/\s+/g, "").toLowerCase();
/** An admin-set handle row the adoption path can take: `partner:<handle>`, no remote id yet. */
const isLegacyHandle = (a: AutoLinkDeal["accounts"][number]) =>
  ADOPTABLE.has(a.platform) && a.providerAccountId === null && a.platformUserId.startsWith("partner:") && !a.platformUserId.startsWith("partner:swello:");

/** Pure. `linkedCreators` = remoteCreatorId -> campaignId of every existing link;
 * `mappedRemoteAccounts` = remote account ids already adopted anywhere. */
export function planSwelloAutoLinks(deals: readonly AutoLinkDeal[], snapshot: SwelloCreators, linkedCreators: ReadonlyMap<number, string>, mappedRemoteAccounts: ReadonlySet<number>): AutoLinkResult[] {
  const creators = snapshot.data.creators;
  const results: AutoLinkResult[] = [];
  for (const deal of deals) {
    const legacy = deal.accounts.filter(isLegacyHandle);
    // Two handle rows on one platform cannot be paired exactly; leave both.
    const single = legacy.filter(a => legacy.filter(b => b.platform === a.platform).length === 1);
    if (single.length === 0) continue;
    const key = (platform: string, username: string) => `${platform.toUpperCase()}:${normaliseHandle(username)}`;
    const wanted = new Set(single.map(a => key(a.platform, a.username)));
    let creator;
    if (deal.mappedRemoteCreatorId !== null) {
      creator = creators.find(c => c.id === deal.mappedRemoteCreatorId);
      if (!creator) { results.push({ campaignId: deal.campaignId, refusal: "no_match" }); continue; }
    } else {
      const candidates = creators.filter(c => c.accounts.some(r => wanted.has(key(r.platform, r.username))));
      if (candidates.length > 1) { results.push({ campaignId: deal.campaignId, refusal: "several_creators_match" }); continue; }
      if (candidates.length === 0) {
        const handles = new Set(single.map(a => normaliseHandle(a.username)));
        const elsewhere = creators.some(c => c.accounts.some(r => handles.has(normaliseHandle(r.username))));
        results.push({ campaignId: deal.campaignId, refusal: elsewhere ? "platform_mismatch" : "no_match" });
        continue;
      }
      creator = candidates[0];
      const owner = linkedCreators.get(creator.id);
      if (owner !== undefined && owner !== deal.campaignId) { results.push({ campaignId: deal.campaignId, refusal: "creator_linked_elsewhere" }); continue; }
    }
    let notReady = false;
    const accounts: AutoLinkAccount[] = [];
    for (const local of single) {
      const remote = creator.accounts.filter(r => key(r.platform, r.username) === key(local.platform, local.username));
      if (remote.length !== 1 || mappedRemoteAccounts.has(remote[0].id)) continue;
      if (!remote[0].schedulable) { notReady = true; continue; }
      accounts.push({ connectedAccountId: local.id, remoteAccountId: remote[0].id, platform: local.platform as AutoLinkAccount["platform"] });
    }
    if (accounts.length === 0) { if (notReady || deal.mappedRemoteCreatorId === null) results.push({ campaignId: deal.campaignId, refusal: notReady ? "partner_not_ready" : "no_match" }); continue; }
    results.push({ campaignId: deal.campaignId, creatorUserId: deal.creatorUserId, remoteCreatorId: creator.id, needsMapping: deal.mappedRemoteCreatorId === null, accounts });
  }
  // One creator claimed by two unlinked deals: neither is safe.
  const claims = new Map<number, number>();
  for (const r of results) if ("needsMapping" in r && r.needsMapping) claims.set(r.remoteCreatorId, (claims.get(r.remoteCreatorId) ?? 0) + 1);
  return results.map(r => "needsMapping" in r && r.needsMapping && (claims.get(r.remoteCreatorId) ?? 0) > 1 ? { campaignId: r.campaignId, refusal: "creator_matches_several_deals" as const } : r);
}

/** Read the deals the matcher works on. Live BOOSTED deals with PARTNER accounts. */
async function loadDeals() {
  const campaigns = await prisma.campaign.findMany({
    where: { fulfilment: "BOOSTED", archivedAt: null, connectedAccounts: { some: { provider: "PARTNER", disconnectedAt: null } } },
    select: {
      id: true, userId: true,
      swelloCreatorMapping: { select: { remoteCreatorId: true, revokedAt: true } },
      connectedAccounts: { where: { provider: "PARTNER", disconnectedAt: null }, select: { id: true, platform: true, username: true, platformUserId: true, providerAccountId: true } },
    },
  });
  const revoked = campaigns.filter(c => c.swelloCreatorMapping?.revokedAt).map(c => c.id);
  const deals: AutoLinkDeal[] = campaigns.filter(c => !c.swelloCreatorMapping?.revokedAt).map(c => ({
    campaignId: c.id, creatorUserId: c.userId, mappedRemoteCreatorId: c.swelloCreatorMapping?.remoteCreatorId ?? null, accounts: c.connectedAccounts,
  }));
  return { deals, revoked };
}

export async function runSwelloAutoLink(snapshot: SwelloCreators, options: { dryRun?: boolean } = {}) {
  const { deals, revoked } = await loadDeals();
  const [links, adopted] = await Promise.all([
    prisma.swelloCreatorMapping.findMany({ select: { remoteCreatorId: true, campaignId: true } }),
    prisma.swelloAccountMapping.findMany({ select: { remoteAccountId: true } }),
  ]);
  const results = planSwelloAutoLinks(deals, snapshot, new Map(links.map(l => [l.remoteCreatorId, l.campaignId])), new Set(adopted.map(a => a.remoteAccountId)));
  const refused: { campaignId: string; refusal: AutoLinkRefusal }[] = revoked.map(campaignId => ({ campaignId, refusal: "creator_link_revoked" as const }));
  const plans: AutoLinkPlan[] = [];
  for (const r of results) if ("refusal" in r) refused.push(r); else plans.push(r);
  const linked: { campaignId: string; remoteCreatorId: number; connectedAccountIds: string[] }[] = [];
  if (options.dryRun) return { plans, refused, linked };

  for (const plan of plans) {
    try {
      if (plan.needsMapping) {
        // The admin who attached the handles verified this creator in person;
        // their attach is the verification the owner asked to stop re-typing.
        const verifier = await prisma.adminAccountConnection.findFirst({ where: { campaignId: plan.campaignId, detachedAt: null }, orderBy: { connectedAt: "asc" }, select: { connectedByAdminId: true } });
        if (!verifier) { refused.push({ campaignId: plan.campaignId, refusal: "no_admin_attach_record" }); continue; }
        await verifySwelloCreatorMapping({ remoteCreatorId: plan.remoteCreatorId, creatorUserId: plan.creatorUserId, campaignId: plan.campaignId, adminUserId: verifier.connectedByAdminId }, snapshot);
      }
      await reconcileSwelloLegacyAccounts({ campaignId: plan.campaignId, creatorUserId: plan.creatorUserId, remoteCreatorId: plan.remoteCreatorId, accounts: plan.accounts }, async () => snapshot, { apply: true });
      const entry = { campaignId: plan.campaignId, remoteCreatorId: plan.remoteCreatorId, connectedAccountIds: plan.accounts.map(a => a.connectedAccountId) };
      linked.push(entry);
      console.info("[swello.auto_link] linked", JSON.stringify({ ...entry, remoteAccountIds: plan.accounts.map(a => a.remoteAccountId), createdLink: plan.needsMapping }));
    } catch (error) {
      const refusal: AutoLinkRefusal =
        error instanceof SwelloMappingRefusal ? "link_conflict"
        : error instanceof LegacyAdoptionRefusal ? "adoption_refused"
        : "retry_next_tick";
      // A lost race (P2002 unique / P2034 serialization) is expected; anything
      // else is logged loudly but must not stop the other deals' links.
      const expected = error instanceof SwelloMappingRefusal || error instanceof LegacyAdoptionRefusal || isRetryableTxConflict(error) || (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") || (error as { code?: string })?.code === "P2034";
      if (!expected) console.error("[swello.auto_link] failed", JSON.stringify({ campaignId: plan.campaignId, error: error instanceof Error ? error.name : "unknown" }));
      refused.push({ campaignId: plan.campaignId, refusal });
      console.warn("[swello.auto_link] deferred", JSON.stringify({ campaignId: plan.campaignId, remoteCreatorId: plan.remoteCreatorId, refusal, reason: error instanceof LegacyAdoptionRefusal || error instanceof SwelloMappingRefusal ? error.reason : undefined }));
    }
  }
  return { plans, refused, linked };
}

