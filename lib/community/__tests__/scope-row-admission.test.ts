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
    campaign: { findMany: vi.fn(), findUnique: vi.fn() },
    user: { findUnique: vi.fn() },
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));

import {
  scopeRowAdmission,
  sessionControlsCampaign,
  resolveScopeOwnedMasterIds,
} from "@/lib/community/session-scope";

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
  // The member's OWN standalone master (a personal program, no brand) and the
  // sub-campaign grouped under it. Production shape of "Phrasly".
  ownMaster: { id: "ownMaster", userId: MEMBER, brandId: null, masterCampaignId: null },
  ownSub: { id: "ownSub", userId: MEMBER, brandId: null, masterCampaignId: "ownMaster" },
  // A community-A standalone program and the member's replica under it.
  aMaster: { id: "aMaster", userId: COMMUNITY_A, brandId: null, masterCampaignId: null },
  aSub: { id: "aSub", userId: MEMBER, brandId: null, masterCampaignId: "aMaster" },
  // ANOTHER organisation's master and the member's replica under it — the one
  // exclusion the owner permits; must stay hidden under every scope.
  orgBMaster: { id: "orgBMaster", userId: "leader-B", brandId: ORG_B, masterCampaignId: null },
  foreignSub: { id: "foreignSub", userId: MEMBER, brandId: null, masterCampaignId: "orgBMaster" },
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.prisma.campaign.findUnique.mockImplementation(
    (args: { where?: { id?: string } }) =>
      Promise.resolve(TENANT[args?.where?.id ?? ""] ?? null),
  );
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

/**
 * ── A SUB-CAMPAIGN INHERITS ITS MASTER'S ADMISSION ──────────────────────────
 * The regression these pin: `campaignOwnedByScopeOrg` admitted a brandId-null
 * sub-campaign ONLY when its master's owner equalled `scopeOrgId`. A master
 * owned by a USER (the creator's own standalone program) resolves to that user
 * id, which never equals a community id, so every child was denied — while the
 * master row itself fell through to `admitPersonal` and WAS shown. Same
 * campaign, same owner, one shown and one hidden.
 *
 * All three sibling forms of the guard are asserted together, because a
 * predicate that changes meaning in one form and not the others has already
 * shipped four separate defects on this codebase.
 */
describe("a sub-campaign of the creator's OWN standalone master", () => {
  it("COMMUNITY: admits the sub-campaign exactly as it admits its master", async () => {
    asCommunity();
    const admission = await scopeRowAdmission(COMMUNITY_A, ["ownMaster", "ownSub"]);

    expect(admission.admits("ownMaster")).toBe(true);
    expect(admission.admits("ownSub")).toBe(true);
  });

  it("COMMUNITY: the single-campaign form agrees", async () => {
    asCommunity();
    await expect(
      sessionControlsCampaign(COMMUNITY_A, TENANT.ownSub),
    ).resolves.toBe(true);
  });

  it("COMMUNITY: the relation form resolves the own master as owned", async () => {
    asCommunity();
    mocks.prisma.campaign.findMany
      .mockResolvedValueOnce([{ masterCampaignId: "ownMaster" }])
      .mockResolvedValueOnce([TENANT.ownMaster]);

    await expect(
      resolveScopeOwnedMasterIds(COMMUNITY_A, MEMBER, { admitPersonal: true }),
    ).resolves.toEqual(["ownMaster"]);
  });

  it("BRAND: still denied — a brand sees only its own campaigns", async () => {
    asBrand();
    const admission = await scopeRowAdmission(BRAND_A, ["ownMaster", "ownSub"]);

    expect(admission.admits("ownMaster")).toBe(false);
    expect(admission.admits("ownSub")).toBe(false);
    await expect(sessionControlsCampaign(BRAND_A, TENANT.ownSub)).resolves.toBe(
      false,
    );
  });

  it("BRAND: the relation form leaves the own master out", async () => {
    asBrand();
    mocks.prisma.campaign.findMany
      .mockResolvedValueOnce([{ masterCampaignId: "ownMaster" }])
      .mockResolvedValueOnce([TENANT.ownMaster]);

    await expect(
      resolveScopeOwnedMasterIds(BRAND_A, MEMBER, { admitPersonal: false }),
    ).resolves.toEqual([]);
  });
});

describe("the tenancy boundary is unmoved by the widening", () => {
  it("DENIES a sub-campaign whose master belongs to ANOTHER organisation", async () => {
    asCommunity();
    const admission = await scopeRowAdmission(COMMUNITY_A, ["foreignSub", "orgBMaster"]);

    expect(admission.admits("foreignSub")).toBe(false);
    expect(admission.admits("orgBMaster")).toBe(false);
    await expect(
      sessionControlsCampaign(COMMUNITY_A, TENANT.foreignSub),
    ).resolves.toBe(false);
  });

  it("DENIES the foreign sub-campaign under a BRAND scope too", async () => {
    asBrand();
    const admission = await scopeRowAdmission(BRAND_A, ["foreignSub"]);

    expect(admission.admits("foreignSub")).toBe(false);
  });

  it("the relation form never returns another organisation's master", async () => {
    asCommunity();
    mocks.prisma.campaign.findMany
      .mockResolvedValueOnce([{ masterCampaignId: "orgBMaster" }])
      .mockResolvedValueOnce([TENANT.orgBMaster]);

    await expect(
      resolveScopeOwnedMasterIds(COMMUNITY_A, MEMBER, { admitPersonal: true }),
    ).resolves.toEqual([]);
  });

  it("still ADMITS a replica under the bound community's own standalone program", async () => {
    asCommunity();
    const admission = await scopeRowAdmission(COMMUNITY_A, ["aSub"]);

    expect(admission.admits("aSub")).toBe(true);
  });
});
