/**
 * app/api/admin/ultra/staff/__tests__/route.test.ts
 *
 * Adversarial HTTP-handler tests for admin-provisioned in-house staff
 * (POST/GET/DELETE). The bar: every authz/validation/dup/cross-org path is a
 * NEGATIVE test that asserts the concrete side effects (no writes, exact status,
 * exact role/email, real bcrypt cost, no password leak) — not "it returned 200".
 *
 * Design choices that make these tests bite:
 *   - `bcryptjs` is REAL — the stored hash is a genuine $2b$12$ hash we assert on
 *     (cost 12) and round-trip through bcrypt.compare.
 *   - `@/lib/ultra/schedule-context` + `@/lib/ultra/va-profile-contract` are REAL,
 *     so the VA shift zod + the dispatch parser guard run for real.
 *   - `@prisma/client` is REAL so `Prisma.DbNull` (the null-hours sentinel) is
 *     genuine, not a stub.
 *   - `attachTeamMemberTx` is mocked (repo convention — see the accept-route test)
 *     so the seat write is a controllable collaborator; the route still owns the
 *     User + VaProfile writes, which we assert directly on the tx client.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import bcrypt from "bcryptjs";

// ── admin auth ───────────────────────────────────────────────────────────────
const requireAdminMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...a: unknown[]) => requireAdminMock(...a),
}));

// ── rate limit ───────────────────────────────────────────────────────────────
const checkRateLimitMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: (...a: unknown[]) => checkRateLimitMock(...a),
}));

// ── shared atomic seat writer (controllable collaborator) ────────────────────
const mockAttach = vi.hoisted(() => vi.fn());
vi.mock("@/lib/team/provision", () => ({
  attachTeamMemberTx: (...a: unknown[]) => mockAttach(...a),
}));

// ── prisma ───────────────────────────────────────────────────────────────────
const userFindUniqueMock = vi.hoisted(() => vi.fn());
// Top-level (non-tx) findFirst — the platform-org preCheck (POST) and the GET
// default-to-platform lookup both go through it.
const userFindFirstMock = vi.hoisted(() => vi.fn());
const userCreateTopLevelMock = vi.hoisted(() => vi.fn()); // must NEVER be called
const btmFindFirstMock = vi.hoisted(() => vi.fn());
const btmFindManyMock = vi.hoisted(() => vi.fn());
const vaProfileFindManyMock = vi.hoisted(() => vi.fn());
const transactionMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findUnique: (...a: unknown[]) => userFindUniqueMock(...a),
      findFirst: (...a: unknown[]) => userFindFirstMock(...a),
      create: (...a: unknown[]) => userCreateTopLevelMock(...a),
    },
    brandTeamMember: {
      findFirst: (...a: unknown[]) => btmFindFirstMock(...a),
      findMany: (...a: unknown[]) => btmFindManyMock(...a),
    },
    vaProfile: { findMany: (...a: unknown[]) => vaProfileFindManyMock(...a) },
    $transaction: (...a: unknown[]) => transactionMock(...a),
  },
}));

import { POST, GET, DELETE } from "../route";

// ── shared fixtures / state ──────────────────────────────────────────────────
const ADMIN_OK = { userId: "admin-1", error: null };
function forbidden(): { userId: null; error: NextResponse } {
  return { userId: null, error: NextResponse.json({ error: "Forbidden" }, { status: 403 }) };
}
function unauthorized(): { userId: null; error: NextResponse } {
  return { userId: null, error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
}

let orgRow: { id: string; role: string; orgType?: string } | null;
let existingUserRow: { id: string } | null;

/** A fake tx client for the POST path (User + VaProfile writes). */
function makePostTx(over: {
  userCreate?: ReturnType<typeof vi.fn>;
  vaProfileCreate?: ReturnType<typeof vi.fn>;
} = {}) {
  const userCreate =
    over.userCreate ?? vi.fn().mockResolvedValue({ id: "new-user-1" });
  const vaProfileCreate =
    over.vaProfileCreate ?? vi.fn().mockResolvedValue({ id: "prof-1", maxCreators: 3 });
  return { user: { create: userCreate }, vaProfile: { create: vaProfileCreate } };
}

function wireTx(tx: unknown) {
  transactionMock.mockImplementation(async (fn: (t: unknown) => Promise<unknown>) =>
    fn(tx),
  );
}

function postReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/admin/ultra/staff", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}
function getReq(brandId?: string): NextRequest {
  const url = brandId
    ? `http://localhost/api/admin/ultra/staff?brandId=${encodeURIComponent(brandId)}`
    : "http://localhost/api/admin/ultra/staff";
  return new NextRequest(url, { method: "GET" });
}
function delReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/admin/ultra/staff", {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

/** A 12+ char password used across create tests. */
const GOOD_PW = "SuperSecret123!";

function editorBody(over: Record<string, unknown> = {}) {
  return { email: "editor@x.com", password: GOOD_PW, brandId: "brand-1", role: "EDITOR", ...over };
}
function vaBody(over: Record<string, unknown> = {}) {
  return {
    email: "va@x.com",
    password: GOOD_PW,
    brandId: "brand-1",
    role: "VA",
    timezone: "America/Los_Angeles",
    workingHours: { start: "09:00", end: "17:00" },
    ...over,
  };
}

let consoleSpies: ReturnType<typeof vi.spyOn>[] = [];

beforeEach(() => {
  vi.clearAllMocks();
  requireAdminMock.mockResolvedValue(ADMIN_OK);
  checkRateLimitMock.mockResolvedValue({ allowed: true, remaining: 19, retryAfterSec: 0 });
  // Explicit-brandId org lookups now require orgType BRAND too (the tightening).
  orgRow = { id: "brand-1", role: "BRAND", orgType: "BRAND" };
  existingUserRow = null;
  userFindUniqueMock.mockImplementation((args: { where?: { id?: string; email?: string } }) => {
    if (args.where?.id !== undefined) return Promise.resolve(orgRow);
    if (args.where?.email !== undefined) return Promise.resolve(existingUserRow);
    return Promise.resolve(null);
  });
  userFindFirstMock.mockResolvedValue(null); // no platform org by default
  btmFindFirstMock.mockResolvedValue(null); // no cross-org seat by default
  mockAttach.mockResolvedValue({ status: "added", memberId: "seat-1" });
  consoleSpies = [
    vi.spyOn(console, "error").mockImplementation(() => {}),
    vi.spyOn(console, "log").mockImplementation(() => {}),
    vi.spyOn(console, "warn").mockImplementation(() => {}),
    vi.spyOn(console, "info").mockImplementation(() => {}),
  ];
});
afterEach(() => {
  consoleSpies.forEach((s) => s.mockRestore());
});

/** Assert NOTHING was written (no tx, no seat, no top-level user create). */
function expectNoWrite() {
  expect(transactionMock).not.toHaveBeenCalled();
  expect(mockAttach).not.toHaveBeenCalled();
  expect(userCreateTopLevelMock).not.toHaveBeenCalled();
}

// ─────────────────────────────────────────────────────────────────────────────
// POST — authorization
// ─────────────────────────────────────────────────────────────────────────────
describe("POST authz", () => {
  it("401s with no session and writes NOTHING (gate is before body/DB)", async () => {
    requireAdminMock.mockResolvedValue(unauthorized());
    const res = await POST(postReq(editorBody()));
    expect(res.status).toBe(401);
    expect(checkRateLimitMock).not.toHaveBeenCalled();
    expect(userFindUniqueMock).not.toHaveBeenCalled();
    expectNoWrite();
  });

  it("403s a logged-in NON-admin and writes NOTHING", async () => {
    requireAdminMock.mockResolvedValue(forbidden());
    const res = await POST(postReq(editorBody()));
    expect(res.status).toBe(403);
    expect(userFindUniqueMock).not.toHaveBeenCalled();
    expectNoWrite();
  });

  it("403s a VA/editor session (requireAdmin rejects non-ADMIN) and writes NOTHING", async () => {
    // A VA/editor's session has adminRole !== "ADMIN" → requireAdmin returns 403.
    requireAdminMock.mockResolvedValue(forbidden());
    const res = await POST(postReq(vaBody()));
    expect(res.status).toBe(403);
    expectNoWrite();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// POST — rate limit
// ─────────────────────────────────────────────────────────────────────────────
describe("POST rate limit", () => {
  it("429s once the per-admin cap is hit and writes NOTHING", async () => {
    checkRateLimitMock.mockResolvedValue({ allowed: false, remaining: 0, retryAfterSec: 60 });
    const res = await POST(postReq(editorBody()));
    expect(res.status).toBe(429);
    expect(userFindUniqueMock).not.toHaveBeenCalled();
    expectNoWrite();
  });

  it("requests a FAIL-CLOSED limiter keyed per admin (20/hour)", async () => {
    wireTx(makePostTx()); // the first (allowed) POST runs to a real 200
    await POST(postReq(editorBody()));
    expect(checkRateLimitMock).toHaveBeenCalledWith("admin-staff-create:admin-1", {
      maxRequests: 20,
      windowSec: 3600,
      failClosed: true,
    });
    // fail-closed semantics themselves live in lib/rate-limit (Redis-down →
    // allowed:false) and are covered by that module's own suite; here we prove
    // the route OPTS INTO fail-closed and 429s when the limiter denies.
    checkRateLimitMock.mockResolvedValue({ allowed: false, remaining: 0, retryAfterSec: 60 });
    const res = await POST(postReq(editorBody()));
    expect(res.status).toBe(429);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// POST — payload validation
// ─────────────────────────────────────────────────────────────────────────────
describe("POST validation", () => {
  it("rejects a non-JSON body 400 (no write)", async () => {
    const res = await POST(postReq("not json{{{"));
    expect(res.status).toBe(400);
    expectNoWrite();
  });

  it("password 11 chars → 400 (no write); 12 chars → created", async () => {
    const res11 = await POST(postReq(editorBody({ password: "a".repeat(11) })));
    expect(res11.status).toBe(400);
    const body11 = await res11.json();
    expect(body11.error).toMatch(/12 characters/i);
    expectNoWrite();

    vi.clearAllMocks();
    requireAdminMock.mockResolvedValue(ADMIN_OK);
    checkRateLimitMock.mockResolvedValue({ allowed: true });
    userFindUniqueMock.mockImplementation((args: { where?: { id?: string; email?: string } }) => {
      if (args.where?.id !== undefined)
        return Promise.resolve({ id: "brand-1", role: "BRAND", orgType: "BRAND" });
      return Promise.resolve(null);
    });
    mockAttach.mockResolvedValue({ status: "added", memberId: "seat-1" });
    const tx = makePostTx();
    wireTx(tx);
    const res12 = await POST(postReq(editorBody({ password: "a".repeat(12) })));
    expect(res12.status).toBe(200);
    expect(tx.user.create).toHaveBeenCalledTimes(1);
  });

  it("a 400 short-password validation error NEVER echoes the submitted plaintext", async () => {
    // The zod min(12) failure is the exact "does a validation issue echo the
    // received value?" vector. The route serialises only i.message, so the
    // distinctive plaintext must appear NOWHERE in the 400 body. Safe today —
    // this locks it so a future switch to echoing i.received/i.input goes red.
    const SHORT_SECRET = "leak-me-42"; // 10 chars → trips min(12); distinctive
    const res = await POST(postReq(editorBody({ password: SHORT_SECRET })));
    expect(res.status).toBe(400);
    const raw = JSON.stringify(await res.json());
    expect(raw).not.toContain(SHORT_SECRET);
    // And it still returns the safe, value-free message.
    expect(raw).toMatch(/12 characters/i);
    expectNoWrite();
  });

  it("role OWNER → 400 and role MANAGER → 400 (allowlist is EDITOR/HEAD_EDITOR/VA only)", async () => {
    for (const role of ["OWNER", "MANAGER"]) {
      vi.clearAllMocks();
      requireAdminMock.mockResolvedValue(ADMIN_OK);
      checkRateLimitMock.mockResolvedValue({ allowed: true });
      const res = await POST(postReq(editorBody({ role })));
      expect(res.status).toBe(400);
      expect(transactionMock).not.toHaveBeenCalled();
    }
  });

  it("404s when brandId is not a live BRAND org (no write)", async () => {
    orgRow = null; // brandId resolves to nothing
    const res = await POST(postReq(editorBody()));
    expect(res.status).toBe(404);
    expectNoWrite();
  });

  it("404s when brandId resolves to a non-BRAND user (a creator) — no write", async () => {
    orgRow = { id: "brand-1", role: "CREATOR" };
    const res = await POST(postReq(editorBody()));
    expect(res.status).toBe(404);
    expectNoWrite();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// POST — email normalisation
// ─────────────────────────────────────────────────────────────────────────────
describe("POST email normalisation", () => {
  it('" Foo@Bar.COM " creates exactly ONE user with the canonical foo@bar.com', async () => {
    const tx = makePostTx();
    wireTx(tx);
    const res = await POST(postReq(editorBody({ email: " Foo@Bar.COM " })));
    expect(res.status).toBe(200);
    expect(tx.user.create).toHaveBeenCalledTimes(1);
    const createArg = (tx.user.create as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(createArg.data.email).toBe("foo@bar.com");
    // The duplicate lookup used the SAME canonical form.
    expect(userFindUniqueMock).toHaveBeenCalledWith({
      where: { email: "foo@bar.com" },
      select: { id: true },
    });
    const body = await res.json();
    expect(body.email).toBe("foo@bar.com");
  });

  it("a case/space variant of an existing email → 409 (no write)", async () => {
    existingUserRow = { id: "existing-1" }; // foo@bar.com already taken
    const res = await POST(postReq(editorBody({ email: "FOO@bar.com " })));
    expect(res.status).toBe(409);
    expectNoWrite();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// POST — account shape (role, emailVerified, bcrypt cost, no password leak)
// ─────────────────────────────────────────────────────────────────────────────
describe("POST account shape", () => {
  it("creates User with default role (CREATOR, NOT VA) + a VA BrandTeamMember seat", async () => {
    const tx = makePostTx();
    wireTx(tx);
    const res = await POST(postReq(vaBody()));
    expect(res.status).toBe(200);
    const createArg = (tx.user.create as ReturnType<typeof vi.fn>).mock.calls[0][0];
    // Never set User.role — the schema default CREATOR must apply; role:"VA"
    // would trip sessionIsVa() middleware confinement (lib/va/auth.ts).
    expect("role" in createArg.data).toBe(false);
    // VA-ness lives on the seat.
    expect(mockAttach).toHaveBeenCalledTimes(1);
    expect(mockAttach.mock.calls[0][1]).toEqual({
      orgId: "brand-1",
      userId: "new-user-1",
      role: "VA",
    });
  });

  it("creates the account emailVerified:true (else credentials.ts:90 blocks login)", async () => {
    const tx = makePostTx();
    wireTx(tx);
    await POST(postReq(editorBody()));
    const createArg = (tx.user.create as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(createArg.data.emailVerified).toBe(true);
    expect(createArg.data.onboardingCompleted).toBe(true);
    expect(createArg.data.isCoachingAccount).toBe(true);
  });

  it("stores a REAL bcrypt cost-12 hash and never the plaintext (compare round-trips)", async () => {
    const tx = makePostTx();
    wireTx(tx);
    await POST(postReq(editorBody({ password: GOOD_PW })));
    const createArg = (tx.user.create as ReturnType<typeof vi.fn>).mock.calls[0][0];
    const hash: string = createArg.data.passwordHash;
    // Cost field parses to 12.
    expect(hash).toMatch(/^\$2[aby]\$12\$/);
    // The stored value is a hash, not the plaintext.
    expect(hash).not.toContain(GOOD_PW);
    // And it is genuinely the hash of the submitted password.
    expect(await bcrypt.compare(GOOD_PW, hash)).toBe(true);
  });

  it("the plaintext password appears in NO response body and in NO console.* call", async () => {
    const tx = makePostTx();
    wireTx(tx);
    const res = await POST(postReq(editorBody({ password: GOOD_PW })));
    expect(res.status).toBe(200);
    const raw = JSON.stringify(await res.json());
    expect(raw).not.toContain(GOOD_PW);
    expect(raw).not.toContain("passwordHash");
    for (const spy of consoleSpies) {
      for (const call of spy.mock.calls) {
        for (const arg of call) {
          expect(String(arg)).not.toContain(GOOD_PW);
        }
      }
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// POST — duplicate email (no clobber) + cross-org VA guard
// ─────────────────────────────────────────────────────────────────────────────
describe("POST duplicate + cross-org", () => {
  it("duplicate email → 409 and NEVER touches the existing account (no tx, no update)", async () => {
    existingUserRow = { id: "existing-1" };
    const res = await POST(postReq(editorBody()));
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toMatch(/already exists/i);
    // Byte-identical passwordHash is guaranteed STRUCTURALLY: the route issues
    // no write on the duplicate path (only tx.user.create ever writes a user,
    // and there is no user.update path at all).
    expectNoWrite();
  });

  it("cross-org VA (already staff on another team) → 409 with the SPECIFIC message, no write", async () => {
    existingUserRow = { id: "existing-1" };
    btmFindFirstMock.mockResolvedValue({ id: "seat-elsewhere" });
    const res = await POST(postReq(vaBody()));
    expect(res.status).toBe(409);
    const body = await res.json();
    // Distinct from the generic "already exists" — dropping the guard falls
    // through to that generic 409 and fails this assertion.
    expect(body.error).toMatch(/only one team|another team/i);
    expect(btmFindFirstMock).toHaveBeenCalledWith({
      where: {
        userId: "existing-1",
        role: { in: ["VA", "EDITOR", "HEAD_EDITOR"] },
        brandId: { not: "brand-1" },
      },
      select: { id: true },
    });
    expectNoWrite();
  });

  it("does NOT run the cross-org VA probe for an EDITOR create (VA-only guard)", async () => {
    existingUserRow = { id: "existing-1" };
    const res = await POST(postReq(editorBody()));
    expect(res.status).toBe(409);
    expect(btmFindFirstMock).not.toHaveBeenCalled();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// POST — VA VaProfile + atomicity
// ─────────────────────────────────────────────────────────────────────────────
describe("POST VA profile + atomicity", () => {
  it("VA WITHOUT shift fields → 400 (no write)", async () => {
    const res = await POST(
      postReq({ email: "va@x.com", password: GOOD_PW, brandId: "brand-1", role: "VA" }),
    );
    expect(res.status).toBe(400);
    expectNoWrite();
  });

  it("VA WITH shift fields → creates a VaProfile row (maxCreators OMITTED → default 3)", async () => {
    const tx = makePostTx();
    wireTx(tx);
    const res = await POST(postReq(vaBody()));
    expect(res.status).toBe(200);
    expect(tx.vaProfile.create).toHaveBeenCalledTimes(1);
    const arg = (tx.vaProfile.create as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(arg.data.vaUserId).toBe("new-user-1");
    expect(arg.data.timezone).toBe("America/Los_Angeles");
    // toWorkingHoursJson normalises to { start, end, breaks: [] }.
    expect(arg.data.workingHours).toEqual({ start: "09:00", end: "17:00", breaks: [] });
    // maxCreators intentionally omitted → prisma @default(3) applies.
    expect("maxCreators" in arg.data).toBe(false);
  });

  it("VA with workingHours:null persists Prisma.DbNull (default shift)", async () => {
    const tx = makePostTx();
    wireTx(tx);
    const res = await POST(postReq(vaBody({ workingHours: null })));
    expect(res.status).toBe(200);
    const arg = (tx.vaProfile.create as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(arg.data.workingHours).toBe(Prisma.DbNull);
  });

  it("VA with an inverted shift (start >= end) → 400 (no write)", async () => {
    const res = await POST(postReq(vaBody({ workingHours: { start: "18:00", end: "09:00" } })));
    expect(res.status).toBe(400);
    expectNoWrite();
  });

  it("an EDITOR create never writes a VaProfile", async () => {
    const tx = makePostTx();
    wireTx(tx);
    await POST(postReq(editorBody()));
    expect(tx.vaProfile.create).not.toHaveBeenCalled();
  });

  it("ATOMICITY: seat write throws → 500, user create ran INSIDE the one tx, no top-level user create, password not logged", async () => {
    const tx = makePostTx();
    wireTx(tx);
    mockAttach.mockRejectedValue(new Error("seat insert failed"));
    const res = await POST(postReq(vaBody({ password: GOOD_PW })));
    expect(res.status).toBe(500);
    // The user create was issued on the TX client (same $transaction as the
    // seat) — Postgres rolls the whole tx back on the throw, so no orphan User
    // can persist. (A mocked tx does not itself roll back; the structural
    // guarantee — both writes in ONE $transaction — is what we assert here.)
    expect(tx.user.create).toHaveBeenCalledTimes(1);
    expect(userCreateTopLevelMock).not.toHaveBeenCalled();
    expect(transactionMock).toHaveBeenCalledTimes(1);
    expect(transactionMock.mock.calls[0][1]).toEqual({
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
    });
    // The 500 logs the error but never the request body / password.
    for (const spy of consoleSpies) {
      for (const call of spy.mock.calls) {
        for (const arg of call) expect(String(arg)).not.toContain(GOOD_PW);
      }
    }
  });

  it("a P2002 race on the seat → 409 (not 500)", async () => {
    const tx = makePostTx();
    wireTx(tx);
    mockAttach.mockRejectedValue(Object.assign(new Error("dup"), { code: "P2002" }));
    const res = await POST(postReq(editorBody()));
    expect(res.status).toBe(409);
  });

  it("a P2002 race on the user insert → 409 (not 500)", async () => {
    const userCreate = vi
      .fn()
      .mockRejectedValue(Object.assign(new Error("dup email"), { code: "P2002" }));
    const tx = makePostTx({ userCreate });
    wireTx(tx);
    const res = await POST(postReq(editorBody()));
    expect(res.status).toBe(409);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// POST — platform org (NO brandId) + the orgType tightening on explicit brandId.
// getOrCreatePlatformOrg is REAL here (only @/lib/prisma is mocked), so the fake
// tx must expose user.findFirst/update/create for its (a) reuse / (b) stamp /
// (c) create branches. The seat writer stays mocked (mockAttach).
// ─────────────────────────────────────────────────────────────────────────────
describe("POST platform org", () => {
  /** Body with NO brandId → server resolves the Ripple platform org. */
  function platformEditorBody(over: Record<string, unknown> = {}) {
    return { email: "editor@x.com", password: GOOD_PW, role: "EDITOR", ...over };
  }

  /**
   * A fake Serializable-tx client for the platform path. `user.create` is shared
   * by BOTH the platform-org insert (data.isPlatformOrg === true) and the staff
   * account insert, so it routes by that flag; `_orgCreate`/`_staffCreate` spy on
   * each half. `user.findFirst` answers the flagged probe (and its post-race
   * refetch) and the "Ripple"-name probe.
   */
  function makePlatformTx(opts: {
    flagged?: { id: string } | null;
    ripple?: { id: string } | null;
    orgCreateThrows?: unknown;
    refetchWinner?: { id: string } | null;
  } = {}) {
    const orgCreate = vi.fn();
    const staffCreate = vi.fn().mockResolvedValue({ id: "new-user-1" });
    const vaProfileCreate = vi.fn().mockResolvedValue({ id: "prof-1" });
    const userUpdate = vi.fn(async (args: { where: { id: string } }) => ({
      id: args.where.id,
      isPlatformOrg: true,
    }));
    let flaggedProbes = 0;
    const userFindFirst = vi.fn(
      async (args: { where?: { isPlatformOrg?: boolean } }) => {
        if (args.where?.isPlatformOrg === true) {
          flaggedProbes += 1;
          // First probe = path (a); a second = the post-race refetch.
          return flaggedProbes === 1
            ? opts.flagged ?? null
            : opts.refetchWinner ?? null;
        }
        return opts.ripple ?? null; // the "Ripple"-name probe (path b)
      },
    );
    const userCreate = vi.fn(
      async (args: { data?: { isPlatformOrg?: boolean } }) => {
        if (args?.data?.isPlatformOrg === true) {
          orgCreate(args);
          if (opts.orgCreateThrows) throw opts.orgCreateThrows;
          return { id: "platform-created", isPlatformOrg: true };
        }
        return staffCreate(args);
      },
    );
    return {
      user: { findFirst: userFindFirst, update: userUpdate, create: userCreate },
      vaProfile: { create: vaProfileCreate },
      _orgCreate: orgCreate,
      _staffCreate: staffCreate,
      _userUpdate: userUpdate,
      _vaProfileCreate: vaProfileCreate,
    };
  }

  it("(1a) no brandId + NO platform org → CREATES the platform org (flagged, non-loginable) + seat", async () => {
    userFindFirstMock.mockResolvedValue(null); // preCheck: none flagged
    const tx = makePlatformTx({ flagged: null, ripple: null });
    wireTx(tx);
    const res = await POST(postReq(platformEditorBody()));
    expect(res.status).toBe(200);
    // Exactly one org row, with the non-loginable BRAND/BRAND shape.
    expect(tx._orgCreate).toHaveBeenCalledTimes(1);
    const orgArg = tx._orgCreate.mock.calls[0][0] as {
      data: Record<string, unknown>;
    };
    expect(orgArg.data.role).toBe("BRAND");
    expect(orgArg.data.orgType).toBe("BRAND");
    expect(orgArg.data.isPlatformOrg).toBe(true);
    expect(orgArg.data.brandName).toBe("Ripple");
    expect(orgArg.data.email).toBe("platform-org@ripple.internal");
    // Non-loginable: a REAL random bcrypt cost-12 hash — never a constant/plaintext.
    expect(orgArg.data.passwordHash).toMatch(/^\$2[aby]\$12\$/);
    // The seat attaches to the CREATED platform org id.
    expect(mockAttach).toHaveBeenCalledTimes(1);
    expect(mockAttach.mock.calls[0][1]).toEqual({
      orgId: "platform-created",
      userId: "new-user-1",
      role: "EDITOR",
    });
    const body = await res.json();
    expect(body.brandId).toBe("platform-created");
  });

  it("(1b) a second staff create REUSES the platform org — NO second org row is created", async () => {
    userFindFirstMock.mockResolvedValue({ id: "platform-1" });
    const tx = makePlatformTx({ flagged: { id: "platform-1" } });
    wireTx(tx);
    const res = await POST(postReq(platformEditorBody({ email: "e2@x.com" })));
    expect(res.status).toBe(200);
    expect(tx._orgCreate).not.toHaveBeenCalled(); // reused, not re-created
    expect(tx._userUpdate).not.toHaveBeenCalled(); // nothing to stamp
    expect(mockAttach.mock.calls[0][1].orgId).toBe("platform-1");
    expect((await res.json()).brandId).toBe("platform-1");
  });

  it('(2) no brandId + an UNFLAGGED "Ripple" org exists → STAMPS it, creates NO new org', async () => {
    userFindFirstMock.mockResolvedValue(null);
    const tx = makePlatformTx({ flagged: null, ripple: { id: "ripple-legacy" } });
    wireTx(tx);
    const res = await POST(postReq(platformEditorBody()));
    expect(res.status).toBe(200);
    expect(tx._userUpdate).toHaveBeenCalledWith({
      where: { id: "ripple-legacy" },
      data: { isPlatformOrg: true },
      select: { id: true, isPlatformOrg: true },
    });
    expect(tx._orgCreate).not.toHaveBeenCalled();
    expect(mockAttach.mock.calls[0][1].orgId).toBe("ripple-legacy");
  });

  it("(3) no brandId + a FLAGGED platform org exists → uses it (no org create, no stamp)", async () => {
    userFindFirstMock.mockResolvedValue({ id: "platform-1" });
    const tx = makePlatformTx({ flagged: { id: "platform-1" } });
    wireTx(tx);
    const res = await POST(postReq(platformEditorBody()));
    expect(res.status).toBe(200);
    expect(tx._orgCreate).not.toHaveBeenCalled();
    expect(tx._userUpdate).not.toHaveBeenCalled();
    expect(mockAttach.mock.calls[0][1].orgId).toBe("platform-1");
  });

  it("(5) explicit brandId of a COMMUNITY org → 404 (orgType tightening), NO write", async () => {
    orgRow = { id: "brand-1", role: "BRAND", orgType: "COMMUNITY" };
    const res = await POST(postReq(editorBody())); // editorBody carries brandId brand-1
    expect(res.status).toBe(404);
    expect((await res.json()).error).toMatch(/not found/i);
    expectNoWrite();
  });

  it("(7) create RACE: the org insert throws a unique violation → refetch the winner, ONE org, seat still created", async () => {
    userFindFirstMock.mockResolvedValue(null);
    const tx = makePlatformTx({
      flagged: null,
      ripple: null,
      orgCreateThrows: Object.assign(new Error("dup"), { code: "P2002" }),
      refetchWinner: { id: "platform-winner" },
    });
    wireTx(tx);
    const res = await POST(postReq(platformEditorBody()));
    expect(res.status).toBe(200);
    // Attempted the create once, raced, then adopted the concurrent winner.
    expect(tx._orgCreate).toHaveBeenCalledTimes(1);
    expect(mockAttach.mock.calls[0][1].orgId).toBe("platform-winner");
    expect((await res.json()).brandId).toBe("platform-winner");
  });

  it("(VA, no brandId) → creates the platform org, the seat, AND the VaProfile", async () => {
    userFindFirstMock.mockResolvedValue(null);
    const tx = makePlatformTx({ flagged: null, ripple: null });
    wireTx(tx);
    const res = await POST(
      postReq({
        email: "va@x.com",
        password: GOOD_PW,
        role: "VA",
        timezone: "America/Los_Angeles",
        workingHours: { start: "09:00", end: "17:00" },
      }),
    );
    expect(res.status).toBe(200);
    expect(tx._orgCreate).toHaveBeenCalledTimes(1);
    expect(mockAttach.mock.calls[0][1]).toEqual({
      orgId: "platform-created",
      userId: "new-user-1",
      role: "VA",
    });
    expect(tx._vaProfileCreate).toHaveBeenCalledTimes(1);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// GET — list seats, never passwordHash
// ─────────────────────────────────────────────────────────────────────────────
describe("GET list", () => {
  it("403s a non-admin", async () => {
    requireAdminMock.mockResolvedValue(forbidden());
    const res = await GET(getReq("brand-1"));
    expect(res.status).toBe(403);
  });

  it("defaults to the platform org when brandId is absent — empty (200) when none exists yet, NOT 400", async () => {
    userFindFirstMock.mockResolvedValue(null); // no platform org yet
    const res = await GET(getReq());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ staff: [], brandId: null });
    // With no org resolved, the seat list query never runs.
    expect(btmFindManyMock).not.toHaveBeenCalled();
  });

  it("lists the PLATFORM org's seats when brandId is absent and a platform org exists (returns its id for revoke)", async () => {
    userFindFirstMock.mockResolvedValue({ id: "platform-1" });
    btmFindManyMock.mockResolvedValue([
      {
        userId: "ed-1",
        role: "EDITOR",
        invitedAt: new Date("2026-01-03T00:00:00Z"),
        user: { email: "ed@x.com", name: "Ed" },
      },
    ]);
    vaProfileFindManyMock.mockResolvedValue([]);
    const res = await GET(getReq());
    expect(res.status).toBe(200);
    const body = await res.json();
    // The seat query is scoped to the RESOLVED platform org.
    expect(userFindFirstMock).toHaveBeenCalledWith({
      where: { isPlatformOrg: true },
      select: { id: true },
    });
    expect(btmFindManyMock.mock.calls[0][0].where).toEqual({
      brandId: "platform-1",
      role: { in: ["EDITOR", "HEAD_EDITOR", "VA"] },
    });
    // The resolved org id is returned so the card can revoke against it.
    expect(body.brandId).toBe("platform-1");
    expect(body.staff).toHaveLength(1);
  });

  it("returns EDITOR/HEAD_EDITOR/VA seats with hasVaProfile, and NEVER selects passwordHash", async () => {
    btmFindManyMock.mockResolvedValue([
      { userId: "va-1", role: "VA", invitedAt: new Date("2026-01-01T00:00:00Z"), user: { email: "va@x.com", name: "Vee" } },
      { userId: "va-2", role: "VA", invitedAt: new Date("2026-01-02T00:00:00Z"), user: { email: "va2@x.com", name: null } },
      { userId: "ed-1", role: "EDITOR", invitedAt: new Date("2026-01-03T00:00:00Z"), user: { email: "ed@x.com", name: "Ed" } },
    ]);
    vaProfileFindManyMock.mockResolvedValue([{ vaUserId: "va-1" }]); // only va-1 has a shift
    const res = await GET(getReq("brand-1"));
    expect(res.status).toBe(200);
    const body = await res.json();
    const byId = Object.fromEntries(body.staff.map((s: { userId: string }) => [s.userId, s]));
    expect(byId["va-1"].hasVaProfile).toBe(true);
    expect(byId["va-2"].hasVaProfile).toBe(false);
    expect(byId["ed-1"].hasVaProfile).toBe(false);
    expect(byId["va-1"].role).toBe("VA");
    expect(byId["va-1"].email).toBe("va@x.com");
    // The seat query is scoped to the three staff roles and selects no secrets.
    const findManyArgs = btmFindManyMock.mock.calls[0][0];
    expect(findManyArgs.where).toEqual({
      brandId: "brand-1",
      role: { in: ["EDITOR", "HEAD_EDITOR", "VA"] },
    });
    expect(JSON.stringify(findManyArgs.select)).not.toContain("passwordHash");
    // Serialized payload leaks no secret column.
    expect(JSON.stringify(body)).not.toContain("passwordHash");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// DELETE — revoke a seat (never the User); VA with live assignments is blocked
// ─────────────────────────────────────────────────────────────────────────────
describe("DELETE revoke", () => {
  function makeDelTx(over: {
    seat?: { id: string; role: string } | null;
    assignCount?: number;
    del?: ReturnType<typeof vi.fn>;
    count?: ReturnType<typeof vi.fn>;
    userDelete?: ReturnType<typeof vi.fn>;
  }) {
    const del = over.del ?? vi.fn().mockResolvedValue({ id: "seat-1" });
    const count = over.count ?? vi.fn().mockResolvedValue(over.assignCount ?? 0);
    // The tx client exposes a `user.delete` delegate so a test can PROVE the
    // route never deletes the User row on a seat revoke. (The old assertion
    // watched user *create*, which a rogue user.delete would sail right past.)
    const userDelete = over.userDelete ?? vi.fn().mockResolvedValue({ id: "u-gone" });
    return {
      brandTeamMember: {
        findUnique: vi.fn().mockResolvedValue(over.seat === undefined ? { id: "seat-1", role: "EDITOR" } : over.seat),
        delete: del,
      },
      vaAssignment: { count },
      user: { delete: userDelete },
      _del: del,
      _count: count,
      _userDel: userDelete,
    };
  }

  it("403s a non-admin (no tx)", async () => {
    requireAdminMock.mockResolvedValue(forbidden());
    const res = await DELETE(delReq({ userId: "u1", brandId: "brand-1" }));
    expect(res.status).toBe(403);
    expect(transactionMock).not.toHaveBeenCalled();
  });

  it("400s when userId/brandId are missing", async () => {
    const res = await DELETE(delReq({ userId: "u1" }));
    expect(res.status).toBe(400);
  });

  it("404s when the seat does not exist", async () => {
    const tx = makeDelTx({ seat: null });
    wireTx(tx);
    const res = await DELETE(delReq({ userId: "u1", brandId: "brand-1" }));
    expect(res.status).toBe(404);
    expect(tx._del).not.toHaveBeenCalled();
  });

  it("revoking a VA with LIVE assignments → 409 (naming the count); seat NOT deleted", async () => {
    const tx = makeDelTx({ seat: { id: "seat-1", role: "VA" }, assignCount: 2 });
    wireTx(tx);
    const res = await DELETE(delReq({ userId: "va-1", brandId: "brand-1" }));
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toMatch(/2 creators/i);
    expect(tx._del).not.toHaveBeenCalled();
  });

  it("revoking a CLEAN editor seat → 200, deletes ONLY the seat (User row NEVER deleted)", async () => {
    const tx = makeDelTx({ seat: { id: "seat-9", role: "EDITOR" }, del: vi.fn().mockResolvedValue({ id: "seat-9" }) });
    wireTx(tx);
    const res = await DELETE(delReq({ userId: "ed-1", brandId: "brand-1" }));
    expect(res.status).toBe(200);
    expect(tx._del).toHaveBeenCalledWith({ where: { id: "seat-9" } });
    // The credential-bearing User row must survive a seat revoke. Assert the tx
    // user.delete delegate was NEVER invoked — if production ever added a
    // tx.user.delete(...), THIS assertion (unlike the old user-*create* one)
    // goes red.
    expect(tx._userDel).not.toHaveBeenCalled();
    // Belt-and-suspenders: no top-level user create on this path either.
    expect(userCreateTopLevelMock).not.toHaveBeenCalled();
  });

  it("revoking a VA with ZERO assignments → 200 (count checked, then deleted)", async () => {
    const tx = makeDelTx({ seat: { id: "seat-1", role: "VA" }, assignCount: 0 });
    wireTx(tx);
    const res = await DELETE(delReq({ userId: "va-1", brandId: "brand-1" }));
    expect(res.status).toBe(200);
    expect(tx._count).toHaveBeenCalledWith({ where: { vaUserId: "va-1" } });
    expect(tx._del).toHaveBeenCalledWith({ where: { id: "seat-1" } });
  });

  // ── F2: this surface must NOT revoke governance seats (MANAGER / OWNER). ────
  it("revoking a MANAGER seat is REFUSED → 404, seat NOT deleted (governance role protected)", async () => {
    const tx = makeDelTx({ seat: { id: "seat-mgr", role: "MANAGER" } });
    wireTx(tx);
    const res = await DELETE(delReq({ userId: "mgr-1", brandId: "brand-1" }));
    expect(res.status).toBe(404);
    // The seat must survive — deleting a delegated manager here bypasses the
    // owner-only removal route and its self-removal guard.
    expect(tx._del).not.toHaveBeenCalled();
    // The VA-assignment guard must not even run for a non-staff seat.
    expect(tx._count).not.toHaveBeenCalled();
    // The 404 body is identical to a genuinely-absent seat → no role leak.
    const body = await res.json();
    expect(body.error).toBe("Staff seat not found.");
  });

  it("revoking a delegated OWNER seat is REFUSED → 404, seat NOT deleted", async () => {
    const tx = makeDelTx({ seat: { id: "seat-own", role: "OWNER" } });
    wireTx(tx);
    const res = await DELETE(delReq({ userId: "own-1", brandId: "brand-1" }));
    expect(res.status).toBe(404);
    expect(tx._del).not.toHaveBeenCalled();
    expect(tx._count).not.toHaveBeenCalled();
  });

  // ── F5: a Serializable/unique write conflict on the delete → 409, not 500. ──
  it("a P2034 serialization conflict on the seat delete → 409 (not an unhandled 500)", async () => {
    const del = vi
      .fn()
      .mockRejectedValue(Object.assign(new Error("write conflict"), { code: "P2034" }));
    const tx = makeDelTx({ seat: { id: "seat-1", role: "EDITOR" }, del });
    wireTx(tx);
    const res = await DELETE(delReq({ userId: "ed-1", brandId: "brand-1" }));
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toMatch(/concurrent|retry/i);
  });

  it("a P2002 unique race on the seat delete → 409 (not an unhandled 500)", async () => {
    const del = vi
      .fn()
      .mockRejectedValue(Object.assign(new Error("dup"), { code: "P2002" }));
    const tx = makeDelTx({ seat: { id: "seat-1", role: "EDITOR" }, del });
    wireTx(tx);
    const res = await DELETE(delReq({ userId: "ed-1", brandId: "brand-1" }));
    expect(res.status).toBe(409);
  });
});
