import { expect, it } from "vitest";
import { youtubeCreateSettingsSchema, youtubePatchSettingsSchema, youtubeTargetFields } from "../youtube-settings";

it("requires explicit not-for-kids consent and rejects mixed/unknown provider settings", () => {
  const valid = { mode: "SWELLO_ACCOUNT_DEFAULTS", title: "A title", madeForKids: false };
  expect(youtubeCreateSettingsSchema.parse(valid)).toEqual(valid);
  for (const bad of [{ ...valid, madeForKids: true }, { mode: valid.mode, title: valid.title }, { ...valid, categoryId: "22" }, { ...valid, privacy: "private" }, { ...valid, mode: "UNKNOWN" }]) expect(youtubeCreateSettingsSchema.safeParse(bad).success).toBe(false);
});
it("keeps native create/patch category requirements and revokes consent on native writes", () => {
  const native = { title: "Native", privacy: "private", madeForKids: true };
  expect(youtubeCreateSettingsSchema.safeParse(native).success).toBe(false);
  expect(youtubePatchSettingsSchema.safeParse(native).success).toBe(true);
  expect(youtubeTargetFields(youtubePatchSettingsSchema.parse(native))).toMatchObject({ swelloUseAccountDefaults: false, youtubePrivacy: "private", youtubeMadeForKids: true });
});
