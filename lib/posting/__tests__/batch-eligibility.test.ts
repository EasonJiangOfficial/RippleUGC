import { describe, expect, it } from "vitest";
import { isBatchEligible } from "@/lib/posting/batch-eligibility";

const t = (provider: string, platform: string) =>
  ({ provider, platform }) as { provider: string; platform: any };

describe("isBatchEligible", () => {
  it("batches the common case: distinct platforms, all POST_FOR_ME", () => {
    expect(
      isBatchEligible([
        t("POST_FOR_ME", "INSTAGRAM"),
        t("POST_FOR_ME", "TIKTOK"),
        t("POST_FOR_ME", "YOUTUBE"),
      ]),
    ).toBe(true);
    expect(
      isBatchEligible([
        t("POST_FOR_ME", "INSTAGRAM"),
        t("POST_FOR_ME", "TIKTOK"),
      ]),
    ).toBe(true);
  });

  it("does NOT batch a single target", () => {
    expect(isBatchEligible([t("POST_FOR_ME", "INSTAGRAM")])).toBe(false);
    expect(isBatchEligible([])).toBe(false);
  });

  it("does NOT batch when a platform repeats (per-platform config collision)", () => {
    expect(
      isBatchEligible([
        t("POST_FOR_ME", "INSTAGRAM"),
        t("POST_FOR_ME", "INSTAGRAM"),
      ]),
    ).toBe(false);
    expect(
      isBatchEligible([
        t("POST_FOR_ME", "TIKTOK"),
        t("POST_FOR_ME", "YOUTUBE"),
        t("POST_FOR_ME", "TIKTOK"),
      ]),
    ).toBe(false);
  });

  it("does NOT batch when any target is a direct (non-PFM) provider", () => {
    expect(
      isBatchEligible([
        t("POST_FOR_ME", "INSTAGRAM"),
        t("META_DIRECT", "FACEBOOK"),
      ]),
    ).toBe(false);
    expect(
      isBatchEligible([
        t("TIKTOK_DIRECT", "TIKTOK"),
        t("YOUTUBE_DIRECT", "YOUTUBE"),
      ]),
    ).toBe(false);
  });
});
