import { prisma } from "@/lib/prisma";
import type { SwelloLinkState } from "./unavailable-copy";

/** Display-only snapshot. Mutations must revalidate current mapping ownership. */
export async function loadSwelloTikTokDefaultsAvailability(userId: string, accounts: readonly { id: string; campaignId: string }[]): Promise<Set<string>> {
  return loadDefaultsAvailability(userId, accounts, "TIKTOK");
}
export async function loadSwelloYouTubeDefaultsAvailability(userId: string, accounts: readonly { id: string; campaignId: string }[]): Promise<Set<string>> {
  return loadDefaultsAvailability(userId, accounts, "YOUTUBE");
}
/** `trialReel` = the account may post a Swello trial reel: same Instagram
 * predicate plus `trialReelEligible === true` (Swello's own flag; unknown is no). */
export async function loadSwelloInstagramAvailability(userId: string, accounts: readonly { id: string; campaignId: string }[]) {
  const [instagram, facebook, trialReel] = await Promise.all([
    loadDefaultsAvailability(userId, accounts, "INSTAGRAM"),
    loadDefaultsAvailability(userId, accounts, "INSTAGRAM", { facebookLinked: true }),
    loadDefaultsAvailability(userId, accounts, "INSTAGRAM", { trialReelEligible: true }),
  ]);
  return { instagram, facebook: new Set([...facebook].filter(id => instagram.has(id))), trialReel: new Set([...trialReel].filter(id => instagram.has(id))) };
}
async function loadDefaultsAvailability(userId: string, accounts: readonly { id: string; campaignId: string }[], platform: "TIKTOK" | "YOUTUBE" | "INSTAGRAM", flag: { facebookLinked: true } | { trialReelEligible: true } | null = null): Promise<Set<string>> {
  if (!userId || accounts.length === 0) return new Set();
  const rows = await prisma.swelloAccountMapping.findMany({
    where: {
      platform, schedulable: true, connectedAccountId: { in: accounts.map(a => a.id) },
      ...flag,
      creatorMapping: { creatorUserId: userId, revokedAt: null, campaign: { userId, archivedAt: null, fulfilment: "BOOSTED" }, creator: { OR: [{ role: "CREATOR" }, { role: "BRAND", isCreatorEnabled: true }] } },
      connectedAccount: { userId, disconnectedAt: null, provider: "PARTNER", accessToken: "", platform },
    },
    select: { connectedAccountId: true, remoteAccountId: true, creatorMapping: { select: { campaignId: true } }, connectedAccount: { select: { campaignId: true, providerAccountId: true, platformUserId: true } } },
  });
  const visible = new Map(accounts.map(a => [a.id, a.campaignId]));
  return new Set(rows.filter(row => row.connectedAccountId && visible.get(row.connectedAccountId) === row.creatorMapping.campaignId && row.connectedAccount?.campaignId === row.creatorMapping.campaignId && row.connectedAccount.providerAccountId === String(row.remoteAccountId) && row.connectedAccount.platformUserId === `partner:swello:${row.remoteAccountId}`).map(row => row.connectedAccountId!));
}

/** Display-only: why a PARTNER account is not boosted-schedulable. Absent = linked and activated.
 * A mapping under a revoked creator link counts as not linked. */
export async function loadSwelloLinkStates(userId: string, accountIds: readonly string[]): Promise<Map<string, SwelloLinkState>> {
  if (!userId) return new Map();
  return linkStates(accountIds, { userId });
}
/** The same predicate for the admin Boosted list, across every creator. Admin-only callers. */
export function loadSwelloLinkStatesForAdmin(accountIds: readonly string[]): Promise<Map<string, SwelloLinkState>> {
  return linkStates(accountIds, null);
}
async function linkStates(accountIds: readonly string[], owner: { userId: string } | null): Promise<Map<string, SwelloLinkState>> {
  if (accountIds.length === 0) return new Map();
  const rows = await prisma.swelloAccountMapping.findMany({
    where: { connectedAccountId: { in: [...accountIds] }, creatorMapping: { revokedAt: null }, ...(owner ? { connectedAccount: { userId: owner.userId } } : {}) },
    select: { connectedAccountId: true, schedulable: true },
  });
  const byId = new Map(rows.map(r => [r.connectedAccountId, r.schedulable]));
  const states = new Map<string, SwelloLinkState>();
  for (const id of accountIds) {
    if (!byId.has(id)) states.set(id, "not_linked");
    else if (byId.get(id) === false) states.set(id, "not_ready");
  }
  return states;
}
