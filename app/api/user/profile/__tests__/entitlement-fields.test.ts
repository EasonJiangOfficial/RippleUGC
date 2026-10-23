/**
 * GET /api/user/profile — the ENTITLEMENT it serves, and the secrets it does not.
 *
 * The settings page's Plan & Billing card used to read the RAW `plan` column.
 * Registration writes `plan: "MAX"` for EVERY signup, so that column is not an
 * entitlement and rendering it as one was the seventh drift surface. The fix is
 * to SERVE the server's own answers here, computed with the SAME helpers every
 * route guard uses — never to re-derive the rule on the client.
 *
 * These tests are also the leak guard: the three columns the derivation needs
 * are billing/trial internals, and adding them to a `select` that gets spread
 * into the response is exactly how one ships by accident.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockRequireSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({
  requireSession: () => mockRequireSession(),
}));

const mockPrisma = vi.hoisted(() => ({
  user: { update: vi.fn(), findUnique: vi.fn() },
  portfolio: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { GET } from "@/app/api/user/profile/route";
import { TRIAL_FREE_POSTS } from "@/lib/trial-gate";

const HOUR = 60 * 60 * 1000;

/** The base row every case below varies. */
function row(over: Record<string, unknown> = {}) {
  return {
    id: "creator-1",
    name: "C",
    email: "c@example.com",
    image: null,
    role: "CREATOR",
    adminRole: null,
    plan: "MAX",
    trialEndsAt: null,
    stripeSubscriptionId: null,
    trialDecisionMade: false,
    stripeCustomerId: null,
    creatorHeadline: null,
    creatorBio: null,
    onboardingCompleted: true,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    emailOnPostSuccess: true,
    emailOnPostFailure: true,
    emailOnPostReminder: true,
    emailOnCreatorAlerts: true,
    emailOnPerformance: true,
    autoLoadTrendingFormats: true,
    hideDashboardRoadmap: false,
    hideDashboardTodos: false,
    joinDiscordDismissed: false,
    _count: { connectedAccounts: 0, scheduledPosts: 0, campaigns: 0 },
    ...over,
  };
}

async function get(over: Record<string, unknown> = {}) {
  mockPrisma.user.findUnique.mockResolvedValue(row(over));
  const res = await GET();
  return (await res.json()) as Record<string, unknown>;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireSession.mockResolvedValue({ userId: "creator-1", error: null });
  mockPrisma.portfolio.findMany.mockResolvedValue([]);
});

describe("the entitlement the client is allowed to render", () => {
  // ── INVERTED 2026-08-31 ─────────────────────────────────────────────────
  // WAS "an ACTIVE trial resolves to MAX but is NOT granted the Pro feature
  // set", on the 2026-08-14 ruling that the trial was 5 videos with
  // auto-posting and not the feature set. Owner, 2026-08-31, verbatim:
  // *"Trial gets max feature set"* — reported after the Inspiration nav row was
  // hidden from the owner's own trial account. Inverted, not deleted; the full
  // supersession is recorded on lib/plan-entitlement.ts.
  it("an ACTIVE trial resolves to MAX and IS granted the MAX feature set (was: refused)", async () => {
    const body = await get({ trialEndsAt: new Date(Date.now() + 48 * HOUR) });
    expect(body.effectivePlan).toBe("MAX");
    expect(body.proFeaturesAvailable).toBe(true);
    expect(body.softwareFeaturesAvailable).toBe(true);
    // Including the research agent, which stops at MAX for everyone else
    // (owner, same day: PRO gets the inspiration page but not the ripple agent).
    expect(body.researchAgentAvailable).toBe(true);
  });

  it("a paying PRO subscriber gets the library but NOT the research agent", async () => {
    // The other half of the 2026-08-31 rulings, pinned on the payload the
    // client renders from, so the two endpoints cannot drift on it.
    const body = await get({
      plan: "PRO",
      trialEndsAt: null,
      stripeSubscriptionId: "sub_live_pro",
      trialDecisionMade: true,
    });
    expect(body.effectivePlan).toBe("PRO");
    expect(body.softwareFeaturesAvailable).toBe(true);
    expect(body.researchAgentAvailable).toBe(false);
  });

  // ⚠️ INVERTED, NOT DELETED (2026-08-15). Was gated purely by a past
  // `trialEndsAt` (`effectivePlan`'s old date trigger); the owner ruling
  // deleted the clock, so a lapsed date alone no longer collapses anyone to
  // FREE. The fact this test protects — a FINISHED trial reads as FREE here,
  // never the stored MAX column — still holds; the fixture now finishes the
  // trial the way it actually ends: all 5 videos posted.
  it("a LAPSED, undecided trial collapses to FREE despite the MAX column", async () => {
    const body = await get({
      trialEndsAt: new Date(Date.now() - 48 * HOUR),
      trialDecisionMade: false,
      stripeSubscriptionId: null,
      trialPostsPublished: TRIAL_FREE_POSTS,
    });
    expect(body.plan).toBe("MAX");
    expect(body.effectivePlan).toBe("FREE");
    expect(body.proFeaturesAvailable).toBe(false);
    // A SPENT trial keeps nothing — the five-video budget is what the
    // 2026-08-31 supersession deliberately did NOT move.
    expect(body.researchAgentAvailable).toBe(false);
  });

  it("a PAYING subscriber gets both the plan and the features", async () => {
    const body = await get({
      stripeSubscriptionId: "sub_live_1",
      trialDecisionMade: true,
      stripeCustomerId: "cus_1",
    });
    expect(body.effectivePlan).toBe("MAX");
    expect(body.proFeaturesAvailable).toBe(true);
  });

  it("still ships the raw `plan` column — other callers read it — but never alone", async () => {
    // Keeping it is deliberate; what changed is that a client must not decide
    // entitlement from it. Both fields present makes the intent explicit.
    const body = await get({ trialEndsAt: new Date(Date.now() + HOUR) });
    expect(body).toHaveProperty("plan");
    expect(body).toHaveProperty("effectivePlan");
  });
});

describe("hasBillingAccount answers the question the portal route asks", () => {
  it("false without a Stripe customer — POST /api/stripe/portal would 404", async () => {
    expect((await get({ stripeCustomerId: null })).hasBillingAccount).toBe(false);
  });

  it("true with one, so a real subscriber keeps the portal button", async () => {
    expect((await get({ stripeCustomerId: "cus_1" })).hasBillingAccount).toBe(true);
  });
});

describe("the billing and trial internals never reach the wire", () => {
  it("omits stripeCustomerId, stripeSubscriptionId, trialEndsAt and trialDecisionMade", async () => {
    const body = await get({
      stripeCustomerId: "cus_secret",
      stripeSubscriptionId: "sub_secret",
      trialEndsAt: new Date(Date.now() + HOUR),
      trialDecisionMade: true,
    });
    expect(body).not.toHaveProperty("stripeCustomerId");
    expect(body).not.toHaveProperty("stripeSubscriptionId");
    expect(body).not.toHaveProperty("trialEndsAt");
    expect(body).not.toHaveProperty("trialDecisionMade");
    // Belt and braces: no identifier smuggled into another field.
    expect(JSON.stringify(body)).not.toContain("cus_secret");
    expect(JSON.stringify(body)).not.toContain("sub_secret");
    expect(body.hasPaidSubscription).toBe(true);
  });

  it("hasPaidSubscription is false when there is no live subscription", async () => {
    const body = await get({ stripeSubscriptionId: null });
    expect(body.hasPaidSubscription).toBe(false);
    expect(body).not.toHaveProperty("stripeSubscriptionId");
  });
});
