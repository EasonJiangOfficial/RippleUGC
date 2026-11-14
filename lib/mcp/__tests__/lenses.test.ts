import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ user: vi.fn(), memberships: vi.fn(), browser: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: { user: { findUnique: mocks.user }, brandTeamMember: { findMany: mocks.memberships } } }));
vi.mock("next-auth", () => ({ getServerSession: mocks.browser }));
vi.mock("next/headers", () => ({ cookies: () => ({ get: () => undefined }) }));
vi.mock("@/lib/auth", () => ({ authOptions: {}, loadTeamMembershipClaims: async (userId: string) => {
  const rows = await mocks.memberships({ where: { userId } });
  return rows.length ? rows.map((r: { brandId: string; role: string; brand: { brandName: string; orgType: string } }) => ({ brandId: r.brandId, role: r.role, ...r.brand })) : undefined;
} }));

import { hasCommunityLens, hasCreatorIdentity, isPlanEligible, isStaffOnly } from "../lenses";
import { buildActorSession, currentMcpActor, runAsMcpActor } from "../actor";
import { requireCommunityLeader } from "@/lib/community/auth";

const baseUser = {
  id: "user", role: "CREATOR", name: "User", email: "user@example.test", image: null,
  orgType: "BRAND", brandName: "Org", onboardingCompleted: true, isCoachingAccount: false,
  isCreatorEnabled: false, showNotificationBell: true, plan: "FREE", trialEndsAt: null,
  stripeSubscriptionId: null, trialDecisionMade: true,
};

beforeEach(() => {
  vi.resetAllMocks();
  mocks.user.mockResolvedValue({ ...baseUser });
  mocks.memberships.mockResolvedValue([]);
  mocks.browser.mockImplementation(() => { throw new Error("Cookie auth must not run"); });
});

it.each([
  ["EDITOR", false, true], ["EDITOR", true, false],
  ["VA", false, true], ["VA", true, false], ["HEAD_EDITOR", false, true],
])("staff seat %s with creator flag %s is staff-only=%s", async (role, isCreatorEnabled, expected) => {
  mocks.user.mockResolvedValue({ ...baseUser, isCoachingAccount: true, isCreatorEnabled });
  mocks.memberships.mockResolvedValue([{ brandId: "org", role, brand: { brandName: "Org", orgType: "COMMUNITY" } }]);
  expect(await isStaffOnly("user")).toBe(expected);
  expect(await hasCreatorIdentity("user")).toBe(!expected);
  expect(mocks.browser).not.toHaveBeenCalled();
  expect(currentMcpActor()).toBeUndefined();
});

it("resolves a community owner through the real guard under an actor", async () => {
  mocks.user.mockResolvedValue({ ...baseUser, role: "BRAND", orgType: "COMMUNITY" });
  const session = (await buildActorSession("user"))!;
  await runAsMcpActor({ userId: "user", grantId: null, clientKind: "local", scopes: [], session }, async () => {
    expect(await requireCommunityLeader()).toMatchObject({ userId: "user", communityId: "user", teamRole: "OWNER", error: null });
    expect(await hasCommunityLens("user")).toBe(true);
  });
  expect(await hasCommunityLens("user")).toBe(true);
  expect(await hasCreatorIdentity("user")).toBe(false);
  expect(mocks.browser).not.toHaveBeenCalled();
});

it("never grants a BRAND org a community lens", async () => {
  mocks.user.mockResolvedValue({ ...baseUser, role: "BRAND", orgType: "BRAND" });
  expect(await hasCommunityLens("user")).toBe(false);
  expect(await hasCreatorIdentity("user")).toBe(false);
});

it("uses the real community membership guard for a manager", async () => {
  mocks.user.mockImplementation(async ({ where }) => where.id === "org"
    ? { ...baseUser, id: "org", role: "BRAND", orgType: "COMMUNITY" }
    : { ...baseUser, isCoachingAccount: true });
  mocks.memberships.mockResolvedValue([{ brandId: "org", role: "MANAGER", brand: { brandName: "Org", orgType: "COMMUNITY" } }]);
  expect(await hasCommunityLens("user")).toBe(true);
  expect(await hasCreatorIdentity("user")).toBe(false);
  expect(mocks.memberships).toHaveBeenCalledWith(expect.objectContaining({
    where: { userId: "user", role: { in: ["OWNER", "MANAGER"] }, brand: { orgType: "COMMUNITY" } },
  }));
});

it("separates creator identity from plan eligibility and rereads the plan", async () => {
  expect(await hasCreatorIdentity("user")).toBe(true);
  expect(await isPlanEligible("user")).toBe(false);
  mocks.user.mockResolvedValue({ ...baseUser, plan: "PRO", stripeSubscriptionId: "sub" });
  expect(await isPlanEligible("user")).toBe(true);
  mocks.user.mockResolvedValue({ ...baseUser, plan: "MAX", trialDecisionMade: false, trialEndsAt: new Date(0) });
  expect(await isPlanEligible("user")).toBe(false);
});

it("returns false for missing users and propagates DB failures", async () => {
  mocks.user.mockResolvedValue(null);
  for (const lens of [hasCreatorIdentity, isPlanEligible, hasCommunityLens, isStaffOnly]) {
    expect(await lens("missing")).toBe(false);
  }
  mocks.user.mockRejectedValue(new Error("DB unavailable"));
  await expect(hasCreatorIdentity("user")).rejects.toThrow("DB unavailable");
});

it("reuses the current actor only for that identity", async () => {
  const session = (await buildActorSession("user"))!;
  mocks.user.mockClear();
  await runAsMcpActor({ userId: "user", grantId: null, clientKind: "local", scopes: [], session }, async () => {
    expect(await hasCreatorIdentity("user")).toBe(true);
    expect(await isStaffOnly("user")).toBe(false);
    expect(mocks.user).not.toHaveBeenCalled();
    for (const lens of [hasCreatorIdentity, isPlanEligible, hasCommunityLens, isStaffOnly]) {
      await expect(lens("other")).rejects.toThrow("identity must match");
    }
  });
});
