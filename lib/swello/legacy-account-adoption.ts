import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { isCreatorCapable } from "@/lib/creator/capability";
import { completeCreatorSnapshot } from "./account-mapping";
import { swelloCreatorsSchema } from "./types";

export const legacyAdoptionPlanSchema = z.object({
  campaignId: z.string().min(1), creatorUserId: z.string().min(1),
  remoteCreatorId: z.number().int().positive().max(2_147_483_647),
  accounts: z.array(z.object({ connectedAccountId: z.string().min(1), remoteAccountId: z.number().int().positive().max(2_147_483_647), platform: z.enum(["INSTAGRAM", "TIKTOK", "YOUTUBE", "SNAPCHAT"]) }).strict()).min(1).max(4),
}).strict().refine(p => ["connectedAccountId", "remoteAccountId", "platform"].every(key => new Set(p.accounts.map(a => a[key as keyof typeof a])).size === p.accounts.length));
export class LegacyAdoptionRefusal extends Error {
  constructor(readonly reason: string) { super(`Legacy adoption refused: ${reason}`); }
}
function refuse(reason: string): never { throw new LegacyAdoptionRefusal(reason); }

/** Local operator reconciliation only. No scheduler, consent, target or history
 * writes. A fresh complete feed is fetched on every invocation, including replay.
 * All requested identities validate before the first write; conflicts roll back. */
export async function reconcileSwelloLegacyAccounts(rawPlan: unknown, fetchCreators: () => Promise<unknown>, options: { apply?: boolean } = {}) {
  const plan = legacyAdoptionPlanSchema.parse(rawPlan);
  const snapshot = completeCreatorSnapshot(swelloCreatorsSchema.parse(await fetchCreators()));
  const observedAt = new Date();
  const remoteCreator = snapshot.data.creators.find(c => c.id === plan.remoteCreatorId);
  if (!remoteCreator) return refuse("REMOTE_CREATOR_MISSING");
  const entries = plan.accounts.map(a => {
    const remote = remoteCreator.accounts.find(r => r.id === a.remoteAccountId);
    if (!remote || remote.platform.toUpperCase() !== a.platform || !remote.schedulable) return refuse("REMOTE_ACCOUNT_UNAVAILABLE");
    return { ...a, remote };
  }).sort((a, b) => a.connectedAccountId.localeCompare(b.connectedAccountId));
  const ids = entries.map(a => a.connectedAccountId);
  return prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "User" WHERE id=${plan.creatorUserId} FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "Campaign" WHERE id=${plan.campaignId} FOR UPDATE`;
    const campaign = await tx.campaign.findUnique({ where: { id: plan.campaignId }, select: { id: true, userId: true, fulfilment: true, archivedAt: true, user: { select: { role: true, isCreatorEnabled: true } } } });
    if (!campaign || campaign.userId !== plan.creatorUserId || campaign.fulfilment !== "BOOSTED" || campaign.archivedAt || !isCreatorCapable(campaign.user)) return refuse("CAMPAIGN_SCOPE_CHANGED");
    const targets = await tx.postTarget.findMany({ where: { connectedAccountId: { in: ids } }, select: { id: true, scheduledPostId: true, status: true, autoRetryAt: true } });
    const postIds = [...new Set(targets.map(t => t.scheduledPostId))].sort();
    for (const id of postIds) await tx.$queryRaw`SELECT id FROM "ScheduledPost" WHERE id=${id} FOR UPDATE`;
    const posts = await tx.scheduledPost.findMany({ where: { id: { in: postIds } }, select: { id: true, userId: true, campaignId: true, status: true, publishJobId: true } });
    if (posts.length !== postIds.length || posts.some(p => p.userId !== plan.creatorUserId || p.campaignId !== plan.campaignId || p.publishJobId || p.status === "PUBLISHING") || targets.some(t => t.status === "PUBLISHING" || t.autoRetryAt)) return refuse("TARGET_SCOPE_OR_INFLIGHT");
    const owner = await tx.swelloCreatorMapping.findUnique({ where: { campaignId: plan.campaignId } });
    if (!owner) return refuse("VERIFIED_MAPPING_MISSING");
    await tx.$queryRaw`SELECT id FROM "SwelloCreatorMapping" WHERE id=${owner.id} FOR UPDATE`;
    const current = await tx.swelloCreatorMapping.findUnique({ where: { campaignId: plan.campaignId } });
    if (!current || current.id !== owner.id || current.revokedAt || current.creatorUserId !== plan.creatorUserId || current.remoteCreatorId !== plan.remoteCreatorId) return refuse("MAPPING_SCOPE_CHANGED");
    for (const id of ids) await tx.$queryRaw`SELECT id FROM "ConnectedAccount" WHERE id=${id} FOR UPDATE`;
    const accounts = await tx.connectedAccount.findMany({ where: { OR: [{ id: { in: ids } }, { platformUserId: { in: entries.map(e => `partner:swello:${e.remoteAccountId}`) } }] } });
    const mappings = await tx.swelloAccountMapping.findMany({ where: { OR: [{ connectedAccountId: { in: ids } }, { remoteAccountId: { in: entries.map(e => e.remoteAccountId) } }] } });
    for (const mapping of [...mappings].sort((a, b) => a.id.localeCompare(b.id))) await tx.$queryRaw`SELECT id FROM "SwelloAccountMapping" WHERE id=${mapping.id} FOR UPDATE`;
    const actions = entries.map(entry => {
      const account = accounts.find(a => a.id === entry.connectedAccountId);
      const identity = `partner:swello:${entry.remoteAccountId}`;
      if (!account || account.userId !== plan.creatorUserId || account.campaignId !== plan.campaignId || account.platform !== entry.platform || account.provider !== "PARTNER" || account.accessToken !== "" || account.refreshToken !== null || account.tokenExpiresAt !== null || account.disconnectedAt) return refuse("LOCAL_IDENTITY_CONFLICT");
      if (accounts.some(a => a.id !== account.id && a.platformUserId === identity)) return refuse("REMOTE_IDENTITY_CONFLICT");
      const matches = mappings.filter(m => m.connectedAccountId === account.id || m.remoteAccountId === entry.remoteAccountId);
      const adopted = matches.length === 1 && matches[0].connectedAccountId === account.id && matches[0].remoteAccountId === entry.remoteAccountId && matches[0].creatorMappingId === current.id && matches[0].platform === entry.platform && account.platformUserId === identity && account.providerAccountId === String(entry.remoteAccountId);
      if (!adopted && (matches.length || account.providerAccountId !== null || !account.platformUserId.startsWith("partner:") || account.platformUserId.startsWith("partner:swello:"))) return refuse("REMOTE_IDENTITY_CONFLICT");
      return { entry, account, adopted, identity };
    });
    if (options.apply) for (const { entry, account, adopted, identity } of actions) {
      if (adopted) continue;
      const changed = await tx.connectedAccount.updateMany({ where: { id: account.id, userId: plan.creatorUserId, campaignId: plan.campaignId, provider: "PARTNER", accessToken: "", refreshToken: null, tokenExpiresAt: null, platformUserId: account.platformUserId, providerAccountId: null, disconnectedAt: null }, data: { platformUserId: identity, providerAccountId: String(entry.remoteAccountId) } });
      if (changed.count !== 1) return refuse("CONCURRENT_CHANGE");
      await tx.swelloAccountMapping.create({ data: { remoteAccountId: entry.remoteAccountId, creatorMappingId: current.id, connectedAccountId: account.id, platform: entry.platform, schedulable: entry.remote.schedulable, unschedulableReason: entry.remote.unschedulable_reason, observedAt, facebookLinked: entry.platform === "INSTAGRAM" ? entry.remote.facebook_linked : null, trialReelEligible: entry.platform === "INSTAGRAM" ? (entry.remote.trial_reel_eligible ?? null) : null } });
    }
    return { dryRun: !options.apply, campaignId: plan.campaignId, remoteCreatorId: plan.remoteCreatorId, targetCount: targets.length, accounts: actions.map(({ entry, adopted }) => ({ connectedAccountId: entry.connectedAccountId, remoteAccountId: entry.remoteAccountId, platform: entry.platform, outcome: adopted ? "already_adopted" : options.apply ? "adopted" : "would_adopt" })) };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}
