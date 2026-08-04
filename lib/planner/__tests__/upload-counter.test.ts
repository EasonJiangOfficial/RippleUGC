/**
 * `shouldShowLegacyUploadMeter` (lib/planner/upload-counter.ts) — the
 * predicate that decides whether /posts/create renders the legacy "Videos
 * today X/10" pill.
 *
 * The bug this pins: a credit-metered creator (PRO/MAX, Hyper Credits) was
 * shown the OLD daily-quota pill regardless of plan — a flat contradiction
 * with the engine, which already knows `creditMetered` (lib/plan.ts
 * getPlanStatus, lib/credits/plans.ts isCreditMeteredPlan). The pill must
 * show ONLY for a non-credit-metered plan (LITE/FREE) that actually has an
 * upload limit; a credit-metered plan must never see it, uploadLimit or not.
 *
 * Pure function — no React, no DOM.
 */
import { describe, it, expect } from "vitest";
import { shouldShowLegacyUploadMeter, type UploadLimit } from "@/lib/planner/upload-counter";

const limit: UploadLimit = { today: 2, limit: 10 };

describe("shouldShowLegacyUploadMeter", () => {
  it("shows the legacy pill for a non-credit-metered plan with a limit (LITE/FREE)", () => {
    expect(shouldShowLegacyUploadMeter(false, limit)).toBe(true);
  });

  it("hides the legacy pill for a credit-metered plan, even with an upload limit present", () => {
    expect(shouldShowLegacyUploadMeter(true, limit)).toBe(false);
  });

  it("hides the legacy pill when there is no upload limit yet (still loading)", () => {
    expect(shouldShowLegacyUploadMeter(false, null)).toBe(false);
  });

  it("hides the legacy pill for a credit-metered plan with no upload limit", () => {
    expect(shouldShowLegacyUploadMeter(true, null)).toBe(false);
  });
});
