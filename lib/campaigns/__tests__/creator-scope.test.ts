/**
 * Unit tests for the canonical org-root-vs-creator campaign discriminator
 * (dual-account F1). This predicate is the single gate that keeps a brand org's
 * ROOT program campaign out of the creator surface, so its truth table is
 * load-bearing for a money seam — test every shape exhaustively.
 */
import { describe, it, expect } from "vitest";
import {
  isOrgRootBrandCampaign,
  isCreatorScopedCampaign,
  assertCreatorScopedCampaign,
  OrgRootCampaignError,
  isOrgRootCampaignError,
  plannableCampaignWhere,
} from "@/lib/campaigns/creator-scope";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const BRAND = "brand-1";
const CREATOR = "creator-1";
const OTHER_BRAND = "brand-2";

describe("isOrgRootBrandCampaign", () => {
  it("is TRUE for a brand org-root program campaign (userId === brandId)", () => {
    expect(isOrgRootBrandCampaign({ userId: BRAND, brandId: BRAND })).toBe(true);
  });

  it("is FALSE for a personal creator campaign (brandId null)", () => {
    expect(isOrgRootBrandCampaign({ userId: CREATOR, brandId: null })).toBe(false);
  });

  it("is FALSE for a personal creator campaign (brandId undefined)", () => {
    // Prisma always returns brandId, but defensive fixtures / partial rows may
    // omit it — a missing brand link must NEVER read as org-root.
    expect(isOrgRootBrandCampaign({ userId: CREATOR, brandId: undefined })).toBe(
      false,
    );
  });

  it("is FALSE for a replica the creator joined in another org (brandId ≠ userId)", () => {
    expect(
      isOrgRootBrandCampaign({ userId: CREATOR, brandId: OTHER_BRAND }),
    ).toBe(false);
  });

  it("is FALSE for a replica an enabled brand owner joined in ANOTHER org", () => {
    // The dual-account owner (userId === BRAND) joins OTHER_BRAND's campaign:
    // userId !== brandId → a real replica, not their own org-root.
    expect(
      isOrgRootBrandCampaign({ userId: BRAND, brandId: OTHER_BRAND }),
    ).toBe(false);
  });

  it("is FALSE when brandId is the empty string (never a real brand id)", () => {
    expect(isOrgRootBrandCampaign({ userId: "", brandId: "" })).toBe(false);
  });
});

describe("isCreatorScopedCampaign (the inverse)", () => {
  it("EXCLUDES the org-root program campaign from the creator surface", () => {
    expect(isCreatorScopedCampaign({ userId: BRAND, brandId: BRAND })).toBe(
      false,
    );
  });

  it("INCLUDES personal campaigns and replicas", () => {
    expect(isCreatorScopedCampaign({ userId: CREATOR, brandId: null })).toBe(
      true,
    );
    expect(
      isCreatorScopedCampaign({ userId: CREATOR, brandId: OTHER_BRAND }),
    ).toBe(true);
  });
});

describe("assertCreatorScopedCampaign (the fail-closed write guard)", () => {
  // Adversarial: the ONE shape that MUST throw — the org-root program row.
  it("THROWS OrgRootCampaignError for the org-root program campaign", () => {
    expect(() =>
      assertCreatorScopedCampaign({ userId: BRAND, brandId: BRAND }),
    ).toThrow(OrgRootCampaignError);
  });

  it("throws an error carrying the stable ORG_ROOT_CAMPAIGN code", () => {
    let caught: unknown;
    try {
      assertCreatorScopedCampaign({ userId: BRAND, brandId: BRAND });
    } catch (err) {
      caught = err;
    }
    // The code (not the message) is the contract callers branch on.
    expect(isOrgRootCampaignError(caught)).toBe(true);
    expect((caught as OrgRootCampaignError).code).toBe("ORG_ROOT_CAMPAIGN");
  });

  // Happy path: every real creator campaign shape must NOT throw.
  it("does NOT throw for a personal campaign (brandId null)", () => {
    expect(() =>
      assertCreatorScopedCampaign({ userId: CREATOR, brandId: null }),
    ).not.toThrow();
  });

  it("does NOT throw for a replica (brandId ≠ userId), incl. an enabled owner's join", () => {
    expect(() =>
      assertCreatorScopedCampaign({ userId: CREATOR, brandId: OTHER_BRAND }),
    ).not.toThrow();
    expect(() =>
      assertCreatorScopedCampaign({ userId: BRAND, brandId: OTHER_BRAND }),
    ).not.toThrow();
  });

  it("does NOT throw when brandId is undefined (defensive partial row)", () => {
    expect(() =>
      assertCreatorScopedCampaign({ userId: CREATOR, brandId: undefined }),
    ).not.toThrow();
  });
});

describe("isOrgRootCampaignError (typed-error guard)", () => {
  it("is TRUE only for the OrgRootCampaignError instance", () => {
    expect(isOrgRootCampaignError(new OrgRootCampaignError())).toBe(true);
  });

  it("is FALSE for a plain Error, string, null, and undefined", () => {
    expect(isOrgRootCampaignError(new Error("boom"))).toBe(false);
    expect(isOrgRootCampaignError("ORG_ROOT_CAMPAIGN")).toBe(false);
    expect(isOrgRootCampaignError(null)).toBe(false);
    expect(isOrgRootCampaignError(undefined)).toBe(false);
  });
});

/**
 * ── ONE VALUE, ONE ANSWER ───────────────────────────────────────────────────
 *
 * "Which campaigns may a creator plan against?" is asked in five places: the
 * picker list (GET /api/campaigns) and the four write doors that accept what
 * the creator picked. They must all ask it of `plannableCampaignWhere` — and
 * pair it with the org-root JS post-filter Prisma cannot express.
 *
 * This is a SOURCE guard on purpose. The bug it exists to catch is a future
 * door hand-writing `{ id, userId, archivedAt: null }` again, which no
 * behavioural test on the OTHER routes would ever see.
 */
describe("plannableCampaignWhere", () => {
  it("drops master templates and archived rows", () => {
    expect(plannableCampaignWhere("u1")).toEqual({
      userId: "u1",
      isMaster: false,
      archivedAt: null,
    });
  });

  it("inverts to the archived-only list for the archive view", () => {
    expect(plannableCampaignWhere("u1", true)).toEqual({
      userId: "u1",
      isMaster: false,
      archivedAt: { not: null },
    });
  });

  const SURFACES = [
    "app/api/campaigns/route.ts",
    "app/api/posts/route.ts",
    "app/api/posts/draft/route.ts",
    "app/api/posts/[id]/route.ts",
    "app/api/posts/batch-plan/route.ts",
    // Auto-import write doors: both wire RECURRING post minting onto a
    // campaign, the same write class as the four above.
    "app/api/campaigns/[id]/drive-watch/route.ts",
    "app/api/editor/creators/[id]/drive-watch/route.ts",
  ];

  for (const file of SURFACES) {
    it(`${file} asks the shared rule, not its own`, () => {
      const src = readFileSync(join(process.cwd(), file), "utf8");
      expect(src).toContain("plannableCampaignWhere(");
      // The exact hand-written filter the five surfaces used to repeat, which
      // is how the picker and the doors drifted apart in the first place.
      expect(src).not.toMatch(/userId: userId!, archivedAt: null/);
    });
  }
});
