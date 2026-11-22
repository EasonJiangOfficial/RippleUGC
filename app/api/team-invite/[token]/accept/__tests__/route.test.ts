/**
 * Tests — POST /api/team-invite/[token]/accept (consume a shareable staff link).
 *
 * This is the security-critical join path. It was HARDENED per Codex findings,
 * so the two paths behave very differently and the tests assert the NEW posture:
 *
 * LOGGED-OUT → provision-only, NON-ENUMERATING. It NEVER joins, NEVER consumes a
 *   use. Whether the email is brand-new or already registered, the response is
 *   byte-identical `{pendingVerification:true, email, message}`:
 *     - new email  → creates an UNVERIFIED account (emailVerified:false +
 *       verificationCode + expiry) and sends a verification email;
 *     - existing email → silent no-op (no account/membership/use touched);
 *   and bcrypt runs UNCONDITIONALLY before the transaction (timing-oracle
 *   mitigation), so both branches do the same up-front work.
 *
 * LOGGED-IN → the actual JOIN. Creates a BrandTeamMember with the TOKEN's role
 *   (never the body) and consumes exactly one use via a GUARDED atomic
 *   updateMany; if the guard matches 0 rows (raced/revoked/exhausted) it throws
 *   → 410 and the membership rolls back. Already-a-member is idempotent.
 *
 * Side effects are asserted directly (create/updateMany/sendVerificationEmail
 * call args), not just HTTP status.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  hash: vi.fn(async (pw: string) => `hashed:${pw}`),
  sendVerificationEmail: vi.fn(async (_to: string, _code: string) => {}),
  tx: {
    teamInvite: {
      findUnique: vi.fn(),
      updateMany: vi.fn(),
      update: vi.fn(),
    },
    // `user.update` + `brandTeamMember.findFirst` are the two reads/writes the
    // staff-seat gate added to this door (H9/M9): the cross-org confined-seat
    // guard and the creator-access preservation.
    user: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn() },
    brandTeamMember: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
    },
  },
}));

// Run Next's post-response `after(fn)` callback synchronously so the
// verification-email side effect (moved out-of-band to close a timing oracle)
// is observable in tests — while preserving the real NextRequest/NextResponse.
vi.mock("next/server", async (orig) => {
  const actual = (await orig()) as Record<string, unknown>;
  return { ...actual, after: (fn: () => unknown) => fn() };
});
vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));
vi.mock("bcryptjs", () => ({ default: { hash: mocks.hash } }));
vi.mock("@/lib/notifications", () => ({
  sendVerificationEmail: mocks.sendVerificationEmail,
}));
vi.mock("@/lib/email/app-url", () => ({ appUrl: () => "https://www.rippleugc.com" }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
      fn(mocks.tx),
    ),
  },
}));

const shutdownMock = vi.hoisted(() => ({ isShutDown: vi.fn(async () => false) }));
vi.mock("@/lib/shutdown", async (orig) => ({
  ...(await orig<typeof import("@/lib/shutdown")>()),
  isShutDown: () => shutdownMock.isShutDown(),
}));

import { POST } from "@/app/api/team-invite/[token]/accept/route";
import { NextRequest } from "next/server";

const BRAND_ID = "org-1";
const TOKEN = "tok_abcdefgh_long_enough";

const params = (token = TOKEN) => ({ params: Promise.resolve({ token }) });

function req(body?: unknown) {
  return new NextRequest("http://localhost/api/team-invite/x/accept", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function stubInvite(overrides: Record<string, unknown> = {}) {
  mocks.tx.teamInvite.findUnique.mockResolvedValue({
    id: "ti-1",
    role: "EDITOR",
    brandId: BRAND_ID,
    revokedAt: null,
    expiresAt: null,
    maxUses: null,
    useCount: 0,
    brand: { orgType: "BRAND" },
    ...overrides,
  });
}

function loggedIn(userId: string, email = "me@example.com") {
  mocks.getServerSession.mockResolvedValue({ user: { id: userId, email } });
}
function loggedOut() {
  mocks.getServerSession.mockResolvedValue(null);
}

beforeEach(() => {
  vi.clearAllMocks();
  loggedOut();
  stubInvite();
  mocks.tx.user.findUnique.mockResolvedValue(null); // email free by default
  mocks.tx.user.create.mockResolvedValue({ id: "new-user" });
  mocks.tx.brandTeamMember.findUnique.mockResolvedValue(null);
  // No conflicting confined seat in another org by default.
  mocks.tx.brandTeamMember.findFirst.mockResolvedValue(null);
  mocks.tx.brandTeamMember.create.mockResolvedValue({ id: "m-new" });
  mocks.tx.user.update.mockResolvedValue({ id: "joiner" });
  mocks.tx.teamInvite.updateMany.mockResolvedValue({ count: 1 });
  mocks.tx.teamInvite.update.mockResolvedValue({});
});

// ── Token shape guard ──────────────────────────────────────────────────────
describe("token shape", () => {
  it("404s an empty token WITHOUT opening a transaction", async () => {
    const res = await POST(req({ email: "a@b.com", password: "password1" }), params(""));
    expect(res.status).toBe(404);
    expect(mocks.tx.teamInvite.findUnique).not.toHaveBeenCalled();
  });

  it("404s a too-short (<8) token before any DB read", async () => {
    const res = await POST(req({ email: "a@b.com", password: "password1" }), params("short"));
    expect(res.status).toBe(404);
    expect(mocks.tx.teamInvite.findUnique).not.toHaveBeenCalled();
  });

  it("404s a completely unknown token (logged-in)", async () => {
    loggedIn("joiner-1");
    mocks.tx.teamInvite.findUnique.mockResolvedValue(null);
    const res = await POST(req(), params());
    expect(res.status).toBe(404);
    expect(mocks.tx.brandTeamMember.create).not.toHaveBeenCalled();
  });
});

// ── LOGGED-OUT: provision-only, never joins, never consumes a use ──────────
describe("logged-out, new email → unverified coaching account + code", () => {
  it("returns 200 pendingVerification and NEVER joins or spends a use", async () => {
    const res = await POST(
      req({ email: "New@Example.com", password: "s3cretpw!", name: "Val" }),
      params(),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      pendingVerification: true,
      email: "new@example.com",
      message: expect.any(String),
    });
    // Provision only — no membership, no use consumed.
    expect(mocks.tx.brandTeamMember.create).not.toHaveBeenCalled();
    expect(mocks.tx.teamInvite.updateMany).not.toHaveBeenCalled();
    expect(mocks.tx.teamInvite.update).not.toHaveBeenCalled();
  });

  it("creates an UNVERIFIED account with a 6-digit code + expiry, hashed pw, no plan/trial", async () => {
    await POST(
      req({ email: "new@example.com", password: "s3cretpw!", name: "Val" }),
      params(),
    );
    expect(mocks.tx.user.create).toHaveBeenCalledTimes(1);
    const data = mocks.tx.user.create.mock.calls[0]![0].data;
    expect(data.email).toBe("new@example.com");
    expect(data.name).toBe("Val");
    // Password hashed BEFORE the transaction (see timing test below).
    expect(data.passwordHash).toBe("hashed:s3cretpw!");
    // Unproven ownership → unverified + emailed code (mirrors register).
    expect(data.emailVerified).toBe(false);
    expect(data.verificationCode).toMatch(/^\d{6}$/);
    expect(data.verificationExpiry.getTime()).toBeGreaterThan(Date.now());
    expect(data.isCoachingAccount).toBe(true);
    expect(data.onboardingCompleted).toBe(true);
    // MONEY-FREE.
    expect(data).not.toHaveProperty("plan");
    expect(data).not.toHaveProperty("trialEndsAt");
    expect(data).not.toHaveProperty("stripeCustomerId");
  });

  it("sends the verification email to the typed address with the created code", async () => {
    await POST(req({ email: "new@example.com", password: "password1" }), params());
    expect(mocks.sendVerificationEmail).toHaveBeenCalledTimes(1);
    const [toEmail, code] = mocks.sendVerificationEmail.mock.calls[0]!;
    expect(toEmail).toBe("new@example.com");
    expect(code).toMatch(/^\d{6}$/);
    expect(code).toBe(mocks.tx.user.create.mock.calls[0]![0].data.verificationCode);
  });

  it("derives the display name from the email local-part when name omitted", async () => {
    await POST(req({ email: "coach@example.com", password: "password1" }), params());
    expect(mocks.tx.user.create.mock.calls[0]![0].data.name).toBe("coach");
  });

  it("410s (no account) for a dead token even on the logged-out path", async () => {
    stubInvite({ revokedAt: new Date() });
    const res = await POST(req({ email: "a@b.com", password: "password1" }), params());
    expect(res.status).toBe(410);
    expect(mocks.tx.user.create).not.toHaveBeenCalled();
    expect(mocks.sendVerificationEmail).not.toHaveBeenCalled();
  });
});

describe("logged-out, EXISTING email → silent no-op (anti-enumeration)", () => {
  it("returns 200 pendingVerification but touches NOTHING and sends NO email", async () => {
    mocks.tx.user.findUnique.mockResolvedValue({ id: "existing-user" });
    const res = await POST(req({ email: "taken@example.com", password: "password1" }), params());
    expect(res.status).toBe(200);
    expect(mocks.tx.user.create).not.toHaveBeenCalled();
    expect(mocks.tx.brandTeamMember.create).not.toHaveBeenCalled();
    expect(mocks.tx.teamInvite.updateMany).not.toHaveBeenCalled();
    expect(mocks.sendVerificationEmail).not.toHaveBeenCalled();
  });

  it("is INDISTINGUISHABLE from the new-email case (identical status + body)", async () => {
    // New email.
    const newRes = await POST(req({ email: "probe@example.com", password: "password1" }), params());
    const newBody = await newRes.json();
    // Same email, but now it already exists.
    vi.clearAllMocks();
    loggedOut();
    stubInvite();
    mocks.tx.user.findUnique.mockResolvedValue({ id: "existing-user" });
    const oldRes = await POST(req({ email: "probe@example.com", password: "password1" }), params());
    const oldBody = await oldRes.json();

    expect(oldRes.status).toBe(newRes.status);
    expect(oldBody).toEqual(newBody); // no oracle: byte-identical response
  });

  it("hashes the password UNCONDITIONALLY (timing-oracle mitigation) even when the email exists", async () => {
    mocks.tx.user.findUnique.mockResolvedValue({ id: "existing-user" });
    await POST(req({ email: "taken@example.com", password: "password1" }), params());
    // The hash is computed before the transaction regardless of existence, so
    // the existing-email branch does the same expensive work as the new one.
    expect(mocks.hash).toHaveBeenCalledWith("password1", 12);
  });
});

// ── ESCALATION: role is server-set from the token ──────────────────────────
describe("role escalation is impossible — body role is ignored", () => {
  it("ignores a body role on the logged-out path (no membership created at all)", async () => {
    const res = await POST(
      req({ email: "a@b.com", password: "password1", role: "OWNER" }),
      params(),
    );
    expect(res.status).toBe(200);
    expect(mocks.tx.brandTeamMember.create).not.toHaveBeenCalled();
  });

  it("grants the TOKEN's role, not the body role, on a logged-in join", async () => {
    loggedIn("joiner-1");
    stubInvite({ role: "EDITOR" });
    await POST(req({ role: "OWNER", brandId: "other-org" }), params());
    const data = mocks.tx.brandTeamMember.create.mock.calls[0]![0].data;
    expect(data.role).toBe("EDITOR");
    expect(data.brandId).toBe(BRAND_ID); // brandId from token, never body
    expect(data.userId).toBe("joiner-1");
  });
});

// ── LOGGED-IN: the actual join ─────────────────────────────────────────────
describe("logged-in join", () => {
  it("creates the membership with the token role and consumes EXACTLY one use", async () => {
    loggedIn("joiner-1");
    stubInvite({ role: "MANAGER", maxUses: null });
    const res = await POST(req(), params());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      success: true,
      role: "MANAGER",
      redirectTo: "/brand/dashboard",
    });
    expect(mocks.tx.user.create).not.toHaveBeenCalled();
    expect(mocks.tx.brandTeamMember.create.mock.calls[0]![0].data.role).toBe("MANAGER");
    // Unlimited link still increments atomically under a revoke/expiry guard.
    expect(mocks.tx.teamInvite.updateMany).toHaveBeenCalledTimes(1);
    const where = mocks.tx.teamInvite.updateMany.mock.calls[0]![0].where;
    expect(where).toMatchObject({ id: "ti-1", revokedAt: null });
    expect(where.OR).toBeTruthy(); // expiry re-asserted for unlimited links
  });

  it.each([
    ["EDITOR", "/editor"],
    ["VA", "/va"],
    ["MANAGER", "/brand/dashboard"],
  ])("redirects a joined %s to %s (brand org)", async (role, dest) => {
    loggedIn("joiner-1");
    stubInvite({ role });
    const res = await POST(req(), params());
    expect((await res.json()).redirectTo).toBe(dest);
  });

  it("redirects a MANAGER of a COMMUNITY org to /community/dashboard", async () => {
    loggedIn("joiner-1");
    stubInvite({ role: "MANAGER", brand: { orgType: "COMMUNITY" } });
    const res = await POST(req(), params());
    expect((await res.json()).redirectTo).toBe("/community/dashboard");
  });

  it("blocks the ORG OWNER opening their own org's link (400 already-own)", async () => {
    loggedIn(BRAND_ID);
    const res = await POST(req(), params());
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/already own/i);
    expect(mocks.tx.brandTeamMember.create).not.toHaveBeenCalled();
    expect(mocks.tx.teamInvite.updateMany).not.toHaveBeenCalled();
  });

  it("is idempotent for an existing member — no dup row, no use spent, no role churn", async () => {
    loggedIn("joiner-1");
    stubInvite({ role: "EDITOR" });
    mocks.tx.brandTeamMember.findUnique.mockResolvedValue({
      id: "m-existing",
      role: "EDITOR",
    });
    const res = await POST(req(), params());
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      success: true,
      alreadyMember: true,
      role: "EDITOR",
      redirectTo: "/editor",
    });
    expect(mocks.tx.brandTeamMember.create).not.toHaveBeenCalled();
    expect(mocks.tx.teamInvite.updateMany).not.toHaveBeenCalled();
    expect(mocks.tx.teamInvite.update).not.toHaveBeenCalled();
  });

  it("does not return a createdAccount field (join response is {success,role,redirectTo})", async () => {
    loggedIn("joiner-1");
    const body = await (await POST(req(), params())).json();
    expect(body).not.toHaveProperty("createdAccount");
    expect(Object.keys(body).sort()).toEqual(["redirectTo", "role", "success"]);
  });
});

// ── Token lifecycle (logged-in): rejected with NO side effects ─────────────
describe("dead tokens are rejected with no membership (logged-in)", () => {
  beforeEach(() => loggedIn("joiner-1"));

  it("410s an EXPIRED token (expired by one second)", async () => {
    stubInvite({ expiresAt: new Date(Date.now() - 1000) });
    const res = await POST(req(), params());
    expect(res.status).toBe(410);
    expect((await res.json()).reason).toBe("expired");
    expect(mocks.tx.brandTeamMember.create).not.toHaveBeenCalled();
  });

  it("410s a REVOKED token even with uses left", async () => {
    stubInvite({ revokedAt: new Date(), maxUses: 10, useCount: 0 });
    const res = await POST(req(), params());
    expect(res.status).toBe(410);
    expect((await res.json()).reason).toBe("revoked");
    expect(mocks.tx.brandTeamMember.create).not.toHaveBeenCalled();
  });

  it("410s an EXHAUSTED token (useCount >= maxUses)", async () => {
    stubInvite({ maxUses: 1, useCount: 1 });
    const res = await POST(req(), params());
    expect(res.status).toBe(410);
    expect((await res.json()).reason).toBe("exhausted");
    expect(mocks.tx.brandTeamMember.create).not.toHaveBeenCalled();
  });
});

// ── maxUses cap is race-safe (logged-in) ───────────────────────────────────
describe("maxUses cap — concurrency-safe consumption", () => {
  beforeEach(() => loggedIn("joiner-1"));

  it("claims under the useCount<maxUses guard and AUTO-REVOKES at the cap (maxUses=1)", async () => {
    stubInvite({ maxUses: 1, useCount: 0 });
    const res = await POST(req(), params());
    expect(res.status).toBe(200);
    expect(mocks.tx.teamInvite.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: "ti-1",
          revokedAt: null,
          useCount: { lt: 1 },
        }),
        data: { useCount: { increment: 1 } },
      }),
    );
    expect(mocks.tx.teamInvite.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { revokedAt: expect.any(Date) } }),
    );
  });

  it("does NOT auto-revoke a maxUses=2 link after the first use", async () => {
    stubInvite({ maxUses: 2, useCount: 0 });
    await POST(req(), params());
    expect(mocks.tx.teamInvite.updateMany).toHaveBeenCalledTimes(1);
    expect(mocks.tx.teamInvite.update).not.toHaveBeenCalled();
  });

  it("410s when the guarded claim LOSES the race (updateMany matched 0 rows)", async () => {
    stubInvite({ maxUses: 1, useCount: 0 });
    mocks.tx.teamInvite.updateMany.mockResolvedValue({ count: 0 });
    const res = await POST(req(), params());
    expect(res.status).toBe(410);
    expect((await res.json()).reason).toBe("exhausted");
    // (membership create was attempted but the throw rolls the txn back in a
    // real DB — not observable against a plain mock; see report note.)
  });

  it("CAPPED link: expiry landing between validation and the guarded write → 410, no auto-revoke", async () => {
    // The capped branch now re-asserts the expiry OR-clause in its WHERE, so an
    // expiry that passes between the teamInviteState('valid') read and the
    // guarded updateMany makes the claim match 0 rows → InviteExhaustedError.
    // A future expiresAt keeps teamInviteState 'valid' at read time; the 0-count
    // updateMany simulates the expiry (or a concurrent revoke) landing first.
    stubInvite({
      maxUses: 5,
      useCount: 0,
      expiresAt: new Date(Date.now() + 60_000),
    });
    mocks.tx.teamInvite.updateMany.mockResolvedValue({ count: 0 });
    const res = await POST(req(), params());
    expect(res.status).toBe(410);
    expect((await res.json()).reason).toBe("exhausted");
    // The WHERE must carry BOTH the cap guard AND the expiry OR-clause.
    const where = mocks.tx.teamInvite.updateMany.mock.calls[0]![0].where;
    expect(where).toMatchObject({ id: "ti-1", revokedAt: null, useCount: { lt: 5 } });
    expect(where.OR).toBeTruthy();
    // Guard rejected → no auto-revoke write (cap was never actually reached).
    expect(mocks.tx.teamInvite.update).not.toHaveBeenCalled();
  });

  it("410s an unlimited link REVOKED between the validity read and the write", async () => {
    // teamInviteState read 'valid' (revokedAt null), but the atomic re-assert
    // updateMany finds 0 rows because a concurrent revoke landed → 410.
    stubInvite({ maxUses: null, revokedAt: null });
    mocks.tx.teamInvite.updateMany.mockResolvedValue({ count: 0 });
    const res = await POST(req(), params());
    expect(res.status).toBe(410);
    expect((await res.json()).reason).toBe("exhausted");
  });

  it("two sequential accepts on a maxUses=1 link: first joins, second is exhausted", async () => {
    stubInvite({ maxUses: 1, useCount: 0 });
    // First accept wins the guarded claim.
    mocks.tx.teamInvite.updateMany.mockResolvedValueOnce({ count: 1 });
    loggedIn("joiner-A");
    const first = await POST(req(), params());
    expect(first.status).toBe(200);

    // Second accept: the row is now spent/revoked → guard matches 0.
    mocks.tx.teamInvite.updateMany.mockResolvedValueOnce({ count: 0 });
    loggedIn("joiner-B");
    const second = await POST(req(), params());
    expect(second.status).toBe(410);
    expect((await second.json()).reason).toBe("exhausted");
  });
});

// ── Input validation (logged-out) + error handling ─────────────────────────
describe("logged-out input validation", () => {
  it("400s a missing password before opening a transaction", async () => {
    const res = await POST(req({ email: "a@b.com" }), params());
    expect(res.status).toBe(400);
    expect(mocks.tx.teamInvite.findUnique).not.toHaveBeenCalled();
  });

  it("400s a password shorter than 8 chars", async () => {
    const res = await POST(req({ email: "a@b.com", password: "short" }), params());
    expect(res.status).toBe(400);
  });

  it("400s an invalid email", async () => {
    const res = await POST(req({ email: "not-an-email", password: "password1" }), params());
    expect(res.status).toBe(400);
  });

  it("400s invalid JSON", async () => {
    const bad = new NextRequest("http://localhost/api/team-invite/x/accept", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{not json",
    });
    expect((await POST(bad, params())).status).toBe(400);
  });
});

/**
 * M9 — this door skipped the cross-org confined-seat guard that POST
 * /api/brand/team has always run (lib/team/seat-conflict.ts). Handing an
 * existing editor a VA invite link minted a VA seat middleware makes
 * unreachable forever: the roster showed an active VA who could never open the
 * workspace, and the invite use was spent doing it.
 */
describe("cross-org confined-seat guard (M9) — the same 409 the invite API gives", () => {
  it("refuses a VA link for an account that already holds an EDITOR seat elsewhere", async () => {
    // ── Self-mutation sentinel: drop the guard and this MUST fail. ──
    stubInvite({ role: "VA" });
    loggedIn("joiner-editor");
    mocks.tx.brandTeamMember.findFirst.mockResolvedValue({ role: "EDITOR" });

    const res = await POST(req(), params());

    expect(res.status).toBe(409);
    expect((await res.json()).reason).toBe("cross-org-staff");
    // The guard scoped the lookup to OTHER orgs only.
    expect(mocks.tx.brandTeamMember.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          userId: "joiner-editor",
          brandId: { not: BRAND_ID },
        }),
      }),
    );
    // No unreachable seat, and the link costs the org NOTHING.
    expect(mocks.tx.brandTeamMember.create).not.toHaveBeenCalled();
    expect(mocks.tx.teamInvite.updateMany).not.toHaveBeenCalled();
  });

  it("does NOT run the guard for a MANAGER link (managers are not confined)", async () => {
    stubInvite({ role: "MANAGER" });
    loggedIn("joiner-mgr");

    const res = await POST(req(), params());

    expect(res.status).toBe(200);
    expect(mocks.tx.brandTeamMember.findFirst).not.toHaveBeenCalled();
    expect(mocks.tx.brandTeamMember.create).toHaveBeenCalled();
  });
});

describe("already a member of THIS org (BUG 2) — reports the EXISTING seat", () => {
  it.each([
    ["OWNER", "BRAND", "/brand/dashboard"],
    ["MANAGER", "BRAND", "/brand/dashboard"],
    ["MANAGER", "COMMUNITY", "/community/dashboard"],
  ])(
    "%s of a %s org opening an EDITOR link gets alreadyMember with their OWN role + redirect",
    async (role, orgType, dest) => {
      loggedIn("joiner-1");
      stubInvite({ role: "EDITOR", brand: { orgType } });
      mocks.tx.brandTeamMember.findUnique.mockResolvedValue({
        id: "m-existing",
        role,
      });
      const res = await POST(req(), params());
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        success: true,
        alreadyMember: true,
        role,
        redirectTo: dest,
      });
      expect(mocks.tx.brandTeamMember.create).not.toHaveBeenCalled();
      expect(mocks.tx.teamInvite.updateMany).not.toHaveBeenCalled();
    },
  );

  it("an existing EDITOR joining a SECOND org's EDITOR link still gets a seat", async () => {
    loggedIn("joiner-editor");
    stubInvite({ role: "EDITOR" });
    // The real predicate only conflicts an EDITOR grant with a VA seat, so an
    // editor seat elsewhere yields no conflict.
    mocks.tx.brandTeamMember.findFirst.mockResolvedValue(null);
    const res = await POST(req(), params());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).not.toHaveProperty("alreadyMember");
    expect(mocks.tx.brandTeamMember.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ role: { in: ["VA"] } }),
      }),
    );
    expect(mocks.tx.brandTeamMember.create).toHaveBeenCalledWith({
      data: { brandId: BRAND_ID, userId: "joiner-editor", role: "EDITOR" },
    });
  });

  it("a VA joining a SECOND confined seat still gets 409", async () => {
    loggedIn("joiner-va");
    stubInvite({ role: "VA" });
    mocks.tx.brandTeamMember.findFirst.mockResolvedValue({ role: "VA" });
    const res = await POST(req(), params());
    expect(res.status).toBe(409);
    expect((await res.json()).reason).toBe("cross-org-staff");
    expect(mocks.tx.brandTeamMember.create).not.toHaveBeenCalled();
  });
});

/**
 * H9 — the same seat, minted through the LINK door, used to swallow an existing
 * creator's account. See preserveCreatorAccess in lib/team/seat-conflict.ts.
 */
describe("staff seat keeps an existing creator's account (H9)", () => {
  it("sets isCreatorEnabled inside the join transaction for an EDITOR link", async () => {
    // ── Self-mutation sentinel: drop preserveCreatorAccess and this fails. ──
    loggedIn("joiner-creator");
    mocks.tx.user.findUnique.mockResolvedValue({
      role: "CREATOR",
      isCreatorEnabled: false,
    });

    const res = await POST(req(), params());

    expect(res.status).toBe(200);
    expect(mocks.tx.user.update).toHaveBeenCalledWith({
      where: { id: "joiner-creator" },
      data: { isCreatorEnabled: true },
    });
  });

  it("leaves the flag alone for a MANAGER link", async () => {
    stubInvite({ role: "MANAGER" });
    loggedIn("joiner-creator");
    mocks.tx.user.findUnique.mockResolvedValue({
      role: "CREATOR",
      isCreatorEnabled: false,
    });

    await POST(req(), params());

    expect(mocks.tx.user.update).not.toHaveBeenCalled();
  });
});

describe("two accepts for the same user at once", () => {
  it("the loser of the unique-key race gets a clear 409, not a 500", async () => {
    loggedIn("joiner-1");
    mocks.tx.brandTeamMember.create.mockRejectedValueOnce(Object.assign(new Error("Unique constraint failed"), { code: "P2002" }));
    const res = await POST(req(), params());
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.reason).toBe("already-member");
  });
});

describe("unexpected failure", () => {
  it("500s (generic, no internal leak) when the transaction throws unexpectedly", async () => {
    loggedIn("joiner-1");
    mocks.tx.teamInvite.findUnique.mockRejectedValue(new Error("db down"));
    const res = await POST(req(), params());
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.error).toMatch(/something went wrong/i);
    expect(JSON.stringify(body)).not.toContain("db down");
  });
});

describe("shutdown mode", () => {
  it("503s before reading the invite", async () => {
    shutdownMock.isShutDown.mockResolvedValueOnce(true);
    stubInvite();
    const res = await POST(req({ email: "new@example.com", password: "password123" }), params());
    expect(res.status).toBe(503);
    expect(mocks.tx.teamInvite.findUnique).not.toHaveBeenCalled();
  });
});
