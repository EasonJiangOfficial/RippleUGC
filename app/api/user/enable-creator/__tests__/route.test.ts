/**
 * Tests for POST/DELETE /api/user/enable-creator — the dual-account opt-in and
 * the first-enable MAX-trial grant (owner directive #77).
 *
 * Security-critical properties pinned here (preserved from before the grant):
 *  - Auth REQUIRED (401 without a session; prisma never touched).
 *  - The write is ALWAYS keyed to the SESSION user id — a `userId`/`id` in the
 *    request body is IGNORED (a caller can only toggle THEIR OWN flag).
 *  - POST sets isCreatorEnabled=true; DELETE sets it false.
 *  - DELETE only flips the boolean — NO delete()/deleteMany(), and it NEVER
 *    touches plan/trial fields (including the one-shot marker).
 *  - Explicit 500 (not an unhandled throw) on a DB failure.
 *
 * Grant properties pinned here:
 *  - A first enable on a below-MAX (effective FREE) row grants a fresh 7-day MAX
 *    trial via a `creatorTrialGrantedAt IS NULL`-guarded updateMany, writing ONLY
 *    trialEndsAt + the marker (never plan / trialDecisionMade).
 *  - No-op (plain enable) when already MAX/ULTRA/ADMIN, active trial, paying PRO,
 *    or already granted once (the one-shot marker) — toggle cycles never re-grant.
 *  - Concurrency loser (updateMany matched 0 rows) falls back to a plain enable.
 *
 * The REAL grant helper is used (no mock) so the route + decision are exercised
 * together; findUnique returns drive each plan state.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";
import { TRIAL_DURATION_MS } from "@/lib/stripe";

const mockRequireSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({
  requireSession: (...args: unknown[]) => mockRequireSession(...args),
}));

const mockUserFindUnique = vi.hoisted(() => vi.fn());
const mockUserUpdate = vi.hoisted(() => vi.fn());
const mockUserUpdateMany = vi.hoisted(() => vi.fn());
const mockUserDelete = vi.hoisted(() => vi.fn());
const mockUserDeleteMany = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findUnique: (...args: unknown[]) => mockUserFindUnique(...args),
      update: (...args: unknown[]) => mockUserUpdate(...args),
      updateMany: (...args: unknown[]) => mockUserUpdateMany(...args),
      delete: (...args: unknown[]) => mockUserDelete(...args),
      deleteMany: (...args: unknown[]) => mockUserDeleteMany(...args),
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
    creatorTrialGrantedAt: null,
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
  // Default: a downgraded FREE user (grant candidate).
  mockUserFindUnique.mockResolvedValue(
    dbUser({ plan: "FREE", trialDecisionMade: true, trialEndsAt: new Date(Date.now() - TEN_DAYS) }),
  );
  mockUserUpdateMany.mockResolvedValue({ count: 1 });
  mockUserUpdate.mockResolvedValue({ id: USER_ID, isCreatorEnabled: true });
});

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

describe("POST — first enable GRANTS a 7-day MAX trial (below-MAX rows)", () => {
  it("FREE user: grants via a marker-guarded updateMany, writing ONLY trialEndsAt + marker", async () => {
    const before = Date.now();
    const res = await POST();
    const after = Date.now();

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.isCreatorEnabled).toBe(true);
    expect(body.trialGranted).toBe(true);
    expect(typeof body.trialEndsAt).toBe("string");

    expect(mockUserUpdateMany).toHaveBeenCalledTimes(1);
    const call = mockUserUpdateMany.mock.calls[0][0] as {
      where: Record<string, unknown>;
      data: Record<string, unknown>;
    };
    // WHERE is guarded on the session id, the one-shot marker being null, AND
    // the READ SNAPSHOT's plan + stripeSubscriptionId (optimistic lock / D5).
    // Default fixture is a downgraded FREE user with no sub.
    expect(call.where).toEqual({
      id: USER_ID,
      creatorTrialGrantedAt: null,
      plan: "FREE",
      stripeSubscriptionId: null,
    });
    // The write sets EXACTLY these three keys — never plan or trialDecisionMade.
    expect(Object.keys(call.data).sort()).toEqual(
      ["creatorTrialGrantedAt", "isCreatorEnabled", "trialEndsAt"].sort(),
    );
    expect(call.data).not.toHaveProperty("plan");
    expect(call.data).not.toHaveProperty("trialDecisionMade");
    expect(call.data.isCreatorEnabled).toBe(true);

    // trialEndsAt is now + 7 days (within the wall-clock window of the call).
    const trialEndsAt = call.data.trialEndsAt as Date;
    expect(trialEndsAt).toBeInstanceOf(Date);
    expect(trialEndsAt.getTime()).toBeGreaterThanOrEqual(before + TRIAL_DURATION_MS);
    expect(trialEndsAt.getTime()).toBeLessThanOrEqual(after + TRIAL_DURATION_MS);
    // marker stamped to "now", NOT to the trial end.
    const marker = call.data.creatorTrialGrantedAt as Date;
    expect(marker).toBeInstanceOf(Date);
    expect(marker.getTime()).toBeLessThan(trialEndsAt.getTime());
    // response trialEndsAt matches the written date.
    expect(body.trialEndsAt).toBe(trialEndsAt.toISOString());

    // Plain update() is NOT used on the winning grant path.
    expect(mockUserUpdate).not.toHaveBeenCalled();
  });

  it("THE GAP CASE — stored MAX but expired+undecided (effective FREE) → grants, guards on READ plan MAX", async () => {
    mockUserFindUnique.mockResolvedValue(
      dbUser({ plan: "MAX", trialEndsAt: new Date(Date.now() - TEN_DAYS), trialDecisionMade: false }),
    );
    const res = await POST();
    expect((await res.json()).trialGranted).toBe(true);
    expect(mockUserUpdateMany).toHaveBeenCalledTimes(1);
    // D5: the CAS guard pins the READ plan — here "MAX", NOT a hardcoded "FREE".
    const where = (mockUserUpdateMany.mock.calls[0][0] as { where: Record<string, unknown> }).where;
    expect(where.plan).toBe("MAX");
    expect(where.stripeSubscriptionId).toBe(null);
    expect(where.creatorTrialGrantedAt).toBe(null);
  });

  it("concurrency loser: updateMany matches 0 rows → plain enable, trialGranted=false", async () => {
    mockUserUpdateMany.mockResolvedValue({ count: 0 });
    const res = await POST();
    const body = await res.json();
    expect(body.trialGranted).toBe(false);
    expect(body.isCreatorEnabled).toBe(true);
    // Fell back to a plain flag flip (no re-grant).
    expect(mockUserUpdate).toHaveBeenCalledWith({
      where: { id: USER_ID },
      data: { isCreatorEnabled: true },
    });
  });

  it("D5 RMW race: a webhook upgrades the row between read and write → CAS misses (0 rows) → plain enable, NO trial written", async () => {
    // Read snapshot = FREE grant candidate; but the marker-guarded updateMany
    // matches 0 rows because the row's plan/sub moved (webhook upgrade) after the
    // read. The fallback flips only the flag — no stale trialEndsAt is written.
    mockUserFindUnique.mockResolvedValue(
      dbUser({ plan: "FREE", trialDecisionMade: true, trialEndsAt: new Date(Date.now() - TEN_DAYS) }),
    );
    mockUserUpdateMany.mockResolvedValue({ count: 0 });
    const res = await POST();
    const body = await res.json();
    expect(body).toEqual({ success: true, isCreatorEnabled: true, trialGranted: false });
    // The grant attempt DID guard on the read snapshot...
    const where = (mockUserUpdateMany.mock.calls[0][0] as { where: Record<string, unknown> }).where;
    expect(where).toEqual({
      id: USER_ID,
      creatorTrialGrantedAt: null,
      plan: "FREE",
      stripeSubscriptionId: null,
    });
    // ...and the fallback wrote ONLY the flag — no trialEndsAt / marker.
    expect(mockUserUpdate).toHaveBeenCalledWith({
      where: { id: USER_ID },
      data: { isCreatorEnabled: true },
    });
    const fallbackData = (mockUserUpdate.mock.calls[0][0] as { data: Record<string, unknown> }).data;
    expect(fallbackData).not.toHaveProperty("trialEndsAt");
    expect(fallbackData).not.toHaveProperty("creatorTrialGrantedAt");
  });

  it("M4: a recycle-dropped account (FREE + marker already burned by the revoke) gets NO grant", async () => {
    // The anti-recycle revoke leaves plan=FREE, trialEndsAt=null,
    // trialDecisionMade=true AND creatorTrialGrantedAt SET. enable-creator must
    // then NOT grant — the recycled socials can't re-obtain a trial this way.
    mockUserFindUnique.mockResolvedValue(
      dbUser({
        plan: "FREE",
        trialEndsAt: null,
        trialDecisionMade: true,
        creatorTrialGrantedAt: new Date(Date.now() - TEN_DAYS),
      }),
    );
    const res = await POST();
    const body = await res.json();
    expect(body.trialGranted).toBe(false);
    // No grant path taken at all — only a plain enable.
    expect(mockUserUpdateMany).not.toHaveBeenCalled();
    expect(mockUserUpdate).toHaveBeenCalledWith({
      where: { id: USER_ID },
      data: { isCreatorEnabled: true },
    });
  });
});

describe("POST — NO-OP (plain enable) when already MAX-or-better / paid / granted", () => {
  async function expectPlainEnableNoGrant() {
    const res = await POST();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ success: true, isCreatorEnabled: true, trialGranted: false });
    // NEVER touches the trial: no updateMany, and the update writes ONLY the flag.
    expect(mockUserUpdateMany).not.toHaveBeenCalled();
    expect(mockUserUpdate).toHaveBeenCalledTimes(1);
    const call = mockUserUpdate.mock.calls[0][0] as { where: { id: string }; data: Record<string, unknown> };
    expect(call.where).toEqual({ id: USER_ID });
    expect(Object.keys(call.data)).toEqual(["isCreatorEnabled"]);
    expect(call.data.isCreatorEnabled).toBe(true);
  }

  it("active trial (future trialEndsAt) → no grant, trialEndsAt UNCHANGED", async () => {
    mockUserFindUnique.mockResolvedValue(
      dbUser({ plan: "MAX", trialEndsAt: new Date(Date.now() + TEN_DAYS) }),
    );
    await expectPlainEnableNoGrant();
  });

  it("genuine MAX (decided, no active trial) → no grant", async () => {
    mockUserFindUnique.mockResolvedValue(
      dbUser({ plan: "MAX", trialDecisionMade: true, trialEndsAt: new Date(Date.now() - TEN_DAYS) }),
    );
    await expectPlainEnableNoGrant();
  });

  it("ULTRA → no grant", async () => {
    mockUserFindUnique.mockResolvedValue(dbUser({ plan: "ULTRA" }));
    await expectPlainEnableNoGrant();
  });

  it("ADMIN → no grant", async () => {
    mockUserFindUnique.mockResolvedValue(dbUser({ plan: "ADMIN" }));
    await expectPlainEnableNoGrant();
  });

  it("paying PRO subscriber → no grant (paid state undisturbed)", async () => {
    mockUserFindUnique.mockResolvedValue(
      dbUser({ plan: "PRO", stripeSubscriptionId: "sub_realStripe" }),
    );
    await expectPlainEnableNoGrant();
  });

  it("ONE-SHOT: marker already set (even on an effective-FREE row) → no grant", async () => {
    mockUserFindUnique.mockResolvedValue(
      dbUser({
        plan: "FREE",
        trialDecisionMade: true,
        trialEndsAt: new Date(Date.now() - TEN_DAYS),
        creatorTrialGrantedAt: new Date(Date.now() - TEN_DAYS),
      }),
    );
    await expectPlainEnableNoGrant();
  });
});

describe("POST — toggle cycle (POST → DELETE → POST) never re-grants", () => {
  it("second POST after the marker is set is a plain enable, no re-grant", async () => {
    // 1st POST: marker null, FREE → grant.
    mockUserFindUnique.mockResolvedValueOnce(
      dbUser({ plan: "FREE", trialDecisionMade: true, trialEndsAt: new Date(Date.now() - TEN_DAYS) }),
    );
    const first = await POST();
    expect((await first.json()).trialGranted).toBe(true);
    expect(mockUserUpdateMany).toHaveBeenCalledTimes(1);

    // DELETE: flips flag off; never touches the marker (asserted separately).
    mockUserUpdate.mockResolvedValue({ id: USER_ID, isCreatorEnabled: false });
    await DELETE();

    // 2nd POST: findUnique now reports the marker SET → no re-grant.
    mockUserFindUnique.mockResolvedValueOnce(
      dbUser({
        plan: "FREE",
        trialDecisionMade: true,
        trialEndsAt: new Date(Date.now() - TEN_DAYS),
        creatorTrialGrantedAt: new Date(Date.now() - TEN_DAYS),
      }),
    );
    const second = await POST();
    expect((await second.json()).trialGranted).toBe(false);
    // updateMany was called exactly once total (only the first grant).
    expect(mockUserUpdateMany).toHaveBeenCalledTimes(1);
  });
});

describe("POST — 500 on DB failure (explicit, not a throw)", () => {
  it("findUnique throws → 500", async () => {
    mockUserFindUnique.mockRejectedValueOnce(new Error("db down"));
    const res = await POST();
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Failed to update creator account status" });
  });

  it("grant updateMany throws → 500", async () => {
    mockUserUpdateMany.mockRejectedValueOnce(new Error("db down"));
    const res = await POST();
    expect(res.status).toBe(500);
  });

  it("no-op update throws → 500", async () => {
    mockUserFindUnique.mockResolvedValue(dbUser({ plan: "ULTRA" }));
    mockUserUpdate.mockRejectedValueOnce(new Error("db down"));
    const res = await POST();
    expect(res.status).toBe(500);
  });
});

describe("cross-tenant / privilege — caller can only ever touch their OWN row", () => {
  it("reads and writes are keyed to the SESSION id, never a body id", async () => {
    mockUserFindUnique.mockResolvedValue(dbUser({ plan: "ULTRA" })); // no-op path
    await POST();
    const readCall = mockUserFindUnique.mock.calls[0][0] as { where: { id: string } };
    expect(readCall.where.id).toBe(USER_ID);
    expect(readCall.where.id).not.toBe(OTHER_USER_ID);
    const writeCall = mockUserUpdate.mock.calls[0][0] as { where: { id: string } };
    expect(writeCall.where.id).toBe(USER_ID);
  });

  it("writes to whatever id requireSession resolves (admin act-as target), never a body id", async () => {
    mockRequireSession.mockResolvedValue({
      session: { user: { id: "acted-as-3" } },
      userId: "acted-as-3",
      error: null,
    });
    mockUserFindUnique.mockResolvedValue(dbUser({ plan: "ULTRA" }));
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

describe("DELETE — disable (non-destructive, never touches plan/trial)", () => {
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

  it("sets isCreatorEnabled=false on the caller's own row", async () => {
    const res = await DELETE();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true, isCreatorEnabled: false });
    expect(mockUserUpdate).toHaveBeenCalledWith({
      where: { id: USER_ID },
      data: { isCreatorEnabled: false },
    });
  });

  it("NEVER deletes any row and NEVER touches plan/trial/marker — only the boolean", async () => {
    await DELETE();
    expect(mockUserDelete).not.toHaveBeenCalled();
    expect(mockUserDeleteMany).not.toHaveBeenCalled();
    expect(mockUserUpdateMany).not.toHaveBeenCalled();
    const update = mockUserUpdate.mock.calls[0][0] as { data: Record<string, unknown> };
    expect(Object.keys(update.data)).toEqual(["isCreatorEnabled"]);
    expect(update.data.isCreatorEnabled).toBe(false);
    // Explicitly not present — the one-shot marker survives a disable.
    expect(update.data).not.toHaveProperty("creatorTrialGrantedAt");
    expect(update.data).not.toHaveProperty("trialEndsAt");
    expect(update.data).not.toHaveProperty("plan");
  });

  it("returns an explicit 500 when the DB write fails", async () => {
    mockUserUpdate.mockRejectedValueOnce(new Error("db down"));
    const res = await DELETE();
    expect(res.status).toBe(500);
  });
});
