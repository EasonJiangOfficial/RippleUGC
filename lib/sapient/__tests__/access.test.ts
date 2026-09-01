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

  // ── INVERTED AGAIN 2026-08-15 ─────────────────────────────────────────
  // This was `it.each(["FREE", "LITE"])` — both refused. Asked explicitly
  // whether "all the features" included the AI ones that cost real money per
  // use, the owner said: *"Yes — give LITE everything except boosted."* Video
  // Feedback is NOT credit-metered (it costs a provider call, bounded by the
  // per-USER monthly scan cap, which did not move), so the "LITE has no
  // credits" argument that put it in this list was never about this feature.
  //
  // LITE therefore moves to its own ADMITTED case below, and FREE keeps the
  // refusal — FREE is the terminal lapsed state, not a sold tier.
  it("ALLOWS a paying LITE user (was refused until 2026-08-15)", async () => {
    mockFindUnique.mockResolvedValue({
      plan: "LITE",
      trialEndsAt: null,
      stripeSubscriptionId: "sub_real",
      trialDecisionMade: true,
      adminRole: null,
    });
    mockEffectivePlan.mockReturnValue("LITE");
    const { requireSapientAccess } = await load(true);
    const r = await requireSapientAccess();
    expect(r.error).toBeNull();
    expect(r.userId).toBe("u1");
    expect(r.plan).toBe("LITE");
  });

  // The half that matters more: each widening moved ONE boundary and nothing
  // else. A gate that drifts from "MAX only" to "everyone" is the failure mode,
  // so the tiers that must still be refused are pinned by name.
  it.each(["FREE"] as const)(
    "still 403s a %s user with an upgrade flag",
    async (plan) => {
      mockFindUnique.mockResolvedValue({ plan, trialEndsAt: null, adminRole: null });
      mockEffectivePlan.mockReturnValue(plan);
      const { requireSapientAccess } = await load(true);
      const r = await requireSapientAccess();
      expect(r.error?.status).toBe(403);
      const body = await r.error!.json();
      expect(body.upgrade).toBe(true);
      // The copy must not still name a tier list that has since widened twice.
      expect(body.error).toBe("Video Feedback needs a paid plan.");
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

  // ── INVERTED 2026-08-31 ───────────────────────────────────────────────
  // Added 2026-08-14 as "an ACTIVE trial (effectivePlan MAX, no subscription)
  // is refused — not part of the 5-video trial", pinning the ruling that the
  // trial was *"5 videos with auto-posting, auto-warm up, and auto editing"*
  // and nothing else, so `isSoftwareFeatureEligible` refused a trial-funded
  // account even where the tier set admitted MAX.
  //
  // Owner, 2026-08-31, verbatim: *"Trial gets max feature set"*. The
  // trial-funded denial is deleted from `isSoftwareFeatureEligible` and
  // `isProTierFeatureEligible` (lib/plan-entitlement.ts, commit a2355efb3), so
  // an active trial resolves to MAX and is ADMITTED here. Inverted, not
  // deleted: the case still exists to pin how a trial is treated, and the
  // lapsed-trial case above is what keeps the hole closed.
  //
  // `effectivePlan` is mocked to "MAX" for `r.plan`, but the gate runs the REAL
  // `isSoftwareFeatureEligible`, which recomputes effectivePlan internally from
  // these columns — hence the genuine active-trial fixture (future
  // `trialEndsAt`, no `stripeSubscriptionId`, undecided).
  it("ALLOWS an ACTIVE trial (effectivePlan MAX, no subscription) — trial gets the max feature set, 2026-08-31 (was: refused)", async () => {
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
    expect(r.error).toBeNull();
    expect(r.userId).toBe("u1");
    expect(r.plan).toBe("MAX");
  });

  // ⚠️ The other half of that ruling — a trial that is OVER resolves to FREE and
  // loses the whole feature set at once — is already pinned by "a LAPSED MAX
  // trial (effectivePlan FREE) is still refused" above, which stays green. The
  // widening moved exactly one cohort, and that case is what proves it.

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
