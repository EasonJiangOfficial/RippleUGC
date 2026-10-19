import { expect, it } from "vitest";
import { hasExplicitSwelloIntent, instagramSettingsSchema, instagramTargetFields, swelloInstagramAccountIds } from "../instagram-settings";

it.each([false, true])("preserves explicit crosspost %s without overwriting native Trial Reel preferences", facebookCrosspost => {
  const value = instagramSettingsSchema.parse({ mode: "SWELLO", facebookCrosspost });
  expect(instagramTargetFields(value)).toEqual({ igFacebookCrosspost: facebookCrosspost, swelloTrialReel: null });
  expect(hasExplicitSwelloIntent(instagramTargetFields(value))).toBe(true);
});
it("native writes revoke explicit mode and restore native trial semantics", () => {
  expect(instagramTargetFields(instagramSettingsSchema.parse({ trialReel: true, trialReelType: "performance" }))).toEqual({ igFacebookCrosspost: null, igTrialReelType: "performance" });
  expect(instagramTargetFields(instagramSettingsSchema.parse({ trialReel: false, trialReelType: "manual" }))).toEqual({ igFacebookCrosspost: null, igTrialReelType: null });
  expect(hasExplicitSwelloIntent({ igFacebookCrosspost: null })).toBe(false);
});
it("boosted posting never persists Instagram Trial Reels", () => {
  expect(
    instagramTargetFields(
      instagramSettingsSchema.parse({ trialReel: true, trialReelType: "performance" }),
      { boosted: true },
    ),
  ).toEqual({ igFacebookCrosspost: null, igTrialReelType: null });
});
it.each([
  { mode: "SWELLO" }, { mode: "SWELLO", facebookCrosspost: "false" },
  { mode: "SWELLO", facebookCrosspost: false, trialReel: true, trialReelType: "manual" },
  { trialReel: false, trialReelType: "manual", facebookCrosspost: true },
  { mode: "unknown", trialReel: false, trialReelType: "manual" },
])("refuses ambiguous or mixed input %j", value => expect(instagramSettingsSchema.safeParse(value).success).toBe(false));
it("rejects explicit settings keyed to an unselected/non-Instagram account", () => {
  expect(() => swelloInstagramAccountIds({ other: { mode: "SWELLO", facebookCrosspost: false } }, ["owned"])).toThrow();
});
