import { describe, it, expect, vi, beforeEach } from "vitest";

const mockRequireSession = vi.fn();
const mockFindUnique = vi.fn();
const mockCount = vi.fn();
const mockEffectivePlan = vi.fn();

vi.mock("@/lib/session", () => ({
  requireSession: () => mockRequireSession(),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findUnique: (a: unknown) => mockFindUnique(a) },
    sapientScan: { count: (a: unknown) => mockCount(a) },
  },
}));
vi.mock("@/lib/plan", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/plan")>();
  return {
    ...actual,
    effectivePlan: (u: unknown) => mockEffectivePlan(u),
  };
});

async function load(flagOn: boolean) {
  vi.resetModules();
  process.env.SAPIENT_FEEDBACK_ENABLED = flagOn ? "true" : "false";
  return import("@/lib/sapient/access");
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireSession.mockResolvedValue({ userId: "u1", error: null });
  mockFindUnique.mockResolvedValue({ plan: "MAX", trialEndsAt: null, adminRole: null });
  mockEffectivePlan.mockReturnValue("MAX");
});

describe("requireSapientAccess", () => {
  it("404s when the flag is off, before any session/db work", async () => {
    const { requireSapientAccess } = await load(false);
    const r = await requireSapientAccess();
    expect(r.error?.status).toBe(404);
    expect(mockRequireSession).not.toHaveBeenCalled();
  });

  it("allows a MAX user", async () => {
    const { requireSapientAccess } = await load(true);
    const r = await requireSapientAccess();
    expect(r.error).toBeNull();
    expect(r.userId).toBe("u1");
    expect(r.isAdmin).toBe(false);
  });

  it("allows an ADMIN regardless of billing plan", async () => {
    mockFindUnique.mockResolvedValue({ plan: "FREE", trialEndsAt: null, adminRole: "ADMIN" });
    mockEffectivePlan.mockReturnValue("FREE");
    const { requireSapientAccess } = await load(true);
    const r = await requireSapientAccess();
    expect(r.error).toBeNull();
    expect(r.isAdmin).toBe(true);
  });

  // ── INVERTED 2026-08 ──────────────────────────────────────────────────
  // This case used to be "403s a FREE/PRO user with an upgrade flag" and it
  // asserted the OLD contract: Video Feedback was MAX-only. The owner has
  // since directed that PRO and MAX carry the same feature access, so the
  // assertion is inverted rather than deleted — PRO is now ADMITTED, and the
  // tiers that must still be refused get their own explicit cases below.
  it("ALLOWS a PRO user (was Max-only until the 2026-08 plan-parity change)", async () => {
    mockFindUnique.mockResolvedValue({ plan: "PRO", trialEndsAt: null, adminRole: null });
    mockEffectivePlan.mockReturnValue("PRO");
    const { requireSapientAccess } = await load(true);
    const r = await requireSapientAccess();
    expect(r.error).toBeNull();
    expect(r.userId).toBe("u1");
    expect(r.plan).toBe("PRO");
  });

  // The other half of the widening, and the half that matters more: it moved
  // the MAX/PRO boundary and NOTHING else. A gate that goes from "MAX only" to
  // "everyone" is the failure mode; each tier below PRO is pinned by name.
  it.each(["FREE", "LITE"] as const)(
    "still 403s a %s user with an upgrade flag",
    async (plan) => {
      mockFindUnique.mockResolvedValue({ plan, trialEndsAt: null, adminRole: null });
      mockEffectivePlan.mockReturnValue(plan);
      const { requireSapientAccess } = await load(true);
      const r = await requireSapientAccess();
      expect(r.error?.status).toBe(403);
      const body = await r.error!.json();
      expect(body.upgrade).toBe(true);
      // The copy must not still say "Max-plan feature" now that Pro has it.
      expect(body.error).toBe("Video Feedback is a Pro and Max feature.");
    },
  );

  it("a LAPSED MAX trial (effectivePlan FREE) is still refused", async () => {
    // The stored column says MAX; only the EFFECTIVE plan may admit. Widening
    // to PRO must not turn this into a free-rider hole.
    mockFindUnique.mockResolvedValue({
      plan: "MAX",
      trialEndsAt: new Date(Date.now() - 86_400_000),
      adminRole: null,
    });
    mockEffectivePlan.mockReturnValue("FREE");
    const { requireSapientAccess } = await load(true);
    const r = await requireSapientAccess();
    expect(r.error?.status).toBe(403);
  });

  // NEW 2026-08-14: `effectivePlan` is mocked above to "MAX" for the purpose of
  // this test's `r.plan` assertions, but `requireSapientAccess` now also runs
  // the REAL `isProTierFeatureEligible`, which computes the REAL effectivePlan
  // internally (not through the mocked "@/lib/plan" export — see
  // lib/plan-entitlement.ts). This fixture is a genuine active-trial shape
  // (trialEndsAt in the future, no stripeSubscriptionId), so the real
  // computation agrees with the mock (MAX), but `isTrialFunded` is also true —
  // and AI Video Feedback is not one of the trial's three capabilities
  // (auto-posting, auto-warmup, auto-editing), so it must still be refused.
  it("an ACTIVE trial (effectivePlan MAX, no subscription) is refused — not part of the 5-video trial", async () => {
    mockFindUnique.mockResolvedValue({
      plan: "MAX",
      trialEndsAt: new Date(Date.now() + 86_400_000),
      stripeSubscriptionId: null,
      trialDecisionMade: false,
      adminRole: null,
    });
    mockEffectivePlan.mockReturnValue("MAX");
    const { requireSapientAccess } = await load(true);
    const r = await requireSapientAccess();
    expect(r.error?.status).toBe(403);
    const body = await r.error!.json();
    expect(body.upgrade).toBe(true);
  });

  it("propagates an unauthenticated session error", async () => {
    mockRequireSession.mockResolvedValue({
      userId: null,
      error: { status: 401 },
    });
    const { requireSapientAccess } = await load(true);
    const r = await requireSapientAccess();
    expect(r.error).toEqual({ status: 401 });
  });
});

describe("monthlyScanCount", () => {
  it("counts non-failed scans since the start of the UTC month", async () => {
    mockCount.mockResolvedValue(3);
    const { monthlyScanCount } = await load(true);
    const n = await monthlyScanCount("u1");
    expect(n).toBe(3);
    const where = mockCount.mock.calls[0][0].where;
    expect(where.userId).toBe("u1");
    expect(where.status).toEqual({ not: "FAILED" });
    expect(where.createdAt.gte).toBeInstanceOf(Date);
    expect(where.createdAt.gte.getUTCDate()).toBe(1);
  });
});
