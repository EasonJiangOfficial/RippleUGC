import { expect, it } from "vitest";
import { youtubeCreateSettingsSchema, youtubePatchSettingsSchema, youtubeTargetFields } from "../youtube-settings";

const sources = { caption: "Hello world\ncaption", videoName: "clip-3.mp4" };
it("requires explicit not-for-kids consent and rejects mixed/unknown provider settings", () => {
  const valid = { mode: "SWELLO_ACCOUNT_DEFAULTS", title: "A title", madeForKids: false };
  expect(youtubeCreateSettingsSchema.parse(valid)).toEqual(valid);
  for (const bad of [{ ...valid, madeForKids: true }, { mode: valid.mode, title: valid.title }, { ...valid, categoryId: "22" }, { ...valid, privacy: "private" }, { ...valid, mode: "UNKNOWN" }, { ...valid, title: "x".repeat(101) }]) expect(youtubeCreateSettingsSchema.safeParse(bad).success).toBe(false);
});
it("Swello mode with no title parses on create and patch, and stores NULL (follow the caption)", () => {
  const followed = { mode: "SWELLO_ACCOUNT_DEFAULTS", madeForKids: false };
  expect(youtubeCreateSettingsSchema.parse(followed)).toEqual(followed);
  expect(youtubeTargetFields(youtubePatchSettingsSchema.parse(followed), sources)).toEqual({ swelloUseAccountDefaults: true, youtubeTitle: null, youtubeMadeForKids: false });
});
it("a title equal to the caption-derived title is stored NULL; a different title is kept", () => {
  const swello = (title: string, from = sources) => youtubeTargetFields(youtubeCreateSettingsSchema.parse({ mode: "SWELLO_ACCOUNT_DEFAULTS", title, madeForKids: false }), from);
  expect(swello("Hello world caption")).toEqual({ swelloUseAccountDefaults: true, youtubeTitle: null, youtubeMadeForKids: false });
  expect(swello("My own title")).toEqual({ swelloUseAccountDefaults: true, youtubeTitle: "My own title", youtubeMadeForKids: false });
  // With no caption the derived title is the filename without its extension.
  expect(swello("clip-3", { caption: "", videoName: "clip-3.mp4" })).toMatchObject({ youtubeTitle: null });
  expect(swello("clip-3")).toMatchObject({ youtubeTitle: "clip-3" });
});
it("keeps native create/patch category requirements and revokes consent on native writes", () => {
  const native = { title: "Native", privacy: "private", madeForKids: true };
  expect(youtubeCreateSettingsSchema.safeParse(native).success).toBe(false);
  expect(youtubeCreateSettingsSchema.safeParse({ privacy: "public", madeForKids: false, categoryId: "22" }).success).toBe(false);
  expect(youtubePatchSettingsSchema.safeParse(native).success).toBe(true);
  expect(youtubeTargetFields(youtubePatchSettingsSchema.parse(native), sources)).toMatchObject({ swelloUseAccountDefaults: false, youtubePrivacy: "private", youtubeMadeForKids: true });
  // Native is never normalized: a title equal to the caption is still stored.
  expect(youtubeTargetFields(youtubePatchSettingsSchema.parse({ ...native, title: "Hello world caption" }), sources)).toMatchObject({ youtubeTitle: "Hello world caption" });
});
