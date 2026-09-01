/**
 * Guardrail wiring tests — every guarded mutation 403s while an admin act-as
 * session is live, and proceeds normally (past the guard) without one.
 *
 * `guardAdminImpersonation` itself is unit-tested in impersonation.test.ts;
 * here it is mocked so each ROUTE's wiring is pinned:
 *   guard → 403   ⇒ the route returns the guard's 403 and runs nothing else
 *   guard → null  ⇒ the route proceeds to its NEXT step (each test asserts a
 *                   distinguishable post-guard response, proving the guard
 *                   does not block normal users)
 *
 * Guarded surface (the spec's list):
 *   - POST /api/auth/change-password         (credential change)
 *   - DELETE /api/user/delete                (account deletion)
 *   - DELETE /api/brand/delete               (account deletion)
 *   - POST /api/stripe/checkout              (billing)
 *   - POST /api/stripe/portal                (billing — portal can cancel)
 *   - POST /api/pricing/decision/free        (billing — cancels subscription)
 *   - POST /api/community/impersonate/[id]   (no nesting — community View-as)
 *   - POST /api/brand/impersonate/[id]       (no nesting — brand View-as)
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mocks = vi.hoisted(() => ({
  guard: vi.fn(),
  requireSession: vi.fn(),
  requireCommunityLeader: vi.fn(),
  requireBrandManager: vi.fn(),
  requireBrandOwner: vi.fn(),
  startImpersonation: vi.fn(),
  prisma: { user: { findUnique: vi.fn(), delete: vi.fn() } },
  checkRateLimit: vi.fn(),
  cancelStripeSubscription: vi.fn(),
  isRealStripeSubscriptionId: vi.fn(),
  needsTrialDecision: vi.fn(),
  recordAlert: vi.fn(),
}));

vi.mock("@/lib/admin/impersonation", () => ({
  guardAdminImpersonation: () => mocks.guard(),
}));
vi.mock("@/lib/session", () => ({
  requireSession: () => mocks.requireSession(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: (...args: unknown[]) => mocks.checkRateLimit(...args),
}));
// EFFECTIVE_PLAN_SELECT ADDED AT THE v2 MERGE (2026-08-31), same reason as in
// app/api/pricing/decision/__tests__/free.test.ts: the free-decision route this
// file drives now spreads it into its Prisma `select` so the row carries the
// trial's post budget. Taken from `@/lib/plan-entitlement`, the leaf that owns
// it (no next-auth / Prisma imports), so the real select object is used.
vi.mock("@/lib/plan", async () => ({
  EFFECTIVE_PLAN_SELECT: (await import("@/lib/plan-entitlement")).EFFECTIVE_PLAN_SELECT,
  cancelStripeSubscription: (...args: unknown[]) =>
    mocks.cancelStripeSubscription(...args),
  isRealStripeSubscriptionId: (...args: unknown[]) =>
    mocks.isRealStripeSubscriptionId(...args),
}));
// ⛳ SPREADS THE REAL MODULE (v2 merge, 2026-08-31). This stub listed
// `needsTrialDecision` alone, which was the whole trial-gate surface `lib/plan.ts`
// touched on `main`. This branch's `EFFECTIVE_PLAN_SELECT` also pulls
// `TRIAL_POSTS_SELECT` (the trial's post budget rides along in the same Prisma
// select), so a hand-listed mock now fails at import with "No export is defined".
// Spreading keeps the one behaviour this file actually pins — the gate never
// fires — without having to track every constant the gate grows.
vi.mock("@/lib/trial-gate", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/trial-gate")>()),
  needsTrialDecision: (...args: unknown[]) => mocks.needsTrialDecision(...args),
}));
vi.mock("@/lib/stripe", () => ({
  stripe: {
    billingPortal: { sessions: { create: vi.fn() } },
    checkout: { sessions: { create: vi.fn() } },
  },
  PLANS: {},
  planForPriceId: vi.fn(),
}));
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: (...args: unknown[]) => mocks.recordAlert(...args),
  }),
);
vi.mock("@/lib/community", () => ({
  requireCommunityLeader: () => mocks.requireCommunityLeader(),
  startImpersonation: (...args: unknown[]) => mocks.startImpersonation(...args),
}));
vi.mock("@/lib/brand-auth", () => ({
  requireBrandManager: () => mocks.requireBrandManager(),
  requireBrandOwner: () => mocks.requireBrandOwner(),
}));

import { POST as changePassword } from "@/app/api/auth/change-password/route";
import { DELETE as deleteUser } from "@/app/api/user/delete/route";
import { DELETE as deleteBrand } from "@/app/api/brand/delete/route";
import { POST as stripeCheckout } from "@/app/api/stripe/checkout/route";
import { POST as stripePortal } from "@/app/api/stripe/portal/route";
import { POST as pricingFree } from "@/app/api/pricing/decision/free/route";
import { POST as communityViewAs } from "@/app/api/community/impersonate/[creatorId]/route";
import { POST as brandViewAs } from "@/app/api/brand/impersonate/[creatorId]/route";

const USER = "user-1";
const BLOCKED = () =>
  NextResponse.json(
    { error: "This action is disabled while logged in as another user (admin impersonation). Exit the session first." },
    { status: 403 },
  );

function jsonReq(path: string, method: string, body?: unknown): NextRequest {
  return new NextRequest(`http://localhost${path}`, {
    method,
    headers: { "content-type": "application/json" },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

function ctx(creatorId: string) {
  return { params: Promise.resolve({ creatorId }) };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireSession.mockResolvedValue({
    session: { user: { id: USER } },
    userId: USER,
    error: null,
  });
  // Brand delete now authorizes via requireBrandOwner (team-aware, owner-only)
  // BEFORE the guard — default to a resolved owner so the guard's behavior is
  // what each test below actually exercises.
  mocks.requireBrandOwner.mockResolvedValue({
    userId: USER,
    brandId: USER,
    teamRole: "OWNER",
    error: null,
  });
});

/** Assert a response IS the impersonation guard 403. */
async function expectGuard403(res: Response) {
  expect(res.status).toBe(403);
  const body = await res.json();
  expect(body.error).toMatch(/admin impersonation/i);
}

describe("guardrails · blocked while impersonating (guard → 403)", () => {
  beforeEach(() => {
    mocks.guard.mockResolvedValue(BLOCKED());
  });

  it("POST /api/auth/change-password → 403", async () => {
    const res = await changePassword(
      jsonReq("/api/auth/change-password", "POST", {
        currentPassword: "x",
        newPassword: "longenough",
      }),
    );
    await expectGuard403(res);
    expect(mocks.checkRateLimit).not.toHaveBeenCalled();
  });

  it("DELETE /api/user/delete → 403", async () => {
    const res = await deleteUser(
      jsonReq("/api/user/delete", "DELETE", { confirm: "DELETE" }),
    );
    await expectGuard403(res);
    expect(mocks.prisma.user.delete).not.toHaveBeenCalled();
  });

  it("DELETE /api/brand/delete → 403", async () => {
    const res = await deleteBrand(
      jsonReq("/api/brand/delete", "DELETE", { confirm: "DELETE" }),
    );
    await expectGuard403(res);
    expect(mocks.prisma.user.delete).not.toHaveBeenCalled();
  });

  it("POST /api/stripe/checkout → 403", async () => {
    const res = await stripeCheckout(
      jsonReq("/api/stripe/checkout", "POST", { tier: "PRO", interval: "monthly" }),
    );
    await expectGuard403(res);
    expect(mocks.prisma.user.findUnique).not.toHaveBeenCalled();
  });

  it("POST /api/stripe/portal → 403", async () => {
    const res = await stripePortal(jsonReq("/api/stripe/portal", "POST"));
    await expectGuard403(res);
    expect(mocks.prisma.user.findUnique).not.toHaveBeenCalled();
  });

  it("POST /api/pricing/decision/free → 403 (cancels a subscription)", async () => {
    const res = await pricingFree(jsonReq("/api/pricing/decision/free", "POST"));
    await expectGuard403(res);
    expect(mocks.cancelStripeSubscription).not.toHaveBeenCalled();
  });

  it("POST /api/community/impersonate/[id] → 403 (no nesting)", async () => {
    const res = await communityViewAs(
      jsonReq("/api/community/impersonate/c-1", "POST"),
      ctx("c-1"),
    );
    await expectGuard403(res);
    expect(mocks.requireCommunityLeader).not.toHaveBeenCalled();
    expect(mocks.startImpersonation).not.toHaveBeenCalled();
  });

  it("POST /api/brand/impersonate/[id] → 403 (no nesting)", async () => {
    const res = await brandViewAs(
      jsonReq("/api/brand/impersonate/c-1", "POST"),
      ctx("c-1"),
    );
    await expectGuard403(res);
    expect(mocks.requireBrandManager).not.toHaveBeenCalled();
    expect(mocks.startImpersonation).not.toHaveBeenCalled();
  });
});

describe("guardrails · normal users proceed (guard → null)", () => {
  beforeEach(() => {
    mocks.guard.mockResolvedValue(null);
  });

  it("change-password proceeds to its rate limiter", async () => {
    mocks.checkRateLimit.mockResolvedValue({ allowed: false, retryAfterSec: 60 });
    const res = await changePassword(
      jsonReq("/api/auth/change-password", "POST", {
        currentPassword: "x",
        newPassword: "longenough",
      }),
    );
    expect(res.status).toBe(429); // past the guard, into the limiter
  });

  it("user delete proceeds to body validation", async () => {
    const res = await deleteUser(
      jsonReq("/api/user/delete", "DELETE", { confirm: "nope" }),
    );
    expect(res.status).toBe(400); // past the guard, into zod validation
  });

  it("brand delete proceeds past the guard for an owner (into body validation)", async () => {
    const res = await deleteBrand(
      jsonReq("/api/brand/delete", "DELETE", { confirm: "nope" }),
    );
    expect(res.status).toBe(400); // past the guard, into zod validation
  });

  it("brand delete still 403s a non-owner (requireBrandOwner)", async () => {
    mocks.requireBrandOwner.mockResolvedValue({
      userId: null,
      brandId: null,
      teamRole: null,
      error: NextResponse.json(
        { error: "Owner access required" },
        { status: 403 },
      ),
    });
    const res = await deleteBrand(
      jsonReq("/api/brand/delete", "DELETE", { confirm: "DELETE" }),
    );
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error).toMatch(/owner access required/i); // not the guard 403
    expect(mocks.prisma.user.delete).not.toHaveBeenCalled();
  });

  it("stripe checkout proceeds to body validation", async () => {
    const res = await stripeCheckout(
      jsonReq("/api/stripe/checkout", "POST", { interval: "weekly" }),
    );
    expect(res.status).toBe(400); // past the guard, into zod validation
  });

  it("stripe portal proceeds to the billing-account lookup", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue(null);
    const res = await stripePortal(jsonReq("/api/stripe/portal", "POST"));
    expect(res.status).toBe(404); // "No billing account found"
  });

  it("pricing free-decision proceeds to the user lookup", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue(null);
    const res = await pricingFree(jsonReq("/api/pricing/decision/free", "POST"));
    expect(res.status).toBe(404); // "User not found"
  });

  it("community View-as proceeds to its leader guard", async () => {
    const forbidden = NextResponse.json({ error: "leader only" }, { status: 403 });
    mocks.requireCommunityLeader.mockResolvedValue({
      userId: null,
      communityId: null,
      communityName: null,
      teamRole: null,
      error: forbidden,
    });
    const res = await communityViewAs(
      jsonReq("/api/community/impersonate/c-1", "POST"),
      ctx("c-1"),
    );
    expect(res).toBe(forbidden); // past the guard, into requireCommunityLeader
  });

  it("brand View-as proceeds to its brand-session guard", async () => {
    const forbidden = NextResponse.json({ error: "brand only" }, { status: 403 });
    mocks.requireBrandManager.mockResolvedValue({
      userId: null,
      brandId: null,
      teamRole: null,
      error: forbidden,
    });
    const res = await brandViewAs(
      jsonReq("/api/brand/impersonate/c-1", "POST"),
      ctx("c-1"),
    );
    expect(res).toBe(forbidden); // past the guard, into requireBrandManager
  });
});
