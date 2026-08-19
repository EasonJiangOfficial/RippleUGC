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
// The route now reads ONE extra row on the normal path (`autoEditingUi`: the
// creator's own auto-editing toggle + whether any EditorAssignment names them
// as the creator). Mocked so this file stays pure control-flow.
const mockUserFindUnique = vi.hoisted(() => vi.fn());
const mockDriveCount = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findUnique: (...args: unknown[]) => mockUserFindUnique(...args) },
    driveWatchFolder: { count: (...args: unknown[]) => mockDriveCount(...args) },
  },
}));

vi.mock("@/lib/session", () => ({
  requireSession: (...args: unknown[]) => mockRequireSession(...args),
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

vi.mock("@/lib/alerts/record", () => ({
  recordAlert: (...args: unknown[]) => mockRecordAlert(...args),
}));

// ── Import under test (after mocks) ────────────────────────────────────────
import { GET } from "@/app/api/user/plan/route";

function req(): NextRequest {
  return new NextRequest("http://localhost/api/user/plan");
}

beforeEach(() => {
  vi.clearAllMocks();
  // Default: a logged-in creator.
  mockRequireSession.mockResolvedValue({ userId: "leader-1", error: null });
  // Default: NOT impersonating.
  mockResolveActingUserId.mockResolvedValue({
    actingUserId: "leader-1",
    impersonating: false,
    error: null,
  });
  mockSyncPlanFromStripe.mockResolvedValue({ success: true });
  // Default: an assigned editor AND the toggle left on — the only combination
  // that shows the /editing nav row.
  mockUserFindUnique.mockResolvedValue({
    autoEditingEnabled: true,
    managedByEditor: [{ id: "assignment-1" }],
  });
  mockDriveCount.mockResolvedValue(0);
  mockGetPlanStatus.mockResolvedValue({
    plan: "FREE",
    isPro: false,
    isMax: false,
    trial: { isTrialing: false },
  });
});

describe("GET /api/user/plan · impersonation full-access grant (BUG 1)", () => {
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
    // A leader viewing-as is never an Ultra creator (uses the REAL
    // impersonationViewPlanStatus per this file's mock setup above).
    expect(body.isUltra).toBe(false);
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

  // ── isUltra wiring (API contract) — this is the field the create-page
  // Drive READY-folder toggle (`setIsUltra(data?.isUltra ?? false)`,
  // app/posts/create/page.tsx) reads. getPlanStatus derives the real value
  // (covered in lib/__tests__/plan-effective-status-edge-cases.test.ts); this
  // asserts the ROUTE actually serializes that field through to the JSON body
  // instead of dropping it, for both the true and false cases.
  it("passes through isUltra: true for an ULTRA user", async () => {
    mockGetPlanStatus.mockResolvedValue({
      plan: "ULTRA",
      isPro: true,
      isMax: true,
      isUltra: true,
      trial: { isTrialing: false },
    });

    const res = await GET(req());
    const body = await res.json();

    expect(body.isUltra).toBe(true);
  });

  it.each(["FREE", "PRO", "MAX"] as const)(
    "passes through isUltra: false for a %s user",
    async (plan) => {
      mockGetPlanStatus.mockResolvedValue({
        plan,
        isPro: plan !== "FREE",
        isMax: plan === "MAX",
        isUltra: false,
        trial: { isTrialing: false },
      });

      const res = await GET(req());
      const body = await res.json();

      expect(body.isUltra).toBe(false);
    },
  );

  it("records an alert (but still 200s) when the Stripe sync fails", async () => {
    mockSyncPlanFromStripe.mockResolvedValue({ success: false, error: "stripe down" });

    const res = await GET(req());

    expect(res.status).toBe(200);
    expect(mockRecordAlert).toHaveBeenCalledTimes(1);
  });

  it("returns 404 when the user has no plan status row", async () => {
    mockGetPlanStatus.mockResolvedValue(null);

    const res = await GET(req());
    const body = await res.json();

    expect(res.status).toBe(404);
    expect(body.error).toBe("User not found");
  });
});

// ── autoEditingUi: the /editing nav row's ONLY input ──────────────────────
// components/layout/Sidebar.tsx renders the /editing row iff this boolean is
// `=== true`. It is `canSeeAutoEditingUi(hasAssignedEditor, autoEditingEnabled)`
// — an AND — and it is deliberately NOT the plan gate: the owner rejected
// gating this on Pro ("dont gate it to plans gate it to people with assigned
// editors"), so a MAX creator with no editor must still get `false`.
describe("GET /api/user/plan · autoEditingUi (assigned-editor gate)", () => {
  it("true when the creator has an assigned editor and auto-editing is on", async () => {
    const body = await (await GET(req())).json();
    expect(body.autoEditingUi).toBe(true);
  });

  it("false when NO editor is assigned, however the toggle is set", async () => {
    mockUserFindUnique.mockResolvedValue({
      autoEditingEnabled: true,
      managedByEditor: [],
    });
    const body = await (await GET(req())).json();
    expect(body.autoEditingUi).toBe(false);
  });

  it("false when the creator turned their own auto-editing toggle OFF", async () => {
    mockUserFindUnique.mockResolvedValue({
      autoEditingEnabled: false,
      managedByEditor: [{ id: "assignment-1" }],
    });
    const body = await (await GET(req())).json();
    expect(body.autoEditingUi).toBe(false);
  });

  it("a MAX creator with NO assigned editor still gets false — this is not a plan gate", async () => {
    mockGetPlanStatus.mockResolvedValue({
      plan: "MAX",
      isPro: true,
      isMax: true,
      trial: { isTrialing: false },
    });
    mockUserFindUnique.mockResolvedValue({
      autoEditingEnabled: true,
      managedByEditor: [],
    });
    const body = await (await GET(req())).json();
    expect(body.isMax).toBe(true);
    expect(body.autoEditingUi).toBe(false);
  });

  it("reads ONE row, scoped to the session user, with take:1 (no unbounded scan)", async () => {
    await GET(req());
    expect(mockUserFindUnique).toHaveBeenCalledTimes(1);
    expect(mockUserFindUnique).toHaveBeenCalledWith({
      where: { id: "leader-1" },
      select: {
        autoEditingEnabled: true,
        managedByEditor: { take: 1, select: { id: true } },
      },
    });
  });

  it("is carried on the ?drive=1 payload too — the planner fetch must not drop it", async () => {
    mockDriveCount.mockResolvedValue(1);
    mockUserFindUnique
      // 1st call: the editing row. 2nd: the drive branch's createdAt read.
      .mockResolvedValueOnce({
        autoEditingEnabled: true,
        managedByEditor: [{ id: "assignment-1" }],
      })
      .mockResolvedValueOnce({ createdAt: new Date("2026-01-01T00:00:00Z") });

    const res = await GET(new NextRequest("http://localhost/api/user/plan?drive=1"));
    const body = await res.json();

    expect(body.driveLinked).toBe(true);
    expect(body.autoEditingUi).toBe(true);
  });

  it("the impersonation view omits it — a View-as grant has no editor context", async () => {
    mockResolveActingUserId.mockResolvedValue({
      actingUserId: "creator-9",
      impersonating: true,
      error: null,
    });
    const body = await (await GET(req())).json();
    expect(body.autoEditingUi).toBeUndefined();
    // And it must not have spent a query finding that out.
    expect(mockUserFindUnique).not.toHaveBeenCalled();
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
