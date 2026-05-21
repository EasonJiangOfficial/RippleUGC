/**
 * Tests for getEffectivePlan in lib/community-plan.ts.
 *
 * Uses an in-memory Prisma store (matching the pattern used in
 * brand-inspiration-lifecycle.test.ts) so that the resolver's full query/walk
 * runs against realistic relational shapes without requiring a live database.
 *
 * Coverage:
 *  - personal plan when no membership exists
 *  - PRO grant by community license overrides FREE personal plan
 *  - personal PRO wins over community PRO grant (no over-attribution)
 *  - active TRIAL is upgraded by community PRO grant
 *  - max(seatCap) across multiple agreements is the loosest cap
 *  - over-cap → uniform fallback to personal plan
 *  - PAUSED / ENDED agreements are excluded
 *  - empty PLAN_GRANT benefits → personal plan
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ─── In-memory Prisma store ─────────────────────────────────────────────────

interface UserRow {
  id: string;
  plan: string;
  trialEndsAt: Date | null;
}

interface CommunityRow {
  id: string;
  name: string;
  logoPath: string | null;
}

interface MembershipRow {
  id: string;
  communityId: string;
  creatorId: string;
  status: "ACTIVE" | "REMOVED" | "LEFT";
}

interface AgreementRow {
  id: string;
  communityId: string;
  status: "DRAFT" | "ACTIVE" | "PAUSED" | "ENDED";
  seatCap: number;
}

interface BenefitRow {
  id: string;
  agreementId: string;
  benefitType: "PLAN_GRANT" | "SEAT_EXTENSION" | "FEATURE_UNLOCK";
  planGrant: string | null;
}

const store = vi.hoisted(() => ({
  users: new Map<string, UserRow>(),
  communities: new Map<string, CommunityRow>(),
  memberships: [] as MembershipRow[],
  agreements: [] as AgreementRow[],
  benefits: [] as BenefitRow[],
  seq: 0,
}));

vi.mock("@/lib/prisma", () => {
  // Helper: build the deeply-nested user payload that getEffectivePlan expects.
  // The resolver does:
  //   prisma.user.findUnique({
  //     where: { id }, select: { plan, trialEndsAt, communityMemberships: {...} }
  //   })
  // and inside the membership we re-include the community + active agreements
  // + each agreement's benefits.
  const buildUserPayload = (userId: string) => {
    const user = store.users.get(userId);
    if (!user) return null;

    const memberships = store.memberships
      .filter((m) => m.creatorId === userId && m.status === "ACTIVE")
      .slice(0, 1)
      .map((m) => {
        const community = store.communities.get(m.communityId);
        if (!community) return null;
        const agreements = store.agreements
          .filter(
            (a) => a.communityId === community.id && a.status === "ACTIVE",
          )
          .map((a) => ({
            id: a.id,
            seatCap: a.seatCap,
            benefits: store.benefits
              .filter((b) => b.agreementId === a.id)
              .map((b) => ({
                benefitType: b.benefitType,
                planGrant: b.planGrant,
              })),
          }));
        return {
          communityId: m.communityId,
          community: {
            id: community.id,
            name: community.name,
            logoPath: community.logoPath,
            licenseAgreements: agreements,
          },
        };
      })
      .filter((m): m is NonNullable<typeof m> => m !== null);

    return {
      plan: user.plan,
      trialEndsAt: user.trialEndsAt,
      communityMemberships: memberships,
    };
  };

  const prisma = {
    user: {
      // The resolver only ever calls findUnique({ where: { id } }) with a deep
      // nested select. We ignore the select shape and return the full payload.
      findUnique: async ({ where }: { where: { id: string } }) =>
        buildUserPayload(where.id),
    },
    communityMembership: {
      count: async ({
        where,
      }: {
        where: { communityId: string; status: string };
      }) =>
        store.memberships.filter(
          (m) => m.communityId === where.communityId && m.status === where.status,
        ).length,
    },
  };

  return { prisma };
});

import { getEffectivePlan } from "@/lib/community-plan";

// ─── Test helpers ───────────────────────────────────────────────────────────

function reset() {
  store.users.clear();
  store.communities.clear();
  store.memberships.length = 0;
  store.agreements.length = 0;
  store.benefits.length = 0;
  store.seq = 0;
}

function nextId(prefix: string): string {
  return `${prefix}-${++store.seq}`;
}

function addUser(args: {
  id?: string;
  plan?: string;
  trialEndsAt?: Date | null;
} = {}): string {
  const id = args.id ?? nextId("user");
  store.users.set(id, {
    id,
    plan: args.plan ?? "FREE",
    trialEndsAt: args.trialEndsAt ?? null,
  });
  return id;
}

function addCommunity(
  args: { id?: string; name?: string; logoPath?: string | null } = {},
): string {
  const id = args.id ?? nextId("community");
  store.communities.set(id, {
    id,
    name: args.name ?? "Test Community",
    logoPath: args.logoPath ?? null,
  });
  return id;
}

function addMembership(args: {
  communityId: string;
  creatorId: string;
  status?: "ACTIVE" | "REMOVED" | "LEFT";
}): string {
  const id = nextId("membership");
  store.memberships.push({
    id,
    communityId: args.communityId,
    creatorId: args.creatorId,
    status: args.status ?? "ACTIVE",
  });
  return id;
}

function addAgreement(args: {
  id?: string;
  communityId: string;
  status?: "DRAFT" | "ACTIVE" | "PAUSED" | "ENDED";
  seatCap?: number;
}): string {
  const id = args.id ?? nextId("agreement");
  store.agreements.push({
    id,
    communityId: args.communityId,
    status: args.status ?? "ACTIVE",
    seatCap: args.seatCap ?? 100,
  });
  return id;
}

function addBenefit(args: {
  agreementId: string;
  benefitType?: "PLAN_GRANT" | "SEAT_EXTENSION" | "FEATURE_UNLOCK";
  planGrant?: string | null;
}): string {
  const id = nextId("benefit");
  store.benefits.push({
    id,
    agreementId: args.agreementId,
    benefitType: args.benefitType ?? "PLAN_GRANT",
    planGrant: args.planGrant ?? null,
  });
  return id;
}

// ─── Tests ──────────────────────────────────────────────────────────────────

describe("getEffectivePlan", () => {
  beforeEach(reset);

  it("returns personal FREE plan when user has no membership", async () => {
    const userId = addUser({ plan: "FREE" });

    const result = await getEffectivePlan(userId);

    expect(result).toEqual({ source: "personal", plan: "FREE" });
  });

  it("returns personal plan when membership exists but community has no agreements", async () => {
    const userId = addUser({ plan: "FREE" });
    const communityId = addCommunity({ name: "Empty Community" });
    addMembership({ communityId, creatorId: userId });

    const result = await getEffectivePlan(userId);

    expect(result).toEqual({ source: "personal", plan: "FREE" });
  });

  it("upgrades a FREE user to PRO via an ACTIVE community license grant", async () => {
    const userId = addUser({ plan: "FREE" });
    const communityId = addCommunity({ name: "Acme Pro Community" });
    addMembership({ communityId, creatorId: userId });
    const agreementId = addAgreement({
      id: "agreement-pro",
      communityId,
      status: "ACTIVE",
      seatCap: 50,
    });
    addBenefit({
      agreementId,
      benefitType: "PLAN_GRANT",
      planGrant: "PRO",
    });

    const result = await getEffectivePlan(userId);

    expect(result).toEqual({
      source: "community_license",
      plan: "PRO",
      communityId,
      communityName: "Acme Pro Community",
      communityLogoUrl: null,
      grantedByAgreementId: "agreement-pro",
    });
  });

  it("personal PRO wins over community PRO grant (no over-attribution)", async () => {
    const userId = addUser({ plan: "PRO" });
    const communityId = addCommunity();
    addMembership({ communityId, creatorId: userId });
    const agreementId = addAgreement({ communityId, seatCap: 100 });
    addBenefit({ agreementId, planGrant: "PRO" });

    const result = await getEffectivePlan(userId);

    // Source must be "personal" — billing the user's personal sub already
    // covers Pro, so the community license should not over-attribute.
    expect(result.source).toBe("personal");
    expect(result.plan).toBe("PRO");
  });

  it("active TRIAL is upgraded by community PRO grant", async () => {
    // Trial ends 1 day from now.
    const trialEnd = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const userId = addUser({ plan: "FREE", trialEndsAt: trialEnd });
    const communityId = addCommunity({ name: "Pro Coach Co" });
    addMembership({ communityId, creatorId: userId });
    const agreementId = addAgreement({
      id: "agreement-pro-2",
      communityId,
      seatCap: 25,
    });
    addBenefit({ agreementId, planGrant: "PRO" });

    const result = await getEffectivePlan(userId);

    expect(result.source).toBe("community_license");
    expect(result.plan).toBe("PRO");
    if (result.source === "community_license") {
      expect(result.grantedByAgreementId).toBe("agreement-pro-2");
    }
  });

  it("multiple ACTIVE agreements: max(seatCap) is the loosest cap", async () => {
    const userId = addUser({ plan: "FREE" });
    const communityId = addCommunity();
    addMembership({ communityId, creatorId: userId });

    // One agreement caps at 5 (very tight), another at 100 (loose).
    // We add 6 active members — over the tight cap, but well under the loose cap.
    // The "loosest cap wins" rule says the user should still receive PRO.
    for (let i = 0; i < 5; i++) {
      const otherId = addUser({});
      addMembership({ communityId, creatorId: otherId });
    }
    // Total active members = 6 (5 others + the test user).

    const tightAgreement = addAgreement({ communityId, seatCap: 5 });
    addBenefit({ agreementId: tightAgreement, planGrant: "PRO" });
    const looseAgreement = addAgreement({ communityId, seatCap: 100 });
    addBenefit({ agreementId: looseAgreement, planGrant: "PRO" });

    const result = await getEffectivePlan(userId);

    expect(result.source).toBe("community_license");
    expect(result.plan).toBe("PRO");
  });

  it("over-cap edge: when currentMembers > max(seatCap), all members fall back to personal plan", async () => {
    const userId = addUser({ plan: "FREE" });
    const communityId = addCommunity();
    addMembership({ communityId, creatorId: userId });

    // Add 4 more members → 5 total active.
    for (let i = 0; i < 4; i++) {
      const otherId = addUser({});
      addMembership({ communityId, creatorId: otherId });
    }

    // Loosest cap = 3 → over-cap by 2.
    const agreementId = addAgreement({ communityId, seatCap: 3 });
    addBenefit({ agreementId, planGrant: "PRO" });

    const result = await getEffectivePlan(userId);

    expect(result.source).toBe("personal");
    expect(result.plan).toBe("FREE");
  });

  it("PAUSED agreement is excluded — only ACTIVE counted", async () => {
    const userId = addUser({ plan: "FREE" });
    const communityId = addCommunity();
    addMembership({ communityId, creatorId: userId });
    const agreementId = addAgreement({
      communityId,
      status: "PAUSED",
      seatCap: 100,
    });
    addBenefit({ agreementId, planGrant: "PRO" });

    const result = await getEffectivePlan(userId);

    // Paused agreements are filtered out by the resolver's `where: { status:
    // "ACTIVE" }` clause, so the PRO grant should not apply.
    expect(result).toEqual({ source: "personal", plan: "FREE" });
  });

  it("ENDED agreement is excluded — only ACTIVE counted", async () => {
    const userId = addUser({ plan: "FREE" });
    const communityId = addCommunity();
    addMembership({ communityId, creatorId: userId });
    const agreementId = addAgreement({
      communityId,
      status: "ENDED",
      seatCap: 100,
    });
    addBenefit({ agreementId, planGrant: "PRO" });

    const result = await getEffectivePlan(userId);

    expect(result).toEqual({ source: "personal", plan: "FREE" });
  });

  it("returns personal plan when active agreements have no PLAN_GRANT benefits", async () => {
    const userId = addUser({ plan: "FREE" });
    const communityId = addCommunity();
    addMembership({ communityId, creatorId: userId });
    const agreementId = addAgreement({ communityId, seatCap: 100 });
    // Only non-PLAN_GRANT benefits — should not influence the plan.
    addBenefit({
      agreementId,
      benefitType: "FEATURE_UNLOCK",
      planGrant: null,
    });
    addBenefit({
      agreementId,
      benefitType: "SEAT_EXTENSION",
      planGrant: null,
    });

    const result = await getEffectivePlan(userId);

    expect(result).toEqual({ source: "personal", plan: "FREE" });
  });

  it("picks highest-tier grant across multiple agreements (PRO over FREE)", async () => {
    const userId = addUser({ plan: "FREE" });
    const communityId = addCommunity({ name: "Multi-tier Community" });
    addMembership({ communityId, creatorId: userId });

    const a1 = addAgreement({
      id: "agreement-free",
      communityId,
      seatCap: 100,
    });
    addBenefit({ agreementId: a1, planGrant: "FREE" });

    const a2 = addAgreement({
      id: "agreement-pro-best",
      communityId,
      seatCap: 100,
    });
    addBenefit({ agreementId: a2, planGrant: "PRO" });

    const result = await getEffectivePlan(userId);

    expect(result.source).toBe("community_license");
    expect(result.plan).toBe("PRO");
    if (result.source === "community_license") {
      expect(result.grantedByAgreementId).toBe("agreement-pro-best");
    }
  });
});
