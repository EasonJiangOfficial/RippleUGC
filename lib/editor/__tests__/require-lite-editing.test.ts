import { beforeEach, describe, expect, it, vi } from "vitest";

const mockUserFindUnique = vi.fn();
const mockCampaignCount = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findUnique: (...a: unknown[]) => mockUserFindUnique(...a) },
    campaign: { count: (...a: unknown[]) => mockCampaignCount(...a) },
  },
}));

const mockGetServerSession = vi.fn();
vi.mock("next-auth", () => ({
  getServerSession: (...a: unknown[]) => mockGetServerSession(...a),
}));
vi.mock("@/lib/auth", () => ({ authOptions: {} }));

const mockResolveEffectiveSession = vi.fn();
vi.mock("@/lib/admin/effective-user", () => ({
  resolveEffectiveSession: (...a: unknown[]) => mockResolveEffectiveSession(...a),
}));

const mockRedirect = vi.fn((url: string) => {
  throw new Error(`NEXT_REDIRECT:${url}`);
});
vi.mock("next/navigation", () => ({
  redirect: (url: string) => mockRedirect(url),
}));

import { redirectIfLiteEditingLocked } from "@/lib/editor/require-lite-editing";
import { BOOSTED_CAMPAIGN_WHERE } from "@/lib/plan/boosted-campaigns";

async function expectRedirect(target: string): Promise<void> {
  await expect(redirectIfLiteEditingLocked()).rejects.toThrow(
    `NEXT_REDIRECT:${target}`,
  );
  expect(mockRedirect).toHaveBeenCalledWith(target);
}

describe("redirectIfLiteEditingLocked", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCampaignCount.mockResolvedValue(0);
    mockResolveEffectiveSession.mockImplementation(async (session: { user?: { id?: string } }) => ({
      userId: session.user?.id ?? null,
    }));
  });

  it("redirects an unauthenticated visitor to /login", async () => {
    mockGetServerSession.mockResolvedValue(null);
    await expectRedirect("/login");
  });

  it("redirects to /login when the session has a user but no id", async () => {
    mockGetServerSession.mockResolvedValue({ user: {} });
    await expectRedirect("/login");
  });

  it("redirects to /login when the user row is missing", async () => {
    mockGetServerSession.mockResolvedValue({ user: { id: "u1" } });
    mockUserFindUnique.mockResolvedValue(null);
    await expectRedirect("/login");
  });

  it("redirects a Lite creator with only normal deals to /billing", async () => {
    mockGetServerSession.mockResolvedValue({ user: { id: "lite-1" } });
    mockUserFindUnique.mockResolvedValue({
      plan: "LITE",
      trialEndsAt: null,
      stripeSubscriptionId: "sub_lite",
      trialDecisionMade: true,
    });
    await expectRedirect("/billing");
    expect(mockCampaignCount).toHaveBeenCalledWith({
      where: { userId: "lite-1", ...BOOSTED_CAMPAIGN_WHERE },
    });
  });

  it("redirects a Free creator with only normal deals to /billing", async () => {
    mockGetServerSession.mockResolvedValue({ user: { id: "free-1" } });
    mockUserFindUnique.mockResolvedValue({
      plan: "FREE",
      trialEndsAt: null,
      stripeSubscriptionId: null,
      trialDecisionMade: true,
    });
    await expectRedirect("/billing");
  });

  it("admits a Lite creator who already has a live boosted campaign", async () => {
    mockGetServerSession.mockResolvedValue({ user: { id: "lite-boosted" } });
    mockUserFindUnique.mockResolvedValue({
      plan: "LITE",
      trialEndsAt: null,
      stripeSubscriptionId: "sub_lite",
      trialDecisionMade: true,
    });
    mockCampaignCount.mockResolvedValue(1);
    await expect(redirectIfLiteEditingLocked()).resolves.toBeUndefined();
    expect(mockRedirect).not.toHaveBeenCalled();
  });

  it.each(["PRO", "MAX", "ADMIN"] as const)(
    "does NOT redirect a %s creator (Boosted on the plan)",
    async (plan) => {
      mockGetServerSession.mockResolvedValue({ user: { id: "paid-1" } });
      mockUserFindUnique.mockResolvedValue({
        plan,
        trialEndsAt: null,
        stripeSubscriptionId: "sub_paid",
        trialDecisionMade: true,
      });
      await expect(redirectIfLiteEditingLocked()).resolves.toBeUndefined();
      expect(mockRedirect).not.toHaveBeenCalled();
      expect(mockCampaignCount).not.toHaveBeenCalled();
    },
  );
});
