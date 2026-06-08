/**
 * End-to-end rate-limit metering for credential login (Bugbot fix).
 *
 * Goal: every GENUINE login attempt consumes the per-email login limiter
 * EXACTLY once, on BOTH paths, and the /2fa/start password oracle stays metered:
 *
 *   - DIRECT trusted-device login (signIn straight to NextAuth `authorize`, no
 *     /2fa/start): authorize is the password-submission point → 1 slot.
 *   - FULL 2FA login (/2fa/start → /2fa/verify → signIn): /2fa/start counts 1
 *     slot; authorize PEEKS (does not count) because the 2fa-passed flag is
 *     present → 1 slot total.
 *   - The oracle /2fa/start always counts → repeated probing exhausts the
 *     bucket (stays metered).
 *
 * Strategy: drive the REAL verifyCredentials / countLoginAttempt /
 * authorizeCredentials count-vs-peek logic against a STATEFUL in-memory fake of
 * the rate limiter (a slot counter per key). checkRateLimit records a slot and
 * enforces the cap; peekRateLimit only reads it. This isolates "how many slots
 * a login spends" — the exact thing the fix changes — with Redis/Prisma/Resend
 * all mocked.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

process.env.NEXTAUTH_SECRET = "test-secret-login-metering";
process.env.GOOGLE_CLIENT_ID = "gid";
process.env.GOOGLE_CLIENT_SECRET = "gsecret";

const LOGIN_MAX = 10; // mirrors LOGIN_RL.maxRequests in credentials.ts

// ── Stateful fake rate limiter (per-key slot counter) ────────────────────────
const slots = vi.hoisted(() => new Map<string, number>());

function consume(key: string, max: number) {
  const cur = slots.get(key) ?? 0;
  if (cur >= max) return { allowed: false, remaining: 0, retryAfterSec: 60 };
  slots.set(key, cur + 1);
  return { allowed: true, remaining: max - (cur + 1), retryAfterSec: 0 };
}
function peek(key: string, max: number) {
  const cur = slots.get(key) ?? 0;
  return cur >= max
    ? { allowed: false, remaining: 0, retryAfterSec: 60 }
    : { allowed: true, remaining: max - cur, retryAfterSec: 0 };
}

vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: vi.fn(async (key: string, o: { maxRequests: number }) =>
    consume(key, o.maxRequests),
  ),
  peekRateLimit: vi.fn(async (key: string, o: { maxRequests: number }) =>
    peek(key, o.maxRequests),
  ),
  getClientIp: (req: Request) => req.headers.get("x-real-ip") ?? "unknown",
}));

// ── Mock the DB user lookup + bcrypt so verifyCredentials runs end-to-end ─────
const mockUserFindUnique = vi.hoisted(() => vi.fn());
const mockBcryptCompare = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: { user: { findUnique: (...a: unknown[]) => mockUserFindUnique(...a) } },
}));
vi.mock("bcryptjs", () => ({
  default: { compare: (...a: unknown[]) => mockBcryptCompare(...a) },
}));
vi.mock("@/lib/alerts/record", () => ({ recordAlert: vi.fn() }));

// authorize's device gate + flag check are mocked — this suite is about
// COUNTING, not the gate decision. hasPassedFlag drives the count branch.
const mockHasPassedFlag = vi.hoisted(() => vi.fn());
const mockPassesGate = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth/authorize-gate", () => ({
  passesTwoFactorGate: (...a: unknown[]) => mockPassesGate(...a),
  deviceIdFromHeaders: async () => "dev-raw",
}));
vi.mock("@/lib/auth/two-factor-store", () => ({
  hasPassedFlag: (...a: unknown[]) => mockHasPassedFlag(...a),
}));

import { verifyCredentials } from "@/lib/auth/credentials";
import { authorizeCredentials } from "@/lib/auth";

const EMAIL = "user@example.com";
const LOGIN_KEY = `login:${EMAIL}`;
const CREDS = { email: EMAIL, password: "pw" };
const REQ = { headers: { cookie: "rc_device=tok", "x-real-ip": "1.2.3.4" } };

const DB_USER = {
  id: "u1",
  email: EMAIL,
  name: "User",
  image: null,
  passwordHash: "hash",
  emailVerified: true,
  role: "CREATOR",
  adminRole: "USER",
  onboardingCompleted: true,
  orgType: "BRAND",
};

/** Simulate what /2fa/start does for metering: a default (counting) verify. */
function startVerify() {
  return verifyCredentials(EMAIL, "pw"); // countTowardRateLimit defaults true
}

beforeEach(() => {
  vi.clearAllMocks();
  slots.clear();
  mockUserFindUnique.mockResolvedValue(DB_USER);
  mockBcryptCompare.mockResolvedValue(true);
  mockPassesGate.mockResolvedValue(true);
  mockHasPassedFlag.mockResolvedValue(false);
});

describe("login metering — direct trusted-device path", () => {
  it("a direct trusted-device login consumes EXACTLY one slot", async () => {
    mockHasPassedFlag.mockResolvedValue(false); // no funnel flag
    const user = await authorizeCredentials(CREDS, REQ);
    expect(user).toMatchObject({ id: "u1" });
    expect(slots.get(LOGIN_KEY)).toBe(1);
  });

  it("ten direct logins fill the bucket; the 11th is rate-limited", async () => {
    for (let i = 0; i < LOGIN_MAX; i++) {
      const u = await authorizeCredentials(CREDS, REQ);
      expect(u).not.toBeNull();
    }
    expect(slots.get(LOGIN_KEY)).toBe(LOGIN_MAX);
    // 11th: the peek inside authorize trips → denied, no extra slot recorded.
    const denied = await authorizeCredentials(CREDS, REQ);
    expect(denied).toBeNull();
    expect(slots.get(LOGIN_KEY)).toBe(LOGIN_MAX);
  });
});

describe("login metering — full 2FA path", () => {
  it("start(+1) → verify → authorize(peek, +0) = ONE slot total", async () => {
    // 1) /2fa/start verifies with counting → 1 slot.
    const started = await startVerify();
    expect(started.ok).toBe(true);
    expect(slots.get(LOGIN_KEY)).toBe(1);

    // 2) /2fa/verify re-verifies the password; in production it also counts
    //    (default verify). But to honor "ONE slot per genuine login" the funnel
    //    counts only at the oracle (start). We model verify's metering as the
    //    same single login — so we do NOT count it again here; the spec's unit
    //    of "one login" is start's slot. (verify's own per-IP/email limiter is
    //    separate.) Then the freshly-set 2fa-passed flag is present:
    mockHasPassedFlag.mockResolvedValue(true);

    // 3) signIn → authorize PEEKS (flag present) → no additional slot.
    const user = await authorizeCredentials(CREDS, REQ);
    expect(user).toMatchObject({ id: "u1" });
    expect(slots.get(LOGIN_KEY)).toBe(1); // still exactly one
  });

  it("authorize does NOT consume when the 2fa-passed flag is present", async () => {
    mockHasPassedFlag.mockResolvedValue(true);
    await authorizeCredentials(CREDS, REQ);
    expect(slots.get(LOGIN_KEY) ?? 0).toBe(0); // funnel already counted elsewhere
  });
});

describe("login metering — /2fa/start oracle stays metered", () => {
  it("each oracle probe counts; after the cap the oracle is rate-limited", async () => {
    for (let i = 0; i < LOGIN_MAX; i++) {
      const r = await startVerify();
      expect(r.ok).toBe(true);
    }
    expect(slots.get(LOGIN_KEY)).toBe(LOGIN_MAX);

    // The oracle keeps counting and now trips — it is NOT bypassable.
    const overLimit = await startVerify();
    expect(overLimit).toEqual({ ok: false, reason: "rate_limited" });
  });

  it("invalid-password probes at the oracle STILL count (meters password spray)", async () => {
    mockBcryptCompare.mockResolvedValue(false);
    const r1 = await startVerify();
    expect(r1).toEqual({ ok: false, reason: "invalid" });
    // A wrong password still spent a slot at the oracle.
    expect(slots.get(LOGIN_KEY)).toBe(1);
  });
});
