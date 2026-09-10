import { expect, it } from "vitest";
import { manualTikTokSettingsSchema, manualTikTokTargetFields, tikTokSoundUrlSchema } from "../tiktok-sound-settings";
import { tikTokSettingsSchema } from "../tiktok-settings";
const sound = "https://www.tiktok.com/music/synthetic-1234567890";
const native = { privacyLevel: "PUBLIC_TO_EVERYONE" as const, allowComment: false, allowDuet: false, allowStitch: false, disclosureEnabled: false, isBrandOrganic: false, isBrandedContent: false };
it.each([` ${sound}`, `${sound} `, "https://www.tiktok.com:443/music/synthetic-1234567890", "https://www.tiktok.com/ignored/../music/synthetic-1234567890"])("rejects noncanonical raw spelling %s", value => {
  expect(tikTokSoundUrlSchema.safeParse(value).success).toBe(false);
});
it("retains the exact canonical link and rejects an explicitly empty sound", () => {
  expect(tikTokSoundUrlSchema.parse(sound)).toBe(sound);
  expect(manualTikTokSettingsSchema.safeParse({ mode: "SWELLO_ACCOUNT_DEFAULTS", soundUrl: "" }).success).toBe(false);
});
it("distinguishes omission, explicit removal and native revocation", () => {
  expect(manualTikTokTargetFields(manualTikTokSettingsSchema.parse({ mode: "SWELLO_ACCOUNT_DEFAULTS" }))).not.toHaveProperty("tiktokSoundUrl");
  expect(manualTikTokTargetFields(manualTikTokSettingsSchema.parse({ mode: "SWELLO_ACCOUNT_DEFAULTS", soundUrl: null }))).toEqual({ swelloUseAccountDefaults: true, tiktokSoundUrl: null });
  expect(manualTikTokTargetFields(manualTikTokSettingsSchema.parse({ mode: "SWELLO_ACCOUNT_DEFAULTS", soundUrl: sound }))).toEqual({ swelloUseAccountDefaults: true, tiktokSoundUrl: sound });
  expect(manualTikTokTargetFields(native)).toMatchObject({ swelloUseAccountDefaults: false, tiktokSoundUrl: null });
});
it("never expands the Drive contract or strips sound from native requests", () => {
  expect(tikTokSettingsSchema.safeParse({ mode: "SWELLO_ACCOUNT_DEFAULTS", soundUrl: sound }).success).toBe(false);
  expect(manualTikTokSettingsSchema.safeParse({ ...native, soundUrl: sound }).success).toBe(false);
});
it.each(["http://www.tiktok.com/music/synthetic-123", "https://evil.invalid/music/synthetic-123", "https://www.tiktok.com.evil.invalid/music/synthetic-123", "https://user:pass@www.tiktok.com/music/synthetic-123", "https://www.tiktok.com/@user/video/123", "https://www.tiktok.com/music/synthetic-123?offset=5", "https://www.tiktok.com/music/synthetic-123#fragment", "https://www.tiktok.com:444/music/synthetic-123"])("rejects noncanonical sound %s", value => {
  expect(tikTokSoundUrlSchema.safeParse(value).success).toBe(false);
});
