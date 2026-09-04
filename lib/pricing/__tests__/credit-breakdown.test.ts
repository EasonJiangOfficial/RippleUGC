/**
 * The credits tooltip's arithmetic, checked against the REAL constants.
 *
 * ⚠️ EVERY EXPECTATION HERE IS DERIVED, and that is the point of the file. A
 * test that asserted `fullVideos === 16` would pass a rate change that silently
 * made the tooltip wrong; these assert the RELATIONSHIP (an edit plus N
 * platform targets, floored against the allotment) so the only way to break
 * them is to break the arithmetic itself.
 */
import { describe, it, expect } from "vitest";

import {
  BREAKDOWN_PLATFORMS,
  creditBreakdown,
  creditsPerBoostedVideo,
  creditsPerFullVideo,
} from "@/lib/pricing/credit-breakdown";
import {
  CREDIT_METERED_PLANS,
  MONTHLY_CREDIT_ALLOTMENT,
} from "@/lib/credits/plans";
import {
  DEFAULT_PLATFORM_COUNT,
  MAX_PLATFORMS_PER_POST,
} from "@/lib/credits/packs";
import { priceCredits } from "@/lib/credits/rates";
import { PLAN_LIMITS } from "@/lib/plan-features";

describe("the per-video prices come from the ledger's own rate table", () => {
  it("a boosted-only video is one PREMIUM_POST per platform, and nothing else", () => {
    for (let p = 1; p <= MAX_PLATFORMS_PER_POST; p++) {
      expect(creditsPerBoostedVideo(p)).toBe(priceCredits("PREMIUM_POST", p));
    }
  });

  it("a full video adds ONE edit, never one per platform", () => {
    for (let p = 1; p <= MAX_PLATFORMS_PER_POST; p++) {
      expect(creditsPerFullVideo(p)).toBe(
        priceCredits("EDIT") + priceCredits("PREMIUM_POST", p),
      );
      // The failure this pins: EDIT multiplied by fan-out. At 3 platforms that
      // would be 12 + 1.5 rather than 4 + 1.5. ⚠️ ONLY ABOVE ONE PLATFORM —
      // at p = 1 the two expressions are the same number by definition, so
      // asserting a strict inequality there would be asserting nothing.
      if (p > 1) {
        expect(creditsPerFullVideo(p)).toBeLessThan(
          priceCredits("EDIT") * p + priceCredits("PREMIUM_POST", p),
        );
      }
    }
  });

  it("quotes the same platform count /credits and the recommender price against", () => {
    expect(BREAKDOWN_PLATFORMS).toBe(DEFAULT_PLATFORM_COUNT);
    // The owner asked for "3 platforms" and this is where that 3 comes from.
    expect(BREAKDOWN_PLATFORMS).toBe(3);
  });

  it("an absent, zero or oversized platform count never prices nonsense", () => {
    expect(creditsPerBoostedVideo()).toBe(
      creditsPerBoostedVideo(DEFAULT_PLATFORM_COUNT),
    );
    expect(creditsPerBoostedVideo(0)).toBe(
      creditsPerBoostedVideo(DEFAULT_PLATFORM_COUNT),
    );
    expect(creditsPerBoostedVideo(99)).toBe(
      creditsPerBoostedVideo(MAX_PLATFORMS_PER_POST),
    );
  });
});

describe("a plan's allotment, said in videos", () => {
  it.each(CREDIT_METERED_PLANS)(
    "%s floors both counts against its real allotment",
    (plan) => {
      const b = creditBreakdown(plan);
      expect(b.credits).toBe(MONTHLY_CREDIT_ALLOTMENT[plan]);
      expect(b.platforms).toBe(DEFAULT_PLATFORM_COUNT);
      expect(b.fullVideos).toBe(
        Math.floor(b.credits / creditsPerFullVideo(b.platforms)),
      );
      expect(b.boostOnlyVideos).toBe(
        Math.floor(b.credits / creditsPerBoostedVideo(b.platforms)),
      );
    },
  );

  it.each(CREDIT_METERED_PLANS)(
    "%s never quotes a count the allotment cannot actually pay for",
    (plan) => {
      const b = creditBreakdown(plan);
      expect(b.fullVideos * creditsPerFullVideo(b.platforms)).toBeLessThanOrEqual(
        b.credits,
      );
      expect(
        b.boostOnlyVideos * creditsPerBoostedVideo(b.platforms),
      ).toBeLessThanOrEqual(b.credits);
    },
  );

  it("editing is the expensive half, so boost-only always buys more videos", () => {
    for (const plan of CREDIT_METERED_PLANS) {
      const b = creditBreakdown(plan);
      expect(b.boostOnlyVideos).toBeGreaterThan(b.fullVideos);
    }
  });

  it("MAX buys more of both than PRO, because it is the bigger allotment", () => {
    const pro = creditBreakdown("PRO");
    const max = creditBreakdown("MAX");
    expect(max.fullVideos).toBeGreaterThan(pro.fullVideos);
    expect(max.boostOnlyVideos).toBeGreaterThan(pro.boostOnlyVideos);
  });

  it.each(CREDIT_METERED_PLANS)(
    "%s carries the FREE API ceiling from the same record the publisher enforces",
    (plan) => {
      expect(creditBreakdown(plan).freePostsPerDay).toBe(
        PLAN_LIMITS[plan.toLowerCase() as "pro" | "max"].postsPerDay,
      );
    },
  );

  it("⛔ the free rail has no credit price to quote, at any version", () => {
    // The owner's *"it doesn't cost any credits"*, asserted rather than
    // written into copy: `POST` is not priced in the current table, so asking
    // for its price THROWS instead of resolving to some number this tooltip
    // could accidentally print.
    expect(() =>
      // @ts-expect-error POST is not a CurrentBillableAction — that IS the guarantee.
      priceCredits("POST", 1),
    ).toThrow();
  });
});
