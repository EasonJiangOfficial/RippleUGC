/**
 * Tests for the Instagram branch of the worker publish dispatch
 * (worker/index.ts, the `instagram:` option in the publishForAccount call).
 *
 * The worker logic is byte-mirrored here so the test catches drift without
 * spinning up BullMQ / Redis / Prisma — same convention as
 * youtube-dispatch.test.ts.
 *
 * Unlike TikTok/YouTube there is NO legacy-row guard to test: the trial
 * flag is optional, and a null column is the VALID "normal reel" default —
 * every pre-feature row must keep publishing unchanged. What we assert:
 *
 *  1. PublishOptions.instagram is built ONLY for INSTAGRAM accounts with a
 *     non-null igTrialReelType column.
 *  2. A null/empty column → undefined (normal reel; legacy rows safe).
 *  3. A set column on a non-IG account → undefined (no cross-platform leak,
 *     even if a malformed row ever carried the column).
 */
import { describe, it, expect } from "vitest";
import type { IgTrialReelType } from "@/lib/providers/types";

// ─── PostTarget/account-shaped fixtures ──────────────────────────────────────
interface IgTarget {
  igTrialReelType: string | null;
}
type PlatformLike = "INSTAGRAM" | "TIKTOK" | "YOUTUBE";

// ─── Mirror of worker/index.ts: building PublishOptions.instagram ────────────
function buildInstagramPublishOptions(
  platform: PlatformLike,
  target: IgTarget,
  premiumRail = false,
): { trialReelType: IgTrialReelType } | undefined {
  return platform === "INSTAGRAM" && target.igTrialReelType && !premiumRail
    ? {
        trialReelType: target.igTrialReelType as IgTrialReelType,
      }
    : undefined;
}

describe("worker dispatch — PublishOptions.instagram", () => {
  it("builds { trialReelType: 'manual' } for an IG target with the column set", () => {
    expect(
      buildInstagramPublishOptions("INSTAGRAM", { igTrialReelType: "manual" }),
    ).toEqual({ trialReelType: "manual" });
  });

  it("builds { trialReelType: 'performance' } for the performance strategy", () => {
    expect(
      buildInstagramPublishOptions("INSTAGRAM", {
        igTrialReelType: "performance",
      }),
    ).toEqual({ trialReelType: "performance" });
  });

  it("returns undefined for a null column — legacy + normal-reel rows publish unchanged", () => {
    expect(
      buildInstagramPublishOptions("INSTAGRAM", { igTrialReelType: null }),
    ).toBeUndefined();
  });

  it("returns undefined for an empty-string column (malformed row → safe normal reel)", () => {
    expect(
      buildInstagramPublishOptions("INSTAGRAM", { igTrialReelType: "" }),
    ).toBeUndefined();
  });

  it("returns undefined for a TIKTOK account even if the column is somehow set", () => {
    expect(
      buildInstagramPublishOptions("TIKTOK", { igTrialReelType: "manual" }),
    ).toBeUndefined();
  });

  it("returns undefined for a YOUTUBE account even if the column is somehow set", () => {
    expect(
      buildInstagramPublishOptions("YOUTUBE", {
        igTrialReelType: "performance",
      }),
    ).toBeUndefined();
  });

  it("returns undefined on boosted / phone posting even if the column is set", () => {
    expect(
      buildInstagramPublishOptions(
        "INSTAGRAM",
        { igTrialReelType: "manual" },
        true,
      ),
    ).toBeUndefined();
  });

  it("each target builds its own independent options object (no cross-talk)", () => {
    const a = buildInstagramPublishOptions("INSTAGRAM", {
      igTrialReelType: "manual",
    });
    const b = buildInstagramPublishOptions("INSTAGRAM", {
      igTrialReelType: "manual",
    });
    expect(a).toEqual(b);
    expect(a).not.toBe(b); // distinct object instances per publish call
  });
});
