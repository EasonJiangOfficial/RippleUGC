import type { Prisma } from "@prisma/client";
import { stampPremiumRail } from "@/lib/plan/publish-routing";
import { sameRailWhere } from "@/lib/connected-account/rails";
import { lockSwelloTikTokDefaultsInTx, SwelloTikTokSettingsRefusal } from "./tiktok-settings";
import { manualTikTokSettingsSchema, manualTikTokTargetFields, tikTokSoundUrlSchema } from "./tiktok-sound-settings";
import type { z } from "zod";
import { hasExplicitSwelloIntent, instagramTargetFields, lockSwelloInstagramInTx, type InstagramPostInput } from "./instagram-settings";

const nativeFields = ["tiktokPrivacyLevel", "tiktokAllowComment", "tiktokAllowDuet", "tiktokAllowStitch", "tiktokIsBrandOrganic", "tiktokIsBrandedContent"] as const;
export class DriveSwelloSettingsRefusal extends Error {
  constructor(message = "A selected account isn't ready for Boosted posting on this deal. Refresh the page and check the folder's accounts, or switch this folder to normal posting.") { super(message); }
}

/** Only an explicit request changes consent; omitted settings preserve NULL. */
export function driveTikTokFields(input: Record<string, unknown> & { tiktokSettings?: z.infer<typeof manualTikTokSettingsSchema> }) {
  const hasNative = nativeFields.some(key => input[key] !== undefined);
  if (input.tiktokSettings !== undefined && hasNative) throw new DriveSwelloSettingsRefusal("Choose either the account's posting defaults or your own TikTok settings, not both.");
  if (input.tiktokSettings !== undefined) {
    return manualTikTokTargetFields(input.tiktokSettings);
  }
  return hasNative ? { swelloUseAccountDefaults: false, tiktokSoundUrl: null } : {};
}

export function driveInstagramFields(input: Record<string, unknown> & { instagramSettings?: InstagramPostInput }) {
  if (input.instagramSettings !== undefined && input.igTrialReelType !== undefined) throw new DriveSwelloSettingsRefusal("Choose either the Boosted posting Instagram settings or Trial Reel settings, not both.");
  // A saved trial reel is Swello Instagram consent (D4): every save that clears
  // that consent (igFacebookCrosspost null) clears the trial reel with it, or
  // it reloads as ON and comes back on the next save.
  if (input.instagramSettings !== undefined) {
    return { swelloTrialReel: null, ...instagramTargetFields(input.instagramSettings, {
      boosted: input.premiumRail === true,
    }) };
  }
  if (input.premiumRail === true) return { igFacebookCrosspost: null, igTrialReelType: null, swelloTrialReel: null };
  return input.igTrialReelType !== undefined ? { igFacebookCrosspost: null, swelloTrialReel: null } : {};
}

export const BOOSTED_TIKTOK_DEFAULTS_REQUIRED = "TikTok on Boosted posting uses the account's own posting settings. Turn on \"Use this account's posting defaults\" for TikTok, or switch this folder to normal posting.";
/** Request keys that make (or re-point) the folder's TikTok choice. */
const tiktokChoiceKeys = ["postToAccountIds", "premiumRail", "swelloUseAccountDefaults", ...nativeFields] as const;

/** Boosted posting sends TikTok only with the account's own settings
 * (schedule-snapshot.ts refuses anything else), so a Boosted folder saved with
 * native TikTok choices imports posts that can never be sent. Refuse that save.
 * A save that makes no TikTok choice (pause, caption, schedule) is left alone,
 * and a saved choice is never flipped: consent is the creator's. Imports from
 * an existing folder are failed honestly by the pending sweep instead. */
export async function refuseBoostedNativeTikTok(db: Pick<Prisma.TransactionClient, "connectedAccount">, input: {
  campaignBoosted: boolean; existing: Pick<FolderSnapshot, "premiumRail" | "swelloUseAccountDefaults" | "postToAccountIds"> | null; data: Record<string, unknown>;
}) {
  if (!tiktokChoiceKeys.some(key => input.data[key] !== undefined)) return;
  const effective = { ...input.existing, ...input.data } as Record<string, unknown>;
  if (effective.swelloUseAccountDefaults === true || !stampPremiumRail(input.campaignBoosted, (effective.premiumRail ?? null) as boolean | null)) return;
  if (input.data.tiktokPrivacyLevel != null) throw new DriveSwelloSettingsRefusal(BOOSTED_TIKTOK_DEFAULTS_REQUIRED);
  const ids = (effective.postToAccountIds ?? []) as string[];
  if (!ids.length) return;
  const accounts = await db.connectedAccount.findMany({ where: { id: { in: ids } }, select: { platform: true } });
  if (accounts.some(account => account.platform === "TIKTOK")) throw new DriveSwelloSettingsRefusal(BOOSTED_TIKTOK_DEFAULTS_REQUIRED);
}

type FolderSnapshot = {
  id: string; userId: string; campaignId: string; updatedAt: Date;
  swelloUseAccountDefaults?: boolean | null; premiumRail: boolean | null; postToAccountIds: string[];
  igFacebookCrosspost?: boolean | null;
  swelloTrialReel?: boolean | null;
  tiktokSoundUrl?: string | null;
};

/** Same user/campaign lock order as manual settings. Do not hold locks over Drive I/O. */
export async function lockDriveFolderInTx(tx: Prisma.TransactionClient, input: {
  userId: string; campaignId: string; existing: FolderSnapshot | null;
}) {
  await tx.$queryRaw`SELECT id FROM "User" WHERE id=${input.userId} FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM "Campaign" WHERE id=${input.campaignId} FOR UPDATE`;
  if (input.existing) await tx.$queryRaw`SELECT id FROM "DriveWatchFolder" WHERE id=${input.existing.id} AND "campaignId"=${input.campaignId} FOR UPDATE`;
  const current = input.existing ? await tx.driveWatchFolder.findUnique({ where: { id: input.existing.id, campaignId: input.campaignId, userId: input.userId } }) : null;
  if (input.existing ? !current || current.id !== input.existing.id || current.userId !== input.userId || current.updatedAt.getTime() !== input.existing.updatedAt.getTime() : current !== null) {
    throw new DriveSwelloSettingsRefusal("Drive settings changed during this operation. Please retry.");
  }
  return current;
}

export async function validateDriveSwelloSettingsInTx(tx: Prisma.TransactionClient, input: {
  userId: string; campaignId: string; existing: FolderSnapshot | null; data: Record<string, unknown>;
}) {
  const current = await lockDriveFolderInTx(tx, input);
  const effective = { ...current, ...input.data };
  if (effective.tiktokSoundUrl != null) {
    if (effective.swelloUseAccountDefaults !== true || !tikTokSoundUrlSchema.safeParse(effective.tiktokSoundUrl).success) throw new DriveSwelloSettingsRefusal("A TikTok sound needs \"Use this account's posting defaults\" turned on and a TikTok music link.");
    if (current?.tiktokSoundUrl && input.data.tiktokSoundUrl === undefined) {
      const scopeChanged = ["folderId", "readyFolderId", "rawFolderId", "premiumRail"].some(key => key in input.data && input.data[key] !== current[key as keyof typeof current]) ||
        (input.data.postToAccountIds !== undefined && JSON.stringify([...(input.data.postToAccountIds as string[])].sort()) !== JSON.stringify([...current.postToAccountIds].sort()));
      if (scopeChanged || current.swelloUseAccountDefaults !== true) throw new DriveSwelloSettingsRefusal("Choose or clear the TikTok sound again when changing its folder, accounts, or rail.");
    }
  }
  if (!hasExplicitSwelloIntent(effective)) return;
  // Stopping imports must remain possible after capability loss.
  if (current && hasExplicitSwelloIntent(current) && input.data.isActive === false && Object.keys(input.data).every(key => key === "isActive")) return;
  if (effective.swelloUseAccountDefaults === true && (effective.tiktokIsBrandOrganic === true || effective.tiktokIsBrandedContent === true)) throw new DriveSwelloSettingsRefusal("Turn off the commercial disclosures before you turn on \"Use this account's posting defaults\".");
  const campaign = await tx.campaign.findUnique({ where: { id: input.campaignId } });
  const premiumRail = stampPremiumRail(campaign?.fulfilment === "BOOSTED", effective.premiumRail as boolean | null);
  const ids = effective.postToAccountIds as string[];
  const accounts = await tx.connectedAccount.findMany({ where: { id: { in: ids }, userId: input.userId, campaignId: input.campaignId, disconnectedAt: null }, select: { id: true, platform: true, provider: true } });
  if (accounts.length !== new Set(ids).size) throw new DriveSwelloSettingsRefusal();
  const tiktok = effective.swelloUseAccountDefaults === true ? accounts.filter(account => account.platform === "TIKTOK") : [];
  const instagram = typeof effective.igFacebookCrosspost === "boolean" ? accounts.filter(account => account.platform === "INSTAGRAM") : [];
  if ((effective.swelloUseAccountDefaults === true && !tiktok.length) || (typeof effective.igFacebookCrosspost === "boolean" && !instagram.length) || [...tiktok, ...instagram].some(account => account.provider !== "PARTNER")) throw new DriveSwelloSettingsRefusal("Every selected account must be connected for Boosted posting. One folder can't mix Boosted posting and normal posting accounts. Remove the other accounts, or switch this folder to normal posting.");
  try {
    await lockSwelloTikTokDefaultsInTx(tx, { userId: input.userId, campaignId: input.campaignId, premiumRail, accountIds: tiktok.map(account => account.id) });
    await lockSwelloInstagramInTx(tx, { userId: input.userId, campaignId: input.campaignId, premiumRail, accountIds: instagram.map(account => account.id), settings: Object.fromEntries(instagram.map(account => [account.id, { mode: "SWELLO", facebookCrosspost: effective.igFacebookCrosspost as boolean, ...(effective.swelloTrialReel === true ? { trialReel: true } : {}) }])) });
  } catch (error) {
    if (error instanceof SwelloTikTokSettingsRefusal) throw new DriveSwelloSettingsRefusal();
    throw error;
  }
  const available = await tx.swelloAccountMapping.count({ where: { connectedAccountId: { in: [...tiktok, ...instagram].map(account => account.id) }, schedulable: true } });
  if (available !== tiktok.length + instagram.length) throw new DriveSwelloSettingsRefusal();
}

/** Imports retain consent even after capability loss. Authorization owns the
 * later refusal/debit; this lock only verifies that saved intent did not change. */
export async function lockDriveImportSettingsInTx(tx: Prisma.TransactionClient, folder: FolderSnapshot) {
  const current = await lockDriveFolderInTx(tx, { userId: folder.userId, campaignId: folder.campaignId, existing: folder });
  const campaign = await tx.campaign.findUnique({ where: { id: folder.campaignId } });
  if (!current?.isActive || !campaign || campaign.userId !== folder.userId || campaign.archivedAt ||
      current.swelloUseAccountDefaults !== folder.swelloUseAccountDefaults ||
      current.igFacebookCrosspost !== folder.igFacebookCrosspost ||
      (current.swelloTrialReel ?? null) !== (folder.swelloTrialReel ?? null) ||
      (current.tiktokSoundUrl ?? null) !== (folder.tiktokSoundUrl ?? null) ||
      current.premiumRail !== folder.premiumRail ||
      JSON.stringify(current.postToAccountIds) !== JSON.stringify(folder.postToAccountIds) ||
      (hasExplicitSwelloIntent(folder) && !stampPremiumRail(campaign.fulfilment === "BOOSTED", current.premiumRail))) {
    throw new DriveSwelloSettingsRefusal("Drive ownership, rail or settings changed during import. Import remains blocked.");
  }
  for (const accountId of [...folder.postToAccountIds].sort()) {
    await tx.$queryRaw`SELECT id FROM "ConnectedAccount" WHERE id=${accountId} FOR UPDATE`;
  }
  const accounts = await tx.connectedAccount.findMany({ where: {
    id: { in: folder.postToAccountIds }, userId: folder.userId, disconnectedAt: null,
    campaignId: folder.campaignId,
    ...sameRailWhere(!stampPremiumRail(campaign.fulfilment === "BOOSTED", current.premiumRail)),
  }, select: { id: true, platform: true, username: true } });
  if (accounts.length !== new Set(folder.postToAccountIds).size) {
    if (hasExplicitSwelloIntent(folder)) return [];
    throw new DriveSwelloSettingsRefusal("Drive posting accounts changed during import. Please review the folder settings.");
  }
  return accounts;
}
