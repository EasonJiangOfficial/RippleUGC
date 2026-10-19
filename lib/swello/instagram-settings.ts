import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { lockSwelloTikTokDefaultsInTx, SwelloTikTokSettingsRefusal } from "./tiktok-settings";

// C1: a trial reel is an explicit per-target choice (Swello's trial_reel).
// facebookCrosspost stays a required boolean, so it is always explicit with it.
export const swelloInstagramSettingsSchema = z.object({ mode: z.literal("SWELLO"), facebookCrosspost: z.boolean(), trialReel: z.boolean().optional() }).strict();
export const instagramSettingsSchema = z.union([
  swelloInstagramSettingsSchema,
  z.object({ trialReel: z.boolean(), trialReelType: z.enum(["manual", "performance"]), mode: z.never().optional(), facebookCrosspost: z.never().optional() }),
]);
export type InstagramPostInput = z.infer<typeof instagramSettingsSchema>;
export const usesSwelloInstagram = (value: unknown): value is z.infer<typeof swelloInstagramSettingsSchema> =>
  !!value && typeof value === "object" && "mode" in value && value.mode === "SWELLO";
export function instagramTargetFields(
  value: InstagramPostInput,
  opts?: { boosted?: boolean },
) {
  // Explicit Swello means a standard Reel. Keep native Trial Reel preferences
  // stored for a later native save; they are not provider capabilities.
  // swelloTrialReel: only true is consent; anything else clears it (D4).
  if (usesSwelloInstagram(value)) return { igFacebookCrosspost: value.facebookCrosspost, swelloTrialReel: value.trialReel === true ? true : null };
  // Boosted / phone posting cannot publish Instagram Trial Reels.
  if (opts?.boosted) return { igFacebookCrosspost: null, igTrialReelType: null };
  return {
    igFacebookCrosspost: null, igTrialReelType: value.trialReel ? value.trialReelType : null,
  };
}
export function swelloInstagramAccountIds(settings: Record<string, InstagramPostInput> | undefined, selectedIds: readonly string[]) {
  const ids = Object.entries(settings ?? {}).filter(([, value]) => usesSwelloInstagram(value)).map(([id]) => id).sort();
  if (ids.some(id => !selectedIds.includes(id))) throw new SwelloTikTokSettingsRefusal();
  return ids;
}
export async function lockSwelloInstagramInTx(tx: Prisma.TransactionClient, input: Omit<Parameters<typeof lockSwelloTikTokDefaultsInTx>[1], "platform" | "requireFacebookLinked" | "requireTrialReelEligible"> & { settings: Record<string, InstagramPostInput> }) {
  for (const accountId of [...input.accountIds].sort()) {
    const settings = input.settings[accountId];
    if (!usesSwelloInstagram(settings)) throw new SwelloTikTokSettingsRefusal();
    await lockSwelloTikTokDefaultsInTx(tx, { ...input, accountIds: [accountId], platform: "INSTAGRAM", requireFacebookLinked: settings.facebookCrosspost, requireTrialReelEligible: settings.trialReel === true });
  }
}

/** Null means no explicit choice. False is just as binding as true. */
export const hasExplicitSwelloIntent = (target: { swelloUseAccountDefaults?: boolean | null; igFacebookCrosspost?: boolean | null }) =>
  target.swelloUseAccountDefaults === true || typeof target.igFacebookCrosspost === "boolean";
export const explicitSwelloIntentWhere = { OR: [{ swelloUseAccountDefaults: true }, { igFacebookCrosspost: { not: null } }] } satisfies Prisma.PostTargetWhereInput;
