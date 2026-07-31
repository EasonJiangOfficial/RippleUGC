/**
 * Tests for POST/DELETE /api/user/enable-creator — the dual-account opt-in, now
 * ROLE-GATED to managers/owners and placing qualifying rows on the PERMANENT MAX
 * plan (owner directive).
 *
 * Security-critical properties pinned here:
 *  - Auth REQUIRED (401 without a session; prisma never touched).
 *  - ROLE GATE (fail closed): EDITOR / HEAD_EDITOR / VA / unknown roles → 403,
 *    row UNTOUCHED. ALLOW the org owner (role BRAND) or a MANAGER/OWNER seat.
 *  - The write is ALWAYS keyed to the SESSION user id — a body id is IGNORED.
 *  - DELETE only flips the boolean false — NO delete()/deleteMany(), NEVER
 *    touches plan/trial fields, and is NOT role-gated (disable is always allowed).
 *  - Explicit 500 (not an unhandled throw) on a DB failure.
 *
 * Placement properties pinned here:
 *  - An allowed enable on a non-payer row writes plan=MAX + the dual-account
 *    sentinel + trialDecisionMade via a WHERE-guarded updateMany (never demotes).
 *  - A REAL sub_ payer is enabled but billing is left untouched (no plan write).
 *  - An operator-provisioned row (sentinel / ULTRA / ADMIN) is enabled without a
 *    plan rewrite (never downgraded).
 *  - The optimistic-lock fallback (updateMany matched 0 rows) re-reads and still
 *    lands on the correct outcome — never a bare enable with no uplift.
 *
 * The REAL gate + placement helpers are used (no mock) so the route + decisions
 * are exercised together; findUnique / brandTeamMember.findMany drive each case.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";
import { DUAL_ACCOUNT_SUBSCRIPTION_ID } from "@/lib/plan";

const mockRequireSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({
  requireSession: (...args: unknown[]) => mockRequireSession(...args),
}));

const mockUserFindUnique = vi.hoisted(() => vi.fn());
const mockUserFindMany = vi.hoisted(() => vi.fn());
const mockUserUpdate = vi.hoisted(() => vi.fn());
const mockUserUpdateMany = vi.hoisted(() => vi.fn());
const mockUserDelete = vi.hoisted(() => vi.fn());
const mockUserDeleteMany = vi.hoisted(() => vi.fn());
const mockMemberFindMany = vi.hoisted(() => vi.fn());
// The anti-recycle taint check (hasRecycleTaintedSocials) reads these two.
const mockConnectedFindMany = vi.hoisted(() => vi.fn());
const mockFingerprintFindMany = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findUnique: (...args: unknown[]) => mockUserFindUnique(...args),
      findMany: (...args: unknown[]) => mockUserFindMany(...args),
      update: (...args: unknown[]) => mockUserUpdate(...args),
      updateMany: (...args: unknown[]) => mockUserUpdateMany(...args),
      delete: (...args: unknown[]) => mockUserDelete(...args),
      deleteMany: (...args: unknown[]) => mockUserDeleteMany(...args),
    },
    brandTeamMember: {
      findMany: (...args: unknown[]) => mockMemberFindMany(...args),
    },
    connectedAccount: {
      findMany: (...args: unknown[]) => mockConnectedFindMany(...args),
    },
    socialAccountFingerprint: {
      findMany: (...args: unknown[]) => mockFingerprintFindMany(...args),
    },
  },
}));

import { POST, DELETE } from "../route";

const USER_ID = "brand-owner-1";
const OTHER_USER_ID = "victim-2";
const TEN_DAYS = 10 * 24 * 60 * 60 * 1000;

/** A DB user row shape as returned by the route's findUnique select. */
function dbUser(overrides: Record<string, unknown> = {}) {
  return {
    plan: "FREE",
    trialEndsAt: null,
    stripeSubscriptionId: null,
    trialDecisionMade: false,
    role: "BRAND", // default: org owner (allowed)
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireSession.mockResolvedValue({
    session: { user: { id: USER_ID } },
    userId: USER_ID,
    error: null,
  });
  // Default: a FREE org owner (allowed → placed on MAX).
  mockUserFindUnique.mockResolvedValue(dbUser({ plan: "FREE", role: "BRAND" }));
  mockMemberFindMany.mockResolvedValue([]);
  mockUserUpdateMany.mockResolvedValue({ count: 1 });
  mockUserUpdate.mockResolvedValue({ id: USER_ID, isCreatorEnabled: true });
  // Default: NO connected socials → the recycle-taint check resolves clean
  // without touching the fingerprint / original-owner reads.
  mockConnectedFindMany.mockResolvedValue([]);
  mockFingerprintFindMany.mockResolvedValue([]);
  mockUserFindMany.mockResolvedValue([]);
});

/** Seed the taint-check mocks with a RAIL-ACTED state (foreign, non-paying). */
function seedRecycleTaint() {
  mockConnectedFindMany.mockResolvedValue([
    { platform: "TIKTOK", platformUserId: "recycled-social-1" },
  ]);
  mockFingerprintFindMany.mockResolvedValue([{ firstUserId: OTHER_USER_ID }]);
  mockUserFindMany.mockResolvedValue([
    { id: OTHER_USER_ID, stripeSubscriptionId: null },
  ]);
}

describe("POST — auth + not-found guards", () => {
  it("returns 401 without a session and never reads or writes", async () => {
    mockRequireSession.mockResolvedValue({
      session: null,
      userId: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });
    const res = await POST();
    expect(res.status).toBe(401);
    expect(mockUserFindUnique).not.toHaveBeenCalled();
    expect(mockUserUpdate).not.toHaveBeenCalled();
    expect(mockUserUpdateMany).not.toHaveBeenCalled();
  });

  it("returns 404 when the session user row is gone", async () => {
    mockUserFindUnique.mockResolvedValue(null);
    const res = await POST();
    expect(res.status).toBe(404);
    expect(mockUserUpdate).not.toHaveBeenCalled();
    expect(mockUserUpdateMany).not.toHaveBeenCalled();
  });
});

describe("POST — ROLE GATE (fail closed): editors / VAs / unknown → 403, row untouched", () => {
  async function expect403Untouched() {
    const res = await POST();
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(typeof body.error).toBe("string");
    expect(body.error).toMatch(/manager|owner/i);
    // NOTHING was written — no plan write, no flag flip.
    expect(mockUserUpdate).not.toHaveBeenCalled();
    expect(mockUserUpdateMany).not.toHaveBeenCalled();
  }

  it("EDITOR-only staff → 403", async () => {
    mockUserFindUnique.mockResolvedValue(dbUser({ role: "CREATOR" }));
    mockMemberFindMany.mockResolvedValue([{ role: "EDITOR" }]);
    await expect403Untouched();
  });

  it("HEAD_EDITOR-only staff → 403", async () => {
    mockUserFindUnique.mockResolvedValue(dbUser({ role: "CREATOR" }));
    mockMemberFindMany.mockResolvedValue([{ role: "HEAD_EDITOR" }]);
    await expect403Untouched();
  });

  it("VA-only staff → 403", async () => {
    mockUserFindUnique.mockResolvedValue(dbUser({ role: "CREATOR" }));
    mockMemberFindMany.mockResolvedValue([{ role: "VA" }]);
    await expect403Untouched();
  });

  it("a plain creator with NO memberships → 403", async () => {
    mockUserFindUnique.mockResolvedValue(dbUser({ role: "CREATOR" }));
    mockMemberFindMany.mockResolvedValue([]);
    await expect403Untouched();
  });

  it("an unknown/garbage membership role → 403 (fail closed)", async () => {
    mockUserFindUnique.mockResolvedValue(dbUser({ role: "CREATOR" }));
    mockMemberFindMany.mockResolvedValue([{ role: "SUPERUSER" }]);
    await expect403Untouched();
  });
});

describe("POST — PERMANENT MAX placement for ALLOWED non-payers", () => {
  /** Assert the guarded updateMany wrote plan=MAX + sentinel + trialDecisionMade. */
  function expectMaxPlacementWrite(readPlan: string, readSub: string | null) {
    expect(mockUserUpdateMany).toHaveBeenCalledTimes(1);
    const call = mockUserUpdateMany.mock.calls[0][0] as {
      where: Record<string, unknown>;
      data: Record<string, unknown>;
    };
    // WHERE is the optimistic lock: session id + the READ SNAPSHOT's plan + sub.
    expect(call.where).toEqual({
      id: USER_ID,
      plan: readPlan,
      stripeSubscriptionId: readSub,
    });
    // The write sets EXACTLY these four keys.
    expect(Object.keys(call.data).sort()).toEqual(
      [
        "isCreatorEnabled",
        "plan",
        "stripeSubscriptionId",
        "trialDecisionMade",
      ].sort(),
    );
    expect(call.data.isCreatorEnabled).toBe(true);
    expect(call.data.plan).toBe("MAX");
    expect(call.data.stripeSubscriptionId).toBe(DUAL_ACCOUNT_SUBSCRIPTION_ID);
    expect(call.data.trialDecisionMade).toBe(true);
    // Plain update() is NOT used on the winning placement path.
    expect(mockUserUpdate).not.toHaveBeenCalled();
  }

  it("org OWNER (role BRAND, brand org), FREE → placed on MAX + sentinel", async () => {
    mockUserFindUnique.mockResolvedValue(dbUser({ plan: "FREE", role: "BRAND" }));
    const res = await POST();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({
      success: true,
      isCreatorEnabled: true,
      maxGranted: true,
    });
    expectMaxPlacementWrite("FREE", null);
  });

  it("MANAGER team seat, FREE → placed on MAX + sentinel", async () => {
    mockUserFindUnique.mockResolvedValue(dbUser({ plan: "FREE", role: "CREATOR" }));
    mockMemberFindMany.mockResolvedValue([{ role: "MANAGER" }]);
    const res = await POST();
    expect((await res.json()).maxGranted).toBe(true);
    expectMaxPlacementWrite("FREE", null);
  });

  it("OWNER team seat, FREE → placed on MAX + sentinel", async () => {
    mockUserFindUnique.mockResolvedValue(dbUser({ plan: "FREE", role: "CREATOR" }));
    mockMemberFindMany.mockResolvedValue([{ role: "OWNER" }]);
    const res = await POST();
    expect((await res.json()).maxGranted).toBe(true);
    expectMaxPlacementWrite("FREE", null);
  });

  it("community org OWNER (role BRAND) is allowed the same as a brand owner", async () => {
    // The route reads only User.role for the owner case — orgType is irrelevant
    // to the gate, so a community org account (role BRAND) is placed too.
    mockUserFindUnique.mockResolvedValue(dbUser({ plan: "FREE", role: "BRAND" }));
    mockMemberFindMany.mockResolvedValue([]);
    const res = await POST();
    expect((await res.json()).maxGranted).toBe(true);
    expectMaxPlacementWrite("FREE", null);
  });

  it("THE GAP CASE — stored MAX but lapsed+undecided (no sub) → re-placed on permanent MAX", async () => {
    mockUserFindUnique.mockResolvedValue(
      dbUser({
        plan: "MAX",
        role: "BRAND",
        trialEndsAt: new Date(Date.now() - TEN_DAYS),
        trialDecisionMade: false,
        stripeSubscriptionId: null,
      }),
    );
    const res = await POST();
    expect((await res.json()).maxGranted).toBe(true);
    // The CAS guard pins the READ plan (MAX) + sub (null).
    expectMaxPlacementWrite("MAX", null);
  });
});

describe("POST — real Stripe payer: enabled but billing UNTOUCHED", () => {
  it("PRO payer (real sub_) → flag flipped, NO plan write, message returned", async () => {
    mockUserFindUnique.mockResolvedValue(
      dbUser({ plan: "PRO", role: "BRAND", stripeSubscriptionId: "sub_realStripe" }),
    );
    const res = await POST();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.isCreatorEnabled).toBe(true);
    expect(body.maxGranted).toBe(false);
    expect(typeof body.message).toBe("string");
    // NO plan write at all — only the flag flip.
    expect(mockUserUpdateMany).not.toHaveBeenCalled();
    expect(mockUserUpdate).toHaveBeenCalledTimes(1);
    const call = mockUserUpdate.mock.calls[0][0] as {
      where: { id: string };
      data: Record<string, unknown>;
    };
    expect(call.where).toEqual({ id: USER_ID });
    expect(Object.keys(call.data)).toEqual(["isCreatorEnabled"]);
    expect(call.data.isCreatorEnabled).toBe(true);
  });
});

describe("POST — operator-provisioned row: enabled without a plan rewrite (never downgraded)", () => {
  async function expectFlagOnlyMaxGranted() {
    const res = await POST();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({
      success: true,
      isCreatorEnabled: true,
      maxGranted: true,
    });
    expect(mockUserUpdateMany).not.toHaveBeenCalled();
    expect(mockUserUpdate).toHaveBeenCalledTimes(1);
    const call = mockUserUpdate.mock.calls[0][0] as { data: Record<string, unknown> };
    expect(Object.keys(call.data)).toEqual(["isCreatorEnabled"]);
  }

  /**
   * ⚠️ SPEC Q17 INVERTED THIS ONE, AND THE INVERSION IS THE SAFE DIRECTION.
   *
   * ULTRA used to sit beside ADMIN as an operator tier that already delivered
   * MAX-or-better, so an enable left it alone. Q17 narrows ULTRA to MAX — and a
   * MAX row with NO subscription anchor is not durable: `effectivePlan` demotes
   * it to FREE at trial-end. Leaving such a row untouched would silently
   * downgrade the creator later.
   *
   * So a residual ULTRA row with no anchor now takes the place-max path, which
   * stamps the operator sentinel + trialDecisionMade — the SAME anchoring the
   * migration's step 1 performs, arrived at from the other direction. A residual
   * ULTRA row that DOES carry a sentinel is still left alone (pinned in
   * lib/creator/__tests__/creator-account-gate.test.ts).
   */
  it("residual ULTRA (no sub) → place-max ANCHORS the row (sentinel + trialDecisionMade)", async () => {
    mockUserFindUnique.mockResolvedValue(
      dbUser({ plan: "ULTRA", role: "BRAND", stripeSubscriptionId: null }),
    );
    const res = await POST();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      success: true,
      isCreatorEnabled: true,
      maxGranted: true,
    });
    // Flag-only write NOT used; the guarded optimistic-lock write is.
    expect(mockUserUpdate).not.toHaveBeenCalled();
    expect(mockUserUpdateMany).toHaveBeenCalledTimes(1);
    const call = mockUserUpdateMany.mock.calls[0][0] as {
      where: Record<string, unknown>;
      data: Record<string, unknown>;
    };
    // CAS-guarded on the READ SNAPSHOT so a concurrent webhook is never clobbered.
    expect(call.where).toEqual({
      id: USER_ID,
      plan: "ULTRA",
      stripeSubscriptionId: null,
    });
    expect(call.data).toEqual({
      isCreatorEnabled: true,
      plan: "MAX",
      stripeSubscriptionId: DUAL_ACCOUNT_SUBSCRIPTION_ID,
      trialDecisionMade: true,
    });
  });

  it("ADMIN (no sub) → flag only", async () => {
    mockUserFindUnique.mockResolvedValue(
      dbUser({ plan: "ADMIN", role: "BRAND", stripeSubscriptionId: null }),
    );
    await expectFlagOnlyMaxGranted();
  });

  it("MAX already anchored by the sentinel → flag only (idempotent, no rewrite)", async () => {
    mockUserFindUnique.mockResolvedValue(
      dbUser({
        plan: "MAX",
        role: "BRAND",
        stripeSubscriptionId: DUAL_ACCOUNT_SUBSCRIPTION_ID,
        trialDecisionMade: true,
      }),
    );
    await expectFlagOnlyMaxGranted();
  });
});

describe("POST — ANTI-RECYCLE: a rail-acted row is enabled FLAG-ONLY, honestly", () => {
  it("rail-demoted row (FREE, no sub) → enable succeeds, NO MAX write, maxGranted=false + support message", async () => {
    // The post-demotion residue: plan FREE, decision made, marker burned —
    // exactly the shape the rail leaves (sentinel already cleared).
    mockUserFindUnique.mockResolvedValue(
      dbUser({ plan: "FREE", role: "BRAND", trialDecisionMade: true }),
    );
    seedRecycleTaint();
    const res = await POST();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.isCreatorEnabled).toBe(true);
    // HONEST: no MAX was granted and the response never claims it was.
    expect(body.maxGranted).toBe(false);
    expect(body.message).toMatch(/isn't eligible/i);
    expect(body.message).toMatch(/support/i);
    // NEVER the guarded MAX write — only the flag flip.
    expect(mockUserUpdateMany).not.toHaveBeenCalled();
    expect(mockUserUpdate).toHaveBeenCalledTimes(1);
    const call = mockUserUpdate.mock.calls[0][0] as {
      where: { id: string };
      data: Record<string, unknown>;
    };
    expect(call.where).toEqual({ id: USER_ID });
    expect(Object.keys(call.data)).toEqual(["isCreatorEnabled"]);
  });

  it("rail-demotion residue {FREE + sentinel} + tainted → flag only, maxGranted=false", async () => {
    // Pre-hygiene-fix residue: the demotion wrote plan FREE but left the
    // sentinel. Must NOT read as already-provisioned (maxGranted lie) and must
    // NOT be re-placed while tainted.
    mockUserFindUnique.mockResolvedValue(
      dbUser({
        plan: "FREE",
        role: "BRAND",
        stripeSubscriptionId: DUAL_ACCOUNT_SUBSCRIPTION_ID,
        trialDecisionMade: true,
      }),
    );
    seedRecycleTaint();
    const res = await POST();
    const body = await res.json();
    expect(body.maxGranted).toBe(false);
    expect(typeof body.message).toBe("string");
    expect(mockUserUpdateMany).not.toHaveBeenCalled();
  });

  it("REGRESSION (the heal path): previously-trialed owner whose socials are fingerprinted to THEMSELVES → still placed on MAX", async () => {
    mockUserFindUnique.mockResolvedValue(
      dbUser({
        plan: "MAX",
        role: "BRAND",
        trialEndsAt: new Date(Date.now() - TEN_DAYS),
        trialDecisionMade: false,
      }),
    );
    mockConnectedFindMany.mockResolvedValue([
      { platform: "TIKTOK", platformUserId: "own-social-1" },
    ]);
    mockFingerprintFindMany.mockResolvedValue([{ firstUserId: USER_ID }]);
    const res = await POST();
    expect(res.status).toBe(200);
    expect((await res.json()).maxGranted).toBe(true);
    // The guarded permanent-MAX write ran.
    expect(mockUserUpdateMany).toHaveBeenCalledTimes(1);
    const call = mockUserUpdateMany.mock.calls[0][0] as {
      data: Record<string, unknown>;
    };
    expect(call.data.plan).toBe("MAX");
    expect(call.data.stripeSubscriptionId).toBe(DUAL_ACCOUNT_SUBSCRIPTION_ID);
  });

  it("legit transfer (foreign fingerprint but the original IS a sub_ payer) → still placed on MAX", async () => {
    mockUserFindUnique.mockResolvedValue(dbUser({ plan: "FREE", role: "BRAND" }));
    mockConnectedFindMany.mockResolvedValue([
      { platform: "TIKTOK", platformUserId: "transferred-social" },
    ]);
    mockFingerprintFindMany.mockResolvedValue([{ firstUserId: OTHER_USER_ID }]);
    mockUserFindMany.mockResolvedValue([
      { id: OTHER_USER_ID, stripeSubscriptionId: "sub_payingOriginal" },
    ]);
    const res = await POST();
    expect((await res.json()).maxGranted).toBe(true);
    expect(mockUserUpdateMany).toHaveBeenCalledTimes(1);
  });
});

describe("POST — dead-end residue {FREE + sentinel}, rail-clean → RE-PLACED honestly", () => {
  it("FREE + dual-account sentinel with clean fingerprints → guarded MAX re-placement, not a flag-only maxGranted lie", async () => {
    // e.g. after the admin false-positive heal re-pointed the fingerprints:
    // the row is still {FREE + sentinel} but no longer tainted → it is a
    // placement CANDIDATE again (never "already-provisioned", which would
    // report maxGranted=true for a FREE outcome).
    mockUserFindUnique.mockResolvedValue(
      dbUser({
        plan: "FREE",
        role: "BRAND",
        stripeSubscriptionId: DUAL_ACCOUNT_SUBSCRIPTION_ID,
        trialDecisionMade: true,
      }),
    );
    const res = await POST();
    expect(res.status).toBe(200);
    expect((await res.json()).maxGranted).toBe(true);
    expect(mockUserUpdateMany).toHaveBeenCalledTimes(1);
    const call = mockUserUpdateMany.mock.calls[0][0] as {
      where: Record<string, unknown>;
      data: Record<string, unknown>;
    };
    // CAS-guarded on the READ sentinel value; the write re-anchors MAX.
    expect(call.where).toEqual({
      id: USER_ID,
      plan: "FREE",
      stripeSubscriptionId: DUAL_ACCOUNT_SUBSCRIPTION_ID,
    });
    expect(call.data.plan).toBe("MAX");
    expect(call.data.stripeSubscriptionId).toBe(DUAL_ACCOUNT_SUBSCRIPTION_ID);
    expect(call.data.trialDecisionMade).toBe(true);
  });
});

describe("POST — optimistic-lock fallback lands on the correct outcome", () => {
  it("CAS miss then a fresh row that already has the sentinel MAX → flag only, maxGranted true", async () => {
    // Read snapshot = FREE placement candidate; the guarded updateMany matches 0
    // rows because a concurrent dual-account enable already placed MAX+sentinel.
    mockUserFindUnique
      .mockResolvedValueOnce(dbUser({ plan: "FREE", role: "BRAND" }))
      // Re-read after the CAS miss: already MAX via the sentinel.
      .mockResolvedValueOnce({
        plan: "MAX",
        trialEndsAt: null,
        stripeSubscriptionId: DUAL_ACCOUNT_SUBSCRIPTION_ID,
        trialDecisionMade: true,
      });
    mockUserUpdateMany.mockResolvedValue({ count: 0 });
    const res = await POST();
    const body = await res.json();
    expect(body).toEqual({
      success: true,
      isCreatorEnabled: true,
      maxGranted: true,
    });
    // First attempt tried the guarded MAX write (0 rows); fallback flipped the flag.
    expect(mockUserUpdateMany).toHaveBeenCalledTimes(1);
    expect(mockUserUpdate).toHaveBeenCalledWith({
      where: { id: USER_ID },
      data: { isCreatorEnabled: true },
    });
  });

  it("CAS miss then a fresh row that is now a REAL payer (webhook won) → billing untouched", async () => {
    mockUserFindUnique
      .mockResolvedValueOnce(dbUser({ plan: "FREE", role: "BRAND" }))
      // Re-read: a Stripe webhook installed a real subscription mid-flight.
      .mockResolvedValueOnce({
        plan: "PRO",
        trialEndsAt: null,
        stripeSubscriptionId: "sub_webhookWon",
        trialDecisionMade: true,
      });
    mockUserUpdateMany.mockResolvedValue({ count: 0 });
    const res = await POST();
    const body = await res.json();
    expect(body.maxGranted).toBe(false);
    expect(typeof body.message).toBe("string");
    // We NEVER clobbered the fresh real sub — only a flag flip.
    expect(mockUserUpdate).toHaveBeenCalledWith({
      where: { id: USER_ID },
      data: { isCreatorEnabled: true },
    });
  });

  it("re-decide still qualifies → a SECOND guarded MAX write is attempted", async () => {
    mockUserFindUnique
      .mockResolvedValueOnce(dbUser({ plan: "FREE", role: "BRAND" }))
      // Re-read still a placement candidate (rare) → retry the MAX write.
      .mockResolvedValueOnce({
        plan: "FREE",
        trialEndsAt: null,
        stripeSubscriptionId: null,
        trialDecisionMade: false,
      });
    // First guarded write misses, second succeeds.
    mockUserUpdateMany
      .mockResolvedValueOnce({ count: 0 })
      .mockResolvedValueOnce({ count: 1 });
    const res = await POST();
    expect((await res.json()).maxGranted).toBe(true);
    expect(mockUserUpdateMany).toHaveBeenCalledTimes(2);
  });

  it("HONESTY: double-CAS-miss with the row STILL unanchored → maxGranted=false (flag written, MAX was NOT)", async () => {
    const freeCandidate = {
      plan: "FREE",
      trialEndsAt: null,
      stripeSubscriptionId: null,
      trialDecisionMade: false,
    };
    mockUserFindUnique
      .mockResolvedValueOnce(dbUser({ plan: "FREE", role: "BRAND" })) // initial
      .mockResolvedValueOnce(freeCandidate) // re-read after miss 1
      .mockResolvedValueOnce(freeCandidate) // re-read after miss 2
      .mockResolvedValueOnce(freeCandidate); // terminal settled re-read
    // BOTH guarded writes miss — the loop exhausts.
    mockUserUpdateMany.mockResolvedValue({ count: 0 });
    const res = await POST();
    expect(res.status).toBe(200);
    const body = await res.json();
    // The stale decision said place-max, but only the FLAG was written — the
    // response must reflect the ACTUAL stored state, never claim MAX.
    expect(body).toEqual({
      success: true,
      isCreatorEnabled: true,
      maxGranted: false,
    });
    expect(mockUserUpdateMany).toHaveBeenCalledTimes(2);
    // Terminal write is the flag-only shape, and the settled state was re-read
    // AFTER it (4 findUnique calls: initial + 2 loop re-reads + settled).
    expect(mockUserUpdate).toHaveBeenCalledWith({
      where: { id: USER_ID },
      data: { isCreatorEnabled: true },
    });
    expect(mockUserFindUnique).toHaveBeenCalledTimes(4);
  });

  it("HONESTY: double-CAS-miss where the settled row IS sentinel-MAX → maxGranted=true (derived from stored state)", async () => {
    const freeCandidate = {
      plan: "FREE",
      trialEndsAt: null,
      stripeSubscriptionId: null,
      trialDecisionMade: false,
    };
    mockUserFindUnique
      .mockResolvedValueOnce(dbUser({ plan: "FREE", role: "BRAND" }))
      .mockResolvedValueOnce(freeCandidate)
      .mockResolvedValueOnce(freeCandidate)
      // Terminal settled re-read: a concurrent enable anchored MAX+sentinel.
      .mockResolvedValueOnce({
        plan: "MAX",
        trialEndsAt: null,
        stripeSubscriptionId: DUAL_ACCOUNT_SUBSCRIPTION_ID,
        trialDecisionMade: true,
      });
    mockUserUpdateMany.mockResolvedValue({ count: 0 });
    const res = await POST();
    const body = await res.json();
    expect(body).toEqual({
      success: true,
      isCreatorEnabled: true,
      maxGranted: true,
    });
  });

  it("HONESTY: double-CAS-miss settling on a REAL payer → maxGranted=false + billing-untouched message", async () => {
    const freeCandidate = {
      plan: "FREE",
      trialEndsAt: null,
      stripeSubscriptionId: null,
      trialDecisionMade: false,
    };
    mockUserFindUnique
      .mockResolvedValueOnce(dbUser({ plan: "FREE", role: "BRAND" }))
      .mockResolvedValueOnce(freeCandidate)
      .mockResolvedValueOnce(freeCandidate)
      .mockResolvedValueOnce({
        plan: "PRO",
        trialEndsAt: null,
        stripeSubscriptionId: "sub_settledPayer",
        trialDecisionMade: true,
      });
    mockUserUpdateMany.mockResolvedValue({ count: 0 });
    const res = await POST();
    const body = await res.json();
    expect(body.maxGranted).toBe(false);
    expect(body.message).toMatch(/paid plan is unchanged/i);
  });
});

describe("POST — 500 on DB failure (explicit, not a throw)", () => {
  it("findUnique throws → 500", async () => {
    mockUserFindUnique.mockRejectedValueOnce(new Error("db down"));
    const res = await POST();
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({
      error: "Failed to update creator account status",
    });
  });

  it("membership findMany throws → 500", async () => {
    mockMemberFindMany.mockRejectedValueOnce(new Error("db down"));
    const res = await POST();
    expect(res.status).toBe(500);
  });

  it("placement updateMany throws → 500", async () => {
    mockUserUpdateMany.mockRejectedValueOnce(new Error("db down"));
    const res = await POST();
    expect(res.status).toBe(500);
  });
});

describe("cross-tenant / privilege — caller can only ever touch their OWN row", () => {
  it("reads (user + memberships) and writes are keyed to the SESSION id, never a body id", async () => {
    // ADMIN is the operator tier that still resolves "already-provisioned", so
    // the route takes the flag-only write this assertion inspects. (It was ULTRA
    // before spec Q17; that plan now takes the place-max path instead.)
    mockUserFindUnique.mockResolvedValue(
      dbUser({ plan: "ADMIN", role: "BRAND" }),
    );
    await POST();
    const readCall = mockUserFindUnique.mock.calls[0][0] as { where: { id: string } };
    expect(readCall.where.id).toBe(USER_ID);
    expect(readCall.where.id).not.toBe(OTHER_USER_ID);
    const memCall = mockMemberFindMany.mock.calls[0][0] as {
      where: { userId: string };
    };
    expect(memCall.where.userId).toBe(USER_ID);
    const writeCall = mockUserUpdate.mock.calls[0][0] as { where: { id: string } };
    expect(writeCall.where.id).toBe(USER_ID);
  });

  it("writes to whatever id requireSession resolves (admin act-as target), never a body id", async () => {
    mockRequireSession.mockResolvedValue({
      session: { user: { id: "acted-as-3" } },
      userId: "acted-as-3",
      error: null,
    });
    mockUserFindUnique.mockResolvedValue(dbUser({ plan: "ADMIN", role: "BRAND" }));
    await POST();
    expect(mockUserFindUnique).toHaveBeenCalledWith({
      where: { id: "acted-as-3" },
      select: expect.any(Object),
    });
    expect(mockUserUpdate).toHaveBeenCalledWith({
      where: { id: "acted-as-3" },
      data: { isCreatorEnabled: true },
    });
  });
});

describe("DELETE — disable (non-destructive, never touches plan/trial, NOT role-gated)", () => {
  beforeEach(() => {
    mockUserUpdate.mockResolvedValue({ id: USER_ID, isCreatorEnabled: false });
  });

  it("returns 401 without a session and never writes", async () => {
    mockRequireSession.mockResolvedValue({
      session: null,
      userId: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });
    const res = await DELETE();
    expect(res.status).toBe(401);
    expect(mockUserUpdate).not.toHaveBeenCalled();
  });

  it("sets isCreatorEnabled=false on the caller's own row (no role check, no member read)", async () => {
    const res = await DELETE();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true, isCreatorEnabled: false });
    expect(mockUserUpdate).toHaveBeenCalledWith({
      where: { id: USER_ID },
      data: { isCreatorEnabled: false },
    });
    // DELETE is always allowed — it never loads memberships or gates on role.
    expect(mockMemberFindMany).not.toHaveBeenCalled();
  });

  it("NEVER deletes any row and NEVER touches plan/trial — only the boolean", async () => {
    await DELETE();
    expect(mockUserDelete).not.toHaveBeenCalled();
    expect(mockUserDeleteMany).not.toHaveBeenCalled();
    expect(mockUserUpdateMany).not.toHaveBeenCalled();
    const update = mockUserUpdate.mock.calls[0][0] as { data: Record<string, unknown> };
    expect(Object.keys(update.data)).toEqual(["isCreatorEnabled"]);
    expect(update.data.isCreatorEnabled).toBe(false);
    expect(update.data).not.toHaveProperty("plan");
    expect(update.data).not.toHaveProperty("stripeSubscriptionId");
    expect(update.data).not.toHaveProperty("trialDecisionMade");
  });

  it("returns an explicit 500 when the DB write fails", async () => {
    mockUserUpdate.mockRejectedValueOnce(new Error("db down"));
    const res = await DELETE();
    expect(res.status).toBe(500);
  });
});
