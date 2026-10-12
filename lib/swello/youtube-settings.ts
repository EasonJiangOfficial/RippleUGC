import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { isValidYouTubeCategoryId } from "@/lib/youtube/categories";
import { resolveYouTubeTitle, type YouTubeTitleSources } from "@/lib/planner/youtube-title";
import { lockSwelloTikTokDefaultsInTx, SwelloTikTokSettingsRefusal } from "./tiktok-settings";

export const swelloYouTubeDefaultsSchema = z.object({
  mode: z.literal("SWELLO_ACCOUNT_DEFAULTS"),
  // Absent = follow the caption; the schedule snapshot derives it.
  title: z.string().trim().min(1).max(100).optional(),
  madeForKids: z.literal(false),
}).strict();
const native = z.object({ title: z.string().trim().min(1).max(100), privacy: z.enum(["public", "unlisted", "private"]), madeForKids: z.boolean(), mode: z.never().optional() });
export const youtubeCreateSettingsSchema = z.union([swelloYouTubeDefaultsSchema, native.extend({ categoryId: z.string().min(1).refine(isValidYouTubeCategoryId, "Unknown YouTube category") })]);
export const youtubePatchSettingsSchema = z.union([swelloYouTubeDefaultsSchema, native.extend({ categoryId: z.string().min(1).optional() })]);
export type YouTubePostInput = z.infer<typeof youtubePatchSettingsSchema>;
export const usesSwelloYouTubeDefaults = (value: unknown): value is z.infer<typeof swelloYouTubeDefaultsSchema> => !!value && typeof value === "object" && "mode" in value && value.mode === "SWELLO_ACCOUNT_DEFAULTS";
/** `sources` is what a boosted title follows: the post's caption, else its video filename. */
export function youtubeTargetFields(value: YouTubePostInput, sources: YouTubeTitleSources) {
  // The explicit mode confirms public/not-for-kids. Retain native privacy and
  // category preferences; the immutable snapshot records their supersession.
  // A title equal to the caption-derived one is stored NULL, so it keeps following.
  return usesSwelloYouTubeDefaults(value) ? { swelloUseAccountDefaults: true, youtubeTitle: value.title && value.title !== resolveYouTubeTitle(sources) ? value.title : null, youtubeMadeForKids: false } : {
    swelloUseAccountDefaults: false, youtubeTitle: value.title, youtubePrivacy: value.privacy, youtubeMadeForKids: value.madeForKids,
    ...(value.categoryId ? { youtubeCategoryId: value.categoryId } : {}),
  };
}
export function swelloYouTubeDefaultsAccountIds(settings: Record<string, YouTubePostInput> | undefined, selectedIds: readonly string[]) {
  const ids = Object.entries(settings ?? {}).filter(([, value]) => usesSwelloYouTubeDefaults(value)).map(([id]) => id).sort();
  if (ids.some(id => !selectedIds.includes(id))) throw new SwelloTikTokSettingsRefusal();
  return ids;
}
export const lockSwelloYouTubeDefaultsInTx = (tx: Prisma.TransactionClient, input: Omit<Parameters<typeof lockSwelloTikTokDefaultsInTx>[1], "platform">) => lockSwelloTikTokDefaultsInTx(tx, { ...input, platform: "YOUTUBE" });
