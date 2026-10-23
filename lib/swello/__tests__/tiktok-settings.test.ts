import { expect, it } from "vitest";
import { tikTokSettingsSchema, tikTokTargetFields, swelloTikTokDefaultsAccountIds } from "../tiktok-settings";
const native = { privacyLevel: "PUBLIC_TO_EVERYONE" as const, allowComment: false, allowDuet: false, allowStitch: false, disclosureEnabled: false, isBrandOrganic: false, isBrandedContent: false };
it("accepts only a standalone explicit provider mode", () => {
  expect(tikTokSettingsSchema.safeParse({ mode: "SWELLO_ACCOUNT_DEFAULTS" }).success).toBe(true);
  for (const value of [{ mode: "SWELLO_ACCOUNT_DEFAULTS", ...native }, { mode: "UNKNOWN", ...native }, { mode: false }, {}]) expect(tikTokSettingsSchema.safeParse(value).success).toBe(false);
});
it("native false stays false and revokes consent", () => {
  expect(tikTokTargetFields(tikTokSettingsSchema.parse(native))).toMatchObject({ swelloUseAccountDefaults: false, tiktokAllowComment: false, tiktokAllowDuet: false, tiktokAllowStitch: false });
});
it("rejects a mode keyed to an unselected target", () => {
  expect(() => swelloTikTokDefaultsAccountIds({ foreign: { mode: "SWELLO_ACCOUNT_DEFAULTS" } }, ["owned"])).toThrow();
});
