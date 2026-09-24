/**
 * Integration tests for GET /api/user/plan — focused on the impersonation
 * ("View as") full-access grant (BUG 1).
 *
 * Contract under test:
 *   - When a community/brand LEADER is doing a read-only "View as" of a creator
 *     (`resolveActingUserId` → impersonating:true), the endpoint must return a
 *     FULL (Max-level) view-access status so EVERY Pro/Max-gated creator page
 *     (Research Desk, Tools, the research console) renders. It must NOT sync
 *     Stripe or read the leader's/creator's real plan in that path.
 *   - When NOT impersonating, the endpoint returns the user's real plan status
 *     (after a Stripe sync attempt) — the pre-existing behaviour, unchanged.
 *   - A resolver error (e.g. 401) short-circuits before any plan work.
 *
 * Prisma, session, the acting-user resolver, Stripe sync, plan status, and the
 * alert recorder are all mocked so this exercises pure route control flow.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// ── Hoisted mocks ──────────────────────────────────────────────────────────
const mockRequireSession = vi.hoisted(() => vi.fn());
const mockResolveActingUserId = vi.hoisted(() => vi.fn());
const mockSyncPlanFromStripe = vi.hoisted(() => vi.fn());
const mockGetPlanStatus = vi.hoisted(() => vi.fn());
const mockRecordAlert = vi.hoisted(() => vi.fn());
const mockUserUpdateMany = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => ({ count: 0 })));

vi.mock("@/lib/session", () => ({
  requireSession: (...args: unknown[]) => mockRequireSession(...args),
}));

/**
 * The route reads three User columns of its own for the pre-V2 loyalty
 * discount (lib/billing/v2-loyalty.ts). The docblock above already promised
 * Prisma was mocked; it was not, and it is now. `null` = no such row = no
 * discount, which is the right default for every case asserted below.
 */
const mockUserFindUnique = vi.hoisted(() =>
  vi.fn(async (..._args: unknown[]) => null),
);
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findUnique: (...a: unknown[]) => mockUserFindUnique(...a),
      updateMany: (...a: unknown[]) => mockUserUpdateMany(...a),
    },
    driveWatchFolder: { count: async () => 0 },
  },
}));

vi.mock("@/lib/community", () => ({
  resolveActingUserId: (...args: unknown[]) => mockResolveActingUserId(...args),
}));

// Mock @/lib/plan but keep the REAL impersonationViewPlanStatus — that helper is
// pure and is the value the route returns while impersonating, so we want to
// assert on its genuine output, not a stub.
vi.mock("@/lib/plan", async () => {
  const actual = await vi.importActual<typeof import("@/lib/plan")>("@/lib/plan");
  return {
    impersonationViewPlanStatus: actual.impersonationViewPlanStatus,
    syncPlanFromStripe: (...args: unknown[]) => mockSyncPlanFromStripe(...args),
    getPlanStatus: (...args: unknown[]) => mockGetPlanStatus(...args),
  };
});

vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: (...args: unknown[]) => mockRecordAlert(...args),
  }),
);

// ── Import under test (after mocks) ────────────────────────────────────────
import { GET } from "@/app/api/user/plan/route";

function req(): NextRequest {
  return new NextRequest("http://localhost/api/user/plan");
}

beforeEach(() => {
  vi.clearAllMocks();
  mockUserUpdateMany.mockResolvedValue({ count: 0 });
  // Default: a logged-in creator.
  mockRequireSession.mockResolvedValue({ userId: "leader-1", error: null });
  // Default: NOT impersonating.
  mockResolveActingUserId.mockResolvedValue({
    actingUserId: "leader-1",
    impersonating: false,
    error: null,
  });
  mockSyncPlanFromStripe.mockResolvedValue({ success: true });
  mockGetPlanStatus.mockResolvedValue({
    plan: "FREE",
    isPro: false,
    isMax: false,
    trial: { isTrialing: false },
  });
});

describe("GET /api/user/plan · impersonation full-access grant (BUG 1)", () => {
  it("uses completed Stripe nonpayment proof for the guarded trial downgrade", async () => {
    mockSyncPlanFromStripe.mockResolvedValue({ success: true, verifiedUnpaidCustomerId: "cus_1" });
    await GET(req());
    expect(mockUserUpdateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        stripeCustomerId: "cus_1", stripeSubscriptionId: null, plan: "MAX",
      }),
      data: { plan: "FREE" },
    }));
  });

  it("does not treat a failed Stripe check as proof for a customer-linked row", async () => {
    mockSyncPlanFromStripe.mockResolvedValue({ success: false, error: "timeout" });
    await GET(req());
    expect(mockUserUpdateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ stripeCustomerId: null }),
    }));
  });

  it("returns FULL Max-level access while impersonating (every gated page unlocks)", async () => {
    mockResolveActingUserId.mockResolvedValue({
      actingUserId: "creator-9",
      impersonating: true,
      error: null,
    });

    const res = await GET(req());
    const body = await res.json();

    expect(res.status).toBe(200);
    // The Research Desk / Sidebar gates key off exactly these fields.
    expect(body.isPro).toBe(true);
    expect(body.isMax).toBe(true);
    expect(body.plan).toBe("MAX");
    expect(body.impersonating).toBe(true);
  });

  it("does NOT sync Stripe or read a real plan while impersonating", async () => {
    mockResolveActingUserId.mockResolvedValue({
      actingUserId: "creator-9",
      impersonating: true,
      error: null,
    });

    await GET(req());

    // The whole point of the view-only grant: the leader's billing is untouched
    // and we don't read the creator's DB plan in this path.
    expect(mockSyncPlanFromStripe).not.toHaveBeenCalled();
    expect(mockGetPlanStatus).not.toHaveBeenCalled();
    expect(mockRecordAlert).not.toHaveBeenCalled();
  });

  it("does not surface a creator trial CTA while impersonating", async () => {
    mockResolveActingUserId.mockResolvedValue({
      actingUserId: "creator-9",
      impersonating: true,
      error: null,
    });

    const res = await GET(req());
    const body = await res.json();

    // A leader viewing-as is not on a creator trial — the Sidebar must not show
    // trial countdown/CTA blocks over the creator's app.
    expect(body.trialUser).toBe(false);
    expect(body.trial.isTrialing).toBe(false);
    expect(body.trial.trialExpired).toBe(false);
  });
});

describe("GET /api/user/plan · normal (non-impersonating) path", () => {
  it("returns the user's real plan status when NOT impersonating", async () => {
    mockGetPlanStatus.mockResolvedValue({
      plan: "PRO",
      isPro: true,
      isMax: false,
      trial: { isTrialing: false },
    });

    const res = await GET(req());
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.plan).toBe("PRO");
    expect(body.isPro).toBe(true);
    // No synthetic impersonation flag on the real path.
    expect(body.impersonating).toBeUndefined();
    // The real path DOES attempt a Stripe sync + reads the DB plan.
    expect(mockSyncPlanFromStripe).toHaveBeenCalledWith("leader-1");
    expect(mockGetPlanStatus).toHaveBeenCalledWith("leader-1");
  });

  it("a FREE user (not impersonating) does NOT get Pro access", async () => {
    const res = await GET(req());
    const body = await res.json();

    expect(body.plan).toBe("FREE");
    expect(body.isPro).toBe(false);
    expect(body.isMax).toBe(false);
  });

  it("records an alert (but still 200s) when the Stripe sync fails", async () => {
    mockSyncPlanFromStripe.mockResolvedValue({ success: false, error: "stripe down" });

    const res = await GET(req());

    expect(res.status).toBe(200);
    expect(mockRecordAlert).toHaveBeenCalledTimes(1);
  });

  it("returns stored entitlements within the sync budget and handles a late Stripe rejection", async () => {
    vi.useFakeTimers();
    try {
      let rejectSync!: (reason: Error) => void;
      mockSyncPlanFromStripe.mockReturnValue(new Promise((_resolve, reject) => { rejectSync = reject; }));
      let finished = false;
      const response = GET(req()).then((value) => { finished = true; return value; });
      await vi.advanceTimersByTimeAsync(5_999);
      expect(finished).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      const result = await response;
      expect(result.status).toBe(200);
      expect((await result.json()).plan).toBe("FREE");
      expect(mockRecordAlert).toHaveBeenCalledTimes(1);
      expect(mockRecordAlert.mock.calls[0][0].message).toContain("budget");
      // The losing provider promise remains caught after the route returns.
      rejectSync(new Error("late provider timeout"));
      await vi.advanceTimersByTimeAsync(1);
      expect(mockGetPlanStatus).toHaveBeenCalledTimes(1);
      expect(mockRecordAlert).toHaveBeenCalledTimes(1);
    } finally { vi.useRealTimers(); }
  });

  it("returns 404 when the user has no plan status row", async () => {
    mockGetPlanStatus.mockResolvedValue(null);

    const res = await GET(req());
    const body = await res.json();

    expect(res.status).toBe(404);
    expect(body.error).toBe("User not found");
  });
});

describe("GET /api/user/plan · auth short-circuits", () => {
  it("returns the session error before any plan work when unauthenticated", async () => {
    const unauth = NextRequest.prototype; // placeholder, replaced below
    void unauth;
    mockRequireSession.mockResolvedValue({
      userId: null,
      error: new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
      }),
    });

    const res = await GET(req());

    expect(res.status).toBe(401);
    expect(mockResolveActingUserId).not.toHaveBeenCalled();
    expect(mockSyncPlanFromStripe).not.toHaveBeenCalled();
  });

  it("propagates a resolver error (e.g. 401 from cookie scope) and does no plan work", async () => {
    mockResolveActingUserId.mockResolvedValue({
      actingUserId: null,
      impersonating: false,
      error: new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
      }),
    });

    const res = await GET(req());

    expect(res.status).toBe(401);
    expect(mockSyncPlanFromStripe).not.toHaveBeenCalled();
    expect(mockGetPlanStatus).not.toHaveBeenCalled();
  });
});
