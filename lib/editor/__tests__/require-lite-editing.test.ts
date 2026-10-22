import { beforeEach, describe, expect, it, vi } from "vitest";

const mockUserFindUnique = vi.fn();
const mockCampaignCount = vi.fn();
// 2026-10-21: the lock now asks whether an editor is assigned before refusing
// LITE / FREE (owner: "only availbe on max and pro plan unless assigned an
// editor"). These creators have none; lite-editing-page-guard.test.tsx owns
// the assigned-editor case.
const mockEditorAssignmentFindFirst = vi.fn(async () => null);
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findUnique: (...a: unknown[]) => mockUserFindUnique(...a) },
    campaign: { count: (...a: unknown[]) => mockCampaignCount(...a) },
    editorAssignment: { findFirst: () => mockEditorAssignmentFindFirst() },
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
    // ⛳ AND IT NEVER ASKS ABOUT BOOSTED DEALS. This used to assert the
    // OPPOSITE — that a `campaign.count({ ...BOOSTED_CAMPAIGN_WHERE })` ran —
    // because a live boosted deal used to unlock editing. Owner, 2026-08-27:
    // plan tier alone. Asserting the absence keeps the removed database
    // round-trip from creeping back with the rule attached to it.
    expect(mockCampaignCount).not.toHaveBeenCalled();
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

  it("REFUSES a Lite creator even with a live boosted campaign", async () => {
    // ⛔ INVERTED 2026-08-27. Was "admits a Lite creator who already has a live
    // boosted campaign". Owner: editing is restricted to plan tier, not to
    // boosted deals — so buying a boost must not hand out a Pro feature.
    mockGetServerSession.mockResolvedValue({ user: { id: "lite-boosted" } });
    mockUserFindUnique.mockResolvedValue({
      plan: "LITE",
      trialEndsAt: null,
      stripeSubscriptionId: "sub_lite",
      trialDecisionMade: true,
    });
    mockCampaignCount.mockResolvedValue(1);
    await expectRedirect("/billing");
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
