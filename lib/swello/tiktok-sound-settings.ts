import { z } from "zod";
import { nativeTikTokSettingsSchema, tikTokTargetFields, usesSwelloTikTokDefaults } from "./tiktok-settings";

// Manual posts only. Drive's separate consent contract does not accept sound.
export const tikTokSoundUrlSchema = z.string().max(2048).refine(value => {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname === "www.tiktok.com" && !url.port && !url.username && !url.password && !url.search && !url.hash && /^\/music\/[A-Za-z0-9_-]+-\d+\/?$/.test(url.pathname) && url.href === value;
  } catch { return false; }
}, "Use a canonical HTTPS TikTok music link.");
export const manualTikTokSettingsSchema = z.union([
  z.object({ mode: z.literal("SWELLO_ACCOUNT_DEFAULTS"), soundUrl: tikTokSoundUrlSchema.nullable().optional() }).strict(),
  nativeTikTokSettingsSchema.extend({ mode: z.never().optional(), soundUrl: z.never().optional() }),
]);
export function manualTikTokTargetFields(value: z.infer<typeof manualTikTokSettingsSchema>) {
  return { ...tikTokTargetFields(value), ...(usesSwelloTikTokDefaults(value)
    ? (value.soundUrl !== undefined ? { tiktokSoundUrl: value.soundUrl } : {})
    : { tiktokSoundUrl: null }) };
}
