/**
 * `scopeRowAdmission` — the SINGLE place that decides whether one row is visible
 * to a read-only "View as" session.
 *
 * ── WHY IT EXISTS ───────────────────────────────────────────────────────────
 * Six read routes each hand-wrote the same post-filter as
 * `campaignId !== null && allowed.has(campaignId)`. That leading clause denies
 * every CAMPAIGNLESS row unconditionally — while `connectedAccountScopeWhere`,
 * in the same module, deliberately admits `campaignId: null` under a COMMUNITY
 * scope (#1155). One rule, two answers, and the disagreement was visible to the
 * owner as a creator's Analytics page reading 367 posts / $7,805 to themselves
 * and 164 / $850 to their community leader minutes later, with the
 * "Uncategorized" series missing from the chart entirely.
 *
 * ── THE RULE THIS PINS (owner, 2026-08-24, verbatim) ────────────────────────
 * *"org when impersonating should see everything thats the same except for
 * other communities for brand sponsored campaigns, but everythng else should be
 * the same"*.
 *
 * A campaignless post belongs to no community and no brand campaign, so it can
 * never BE another organisation's brand-sponsored campaign. Hiding it protected
 * nothing and broke parity.
 *
 * ── THE BOUNDARY IS UNCHANGED ───────────────────────────────────────────────
 * Every case below re-asserts it: a campaign owned by another org is refused no
 * matter the bound org's type. The widening is strictly about the `null` case.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  prisma: {
    campaign: { findMany: vi.fn() },
    user: { findUnique: vi.fn() },
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));

import { scopeRowAdmission } from "@/lib/community/session-scope";

const MEMBER = "member-M";
const COMMUNITY_A = "community-A";
const BRAND_A = "brand-A";
const ORG_B = "org-B";

/** Every campaign in the world, by id, with its owning-org columns. */
const TENANT: Record<
  string,
  { id: string; userId: string; brandId: string | null; masterCampaignId: string | null }
> = {
  ownedByA: { id: "ownedByA", userId: MEMBER, brandId: COMMUNITY_A, masterCampaignId: null },
  ownedByBrandA: { id: "ownedByBrandA", userId: MEMBER, brandId: BRAND_A, masterCampaignId: null },
  ownedByB: { id: "ownedByB", userId: MEMBER, brandId: ORG_B, masterCampaignId: null },
  personal: { id: "personal", userId: MEMBER, brandId: null, masterCampaignId: null },
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.prisma.campaign.findMany.mockImplementation(
    (args: { where?: { id?: { in?: string[] } } }) =>
      Promise.resolve(
        (args?.where?.id?.in ?? []).map((id) => TENANT[id]).filter(Boolean),
      ),
  );
});

const asCommunity = () =>
  mocks.prisma.user.findUnique.mockResolvedValue({ orgType: "COMMUNITY" });
const asBrand = () =>
  mocks.prisma.user.findUnique.mockResolvedValue({ orgType: "BRAND" });

describe("scopeRowAdmission — COMMUNITY scope", () => {
  it("ADMITS a campaignless row (the parity fix)", async () => {
    asCommunity();
    const admission = await scopeRowAdmission(COMMUNITY_A, [null]);

    expect(admission.admitsCampaignless).toBe(true);
    expect(admission.admits(null)).toBe(true);
  });

  it("admits the bound org's own campaign and the member's personal campaign", async () => {
    asCommunity();
    const admission = await scopeRowAdmission(COMMUNITY_A, ["ownedByA", "personal"]);

    expect(admission.admits("ownedByA")).toBe(true);
    expect(admission.admits("personal")).toBe(true);
  });

  it("CROSS-ORG: still refuses another organisation's campaign", async () => {
    asCommunity();
    const admission = await scopeRowAdmission(COMMUNITY_A, ["ownedByA", "ownedByB"]);

    // The one permitted exclusion, and it still holds after the widening.
    expect(admission.admits("ownedByB")).toBe(false);
    expect(admission.admits("ownedByA")).toBe(true);
  });

  it("CROSS-ORG: refuses a campaign that was never even asked about", async () => {
    asCommunity();
    const admission = await scopeRowAdmission(COMMUNITY_A, [null]);

    // Fail closed on an id outside the resolved batch — an unknown id is never
    // admitted just because campaignless rows are.
    expect(admission.admits("ownedByB")).toBe(false);
    expect(admission.admits("ownedByA")).toBe(false);
  });
});

describe("scopeRowAdmission — BRAND scope stays fail-closed", () => {
  it("DENIES a campaignless row (unchanged, deliberate)", async () => {
    asBrand();
    const admission = await scopeRowAdmission(BRAND_A, [null]);

    // A brand View-as must not surface a member's unrelated personal posting.
    // This asymmetry predates the parity fix and is not what was broken.
    expect(admission.admitsCampaignless).toBe(false);
    expect(admission.admits(null)).toBe(false);
  });

  it("admits the bound brand's campaign but CROSS-ORG refuses another's", async () => {
    asBrand();
    const admission = await scopeRowAdmission(BRAND_A, ["ownedByBrandA", "ownedByB"]);

    expect(admission.admits("ownedByBrandA")).toBe(true);
    expect(admission.admits("ownedByB")).toBe(false);
  });

  it("denies the member's personal campaign", async () => {
    asBrand();
    const admission = await scopeRowAdmission(BRAND_A, ["personal"]);
    expect(admission.admits("personal")).toBe(false);
  });
});

describe("scopeRowAdmission — fail-closed on a missing org row", () => {
  it("treats an unresolvable bound org as BRAND (denies campaignless)", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue(null);
    const admission = await scopeRowAdmission(COMMUNITY_A, [null]);
    expect(admission.admits(null)).toBe(false);
  });

  it("denies a campaign id that no longer exists (dangling row)", async () => {
    asCommunity();
    const admission = await scopeRowAdmission(COMMUNITY_A, ["deleted-campaign"]);
    expect(admission.admits("deleted-campaign")).toBe(false);
  });
});
