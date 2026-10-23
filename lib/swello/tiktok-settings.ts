import type { Prisma } from "@prisma/client";
import { z } from "zod";

export const swelloTikTokAccountDefaultsSchema = z.object({ mode: z.literal("SWELLO_ACCOUNT_DEFAULTS") }).strict();
export type SwelloTikTokAccountDefaults = z.infer<typeof swelloTikTokAccountDefaultsSchema>;
export const nativeTikTokSettingsSchema = z.object({
  privacyLevel: z.enum(["PUBLIC_TO_EVERYONE", "MUTUAL_FOLLOW_FRIENDS", "FOLLOWER_OF_CREATOR", "SELF_ONLY"]),
  allowComment: z.boolean(), allowDuet: z.boolean(), allowStitch: z.boolean(),
  disclosureEnabled: z.boolean(), isBrandOrganic: z.boolean(), isBrandedContent: z.boolean(),
});
// A mode key must never be stripped by the native alternative and silently
// become a different request. Native clients otherwise keep their old shape.
export const tikTokSettingsSchema = z.union([
  swelloTikTokAccountDefaultsSchema,
  nativeTikTokSettingsSchema.extend({ mode: z.never().optional() }),
]);
export type TikTokPostInput = z.infer<typeof tikTokSettingsSchema>;
export const usesSwelloTikTokDefaults = (value: unknown): value is SwelloTikTokAccountDefaults =>
  !!value && typeof value === "object" && "mode" in value && value.mode === "SWELLO_ACCOUNT_DEFAULTS";
export function tikTokTargetFields(value: TikTokPostInput) {
  return usesSwelloTikTokDefaults(value) ? { swelloUseAccountDefaults: true } : {
    swelloUseAccountDefaults: false,
    tiktokPrivacyLevel: value.privacyLevel, tiktokAllowComment: value.allowComment,
    tiktokAllowDuet: value.allowDuet, tiktokAllowStitch: value.allowStitch,
    tiktokIsBrandOrganic: value.isBrandOrganic, tiktokIsBrandedContent: value.isBrandedContent,
  };
}
export class SwelloTikTokSettingsRefusal extends Error {
  constructor() { super("Account defaults need this TikTok account connected for Boosted posting on this deal, with no commercial content disclosure selected."); }
}
/** The post moved off the caller's read (a concurrent save of it won): a
 * conflict to reload, never a problem with the creator's accounts. */
export class SwelloSettingsStaleRefusal extends SwelloTikTokSettingsRefusal {}
export function swelloTikTokDefaultsAccountIds(settings: Record<string, TikTokPostInput> | undefined, selectedIds: readonly string[]) {
  const ids = Object.entries(settings ?? {}).filter(([, value]) => usesSwelloTikTokDefaults(value)).map(([id]) => id).sort();
  if (ids.some(id => !selectedIds.includes(id))) throw new SwelloTikTokSettingsRefusal();
  return ids;
}

/** User → campaign → post → creator mapping → account → account mapping.
 * All ownership checks are repeated after locks, in the mutation transaction.
 * This grants only a stored preference, never a provider request or credit spend.
 */
export async function lockSwelloTikTokDefaultsInTx(tx: Prisma.TransactionClient, input: {
  userId: string; campaignId: string | null; premiumRail: boolean; accountIds: readonly string[]; scheduledPostId?: string; expectedPremiumRail?: boolean; platform?: "TIKTOK" | "YOUTUBE" | "INSTAGRAM"; requireFacebookLinked?: boolean; requireTrialReelEligible?: boolean;
}) {
  if (!input.accountIds.length) return;
  const platform = input.platform ?? "TIKTOK";
  const refuse = () => { throw new SwelloTikTokSettingsRefusal(); };
  if (!input.campaignId || !input.premiumRail) return refuse();
  await tx.$queryRaw`SELECT id FROM "User" WHERE id=${input.userId} FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM "Campaign" WHERE id=${input.campaignId} FOR UPDATE`;
  if (input.scheduledPostId) await tx.$queryRaw`SELECT id FROM "ScheduledPost" WHERE id=${input.scheduledPostId} FOR UPDATE`;
  const campaign = await tx.campaign.findUnique({ where: { id: input.campaignId } });
  if (!campaign || campaign.userId !== input.userId || campaign.archivedAt || campaign.fulfilment !== "BOOSTED") return refuse();
  if (input.scheduledPostId) {
    const post = await tx.scheduledPost.findUnique({ where: { id: input.scheduledPostId } });
    if (!post || post.userId !== input.userId || post.campaignId !== input.campaignId || post.publishJobId || post.publishHandoff) return refuse();
    if (input.expectedPremiumRail !== undefined && post.premiumRail !== input.expectedPremiumRail) throw new SwelloSettingsStaleRefusal();
    const disclosed = await tx.postTarget.count({ where: { scheduledPostId: post.id, connectedAccountId: { in: [...input.accountIds] }, OR: [{ tiktokIsBrandOrganic: true }, { tiktokIsBrandedContent: true }] } });
    if (disclosed) return refuse();
  }
  for (const accountId of [...input.accountIds].sort()) {
    const first = await tx.swelloAccountMapping.findUnique({ where: { connectedAccountId: accountId } });
    if (!first) return refuse();
    await tx.$queryRaw`SELECT id FROM "SwelloCreatorMapping" WHERE id=${first.creatorMappingId} FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "ConnectedAccount" WHERE id=${accountId} FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "SwelloAccountMapping" WHERE id=${first.id} FOR UPDATE`;
    const current = await tx.swelloAccountMapping.findUnique({ where: { id: first.id }, include: { creatorMapping: true, connectedAccount: true } });
    const owner = current?.creatorMapping, account = current?.connectedAccount;
    if (input.requireFacebookLinked && (platform !== "INSTAGRAM" || current?.facebookLinked !== true)) return refuse();
    // C2/D5: a trial reel is saved only for an Instagram account Swello lists
    // as trial-reel eligible, read under this lock (serialized with sync).
    if (input.requireTrialReelEligible && (platform !== "INSTAGRAM" || current?.trialReelEligible !== true)) return refuse();
    if (!current || current.creatorMappingId !== first.creatorMappingId || current.connectedAccountId !== accountId || current.platform !== platform || !owner || owner.revokedAt || owner.creatorUserId !== input.userId || owner.campaignId !== input.campaignId || !account || account.userId !== input.userId || account.campaignId !== input.campaignId || account.disconnectedAt || account.platform !== platform || account.provider !== "PARTNER" || account.accessToken !== "" || account.providerAccountId !== String(current.remoteAccountId) || account.platformUserId !== `partner:swello:${current.remoteAccountId}`) return refuse();
  }
}
