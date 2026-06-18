/**
 * Unit tests for the NEW `profileCuration` field on `PortfolioFormSchema`
 * (`lib/portfolio/schema.ts`).
 *
 * Why this field is delicate: it is OPTIONAL and OMITTED (not defaulted) ON
 * PURPOSE — a portfolio that never curated must keep parsing to the exact same
 * formData JSON as before this feature shipped, so the worker's brief hash
 * stays stable (byte-identical rebuilds + skill-output cache). These tests pin:
 *  - a brief WITHOUT profileCuration parses and the key is ABSENT (not
 *    null/defaulted) → brief-hash stability,
 *  - WHEN present, the inner arrays default to [] and respect their caps
 *    (12 posts / maxHandles accounts / maxBrands brand keys),
 *  - per-id length caps (64 / 64 / 120) and non-empty entry rejection.
 *
 * Pure schema test — no prisma, no mocks (mirrors the existing schema specs).
 */
import { describe, it, expect } from "vitest";
import {
  PortfolioFormSchema,
  PORTFOLIO_LIMITS,
} from "@/lib/portfolio/schema";

/** A minimal, schema-VALID brief. `profileCuration` is added per-test. */
function baseBrief(over: Record<string, unknown> = {}) {
  return {
    email: "creator@example.com",
    displayName: "Katie",
    preferredSlug: "katie",
    niches: ["beauty"],
    handles: [{ platform: "INSTAGRAM", handle: "katie" }],
    ...over,
  };
}

describe("PortfolioFormSchema · profileCuration omission (brief-hash stability)", () => {
  it("parses a brief with NO profileCuration", () => {
    const parsed = PortfolioFormSchema.safeParse(baseBrief());
    expect(parsed.success).toBe(true);
  });

  it("leaves profileCuration ABSENT (never null/defaulted) when omitted", () => {
    const parsed = PortfolioFormSchema.parse(baseBrief());
    // The key must NOT materialize — a defaulted {} would change the JSON and
    // bust the worker's byte-identical brief hash.
    expect("profileCuration" in parsed).toBe(false);
    expect(parsed.profileCuration).toBeUndefined();
  });

  it("a brief that never curated round-trips to the SAME JSON (no new keys)", () => {
    const input = baseBrief();
    const before = JSON.stringify(input);
    const parsed = PortfolioFormSchema.parse(input);
    // profileCuration must not appear in the serialized output.
    expect(JSON.stringify(parsed)).not.toContain("profileCuration");
    // Sanity: the input we passed also never mentioned it.
    expect(before).not.toContain("profileCuration");
  });
});

describe("PortfolioFormSchema · profileCuration defaults", () => {
  it("defaults the inner arrays to [] when an empty object is given", () => {
    const parsed = PortfolioFormSchema.parse(
      baseBrief({ profileCuration: {} }),
    );
    expect(parsed.profileCuration).toEqual({
      featuredPostIds: [],
      featuredAccountIds: [],
      featuredBrandIds: [],
    });
  });

  it("preserves provided ids in order", () => {
    const parsed = PortfolioFormSchema.parse(
      baseBrief({
        profileCuration: {
          featuredPostIds: ["p2", "p1"],
          featuredAccountIds: ["a1"],
          featuredBrandIds: ["TurboAI"],
        },
      }),
    );
    expect(parsed.profileCuration?.featuredPostIds).toEqual(["p2", "p1"]);
    expect(parsed.profileCuration?.featuredAccountIds).toEqual(["a1"]);
    expect(parsed.profileCuration?.featuredBrandIds).toEqual(["TurboAI"]);
  });
});

describe("PortfolioFormSchema · profileCuration caps", () => {
  it("accepts exactly 12 featuredPostIds (the cap)", () => {
    const featuredPostIds = Array.from({ length: 12 }, (_, i) => `p${i}`);
    const parsed = PortfolioFormSchema.safeParse(
      baseBrief({ profileCuration: { featuredPostIds } }),
    );
    expect(parsed.success).toBe(true);
  });

  it("rejects 13 featuredPostIds (over the 12 cap)", () => {
    const featuredPostIds = Array.from({ length: 13 }, (_, i) => `p${i}`);
    const parsed = PortfolioFormSchema.safeParse(
      baseBrief({ profileCuration: { featuredPostIds } }),
    );
    expect(parsed.success).toBe(false);
  });

  it("rejects featuredAccountIds over maxHandles", () => {
    const featuredAccountIds = Array.from(
      { length: PORTFOLIO_LIMITS.maxHandles + 1 },
      (_, i) => `a${i}`,
    );
    const parsed = PortfolioFormSchema.safeParse(
      baseBrief({ profileCuration: { featuredAccountIds } }),
    );
    expect(parsed.success).toBe(false);
  });

  it("rejects featuredBrandIds over maxBrands", () => {
    const featuredBrandIds = Array.from(
      { length: PORTFOLIO_LIMITS.maxBrands + 1 },
      (_, i) => `b${i}`,
    );
    const parsed = PortfolioFormSchema.safeParse(
      baseBrief({ profileCuration: { featuredBrandIds } }),
    );
    expect(parsed.success).toBe(false);
  });
});

describe("PortfolioFormSchema · profileCuration per-id constraints", () => {
  it("rejects an empty-string post id (min 1)", () => {
    const parsed = PortfolioFormSchema.safeParse(
      baseBrief({ profileCuration: { featuredPostIds: [""] } }),
    );
    expect(parsed.success).toBe(false);
  });

  it("rejects a post/account id over 64 chars", () => {
    const tooLong = "x".repeat(65);
    expect(
      PortfolioFormSchema.safeParse(
        baseBrief({ profileCuration: { featuredPostIds: [tooLong] } }),
      ).success,
    ).toBe(false);
    expect(
      PortfolioFormSchema.safeParse(
        baseBrief({ profileCuration: { featuredAccountIds: [tooLong] } }),
      ).success,
    ).toBe(false);
  });

  it("accepts a brand key up to 120 chars but rejects 121", () => {
    expect(
      PortfolioFormSchema.safeParse(
        baseBrief({ profileCuration: { featuredBrandIds: ["x".repeat(120)] } }),
      ).success,
    ).toBe(true);
    expect(
      PortfolioFormSchema.safeParse(
        baseBrief({ profileCuration: { featuredBrandIds: ["x".repeat(121)] } }),
      ).success,
    ).toBe(false);
  });
});
