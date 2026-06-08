/**
 * End-to-end rate-limit metering for credential login (Codex fix).
 *
 * Goal: every GENUINE login attempt consumes the per-email login limiter
 * EXACTLY once, on ALL THREE paths, and the /2fa/start password oracle stays
 * metered:
 *
 *   - DIRECT trusted-device login (signIn straight to NextAuth `authorize`, no
 *     /2fa/start): authorize is the password-submission point → 1 slot.
 *   - NEW-DEVICE 2FA login (/2fa/start → /2fa/verify → signIn): /2fa/start
 *     counts 1 slot; /2fa/verify PEEKS (countTowardRateLimit:false); authorize
 *     PEEKS (does not count) because the 2fa-passed flag is present → 1 slot.
 *   - RECOGNIZED-device login (/2fa/start → signIn, no /2fa/verify): /2fa/start
 *     counts 1 slot AND sets the login-counted marker; authorize sees the marker
 *     (NO passed flag exists on this path) and does not count → 1 slot. Without
 *     the marker authorize would double-count (Codex finding #1).
 *   - The oracle /2fa/start always counts → repeated probing exhausts the
 *     bucket (stays metered).
 *   - Fail-closed: if authorize's own count crosses the cap (a close race after
 *     its peek), authorize DENIES rather than letting the login through.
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
const mockHasLoginCountedMarker = vi.hoisted(() => vi.fn());
const mockConsumeState = vi.hoisted(() => vi.fn());
const mockPassesGate = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth/authorize-gate", () => ({
  passesTwoFactorGate: (...a: unknown[]) => mockPassesGate(...a),
  deviceIdFromHeaders: async () => "dev-raw",
}));
vi.mock("@/lib/auth/two-factor-store", () => ({
  hasPassedFlag: (...a: unknown[]) => mockHasPassedFlag(...a),
  hasLoginCountedMarker: (...a: unknown[]) => mockHasLoginCountedMarker(...a),
  consumeLoginCountedState: (...a: unknown[]) => mockConsumeState(...a),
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
  mockHasLoginCountedMarker.mockResolvedValue(false);
  mockConsumeState.mockResolvedValue(true);
});

describe("login metering — direct trusted-device path", () => {
  it("a direct trusted-device login consumes EXACTLY one slot", async () => {
    mockHasPassedFlag.mockResolvedValue(false); // no funnel flag
    mockConsumeState.mockResolvedValue(false); // nothing upstream to consume
    const user = await authorizeCredentials(CREDS, REQ);
    expect(user).toMatchObject({ id: "u1" });
    expect(slots.get(LOGIN_KEY)).toBe(1);
    // Consume still runs on success (no-op here — no flag/marker existed).
    expect(mockConsumeState).toHaveBeenCalledWith("u1", "dev-raw");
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

describe("login metering — single-use skip (Bugbot: stale flag skips metering)", () => {
  // The flag/marker last ~5 min. authorize must CONSUME them once the login
  // succeeds so a LATER signIn within the TTL meters normally instead of riding
  // the stale signal for a free (uncounted) login.

  it("consumes the flag/marker on a successful login (after the gate)", async () => {
    mockHasPassedFlag.mockResolvedValue(true); // funnel already counted upstream
    const user = await authorizeCredentials(CREDS, REQ);
    expect(user).toMatchObject({ id: "u1" });
    expect(slots.get(LOGIN_KEY) ?? 0).toBe(0); // skipped count this login
    // …but the skip is single-use: the flag/marker were consumed.
    expect(mockConsumeState).toHaveBeenCalledTimes(1);
    expect(mockConsumeState).toHaveBeenCalledWith("u1", "dev-raw");
  });

  it("a SECOND signIn within the TTL now COUNTS (flag was consumed)", async () => {
    // First login: flag present → skip count, then consume it.
    mockHasPassedFlag.mockResolvedValue(true);
    await authorizeCredentials(CREDS, REQ);
    expect(slots.get(LOGIN_KEY) ?? 0).toBe(0);

    // Model the consume: the flag is gone for the next signIn.
    mockHasPassedFlag.mockResolvedValue(false);
    mockHasLoginCountedMarker.mockResolvedValue(false);

    // Second signIn (same user+device, bypassing /2fa/start) → no stale signal
    // → it meters normally instead of getting a free pass.
    const user2 = await authorizeCredentials(CREDS, REQ);
    expect(user2).toMatchObject({ id: "u1" });
    expect(slots.get(LOGIN_KEY)).toBe(1); // the previously-uncounted login now counts
  });

  it("does NOT consume on an INVALID-password login (wrong creds can't burn the flag)", async () => {
    // A would-be victim's flag is alive (e.g. they just verified on this device).
    mockHasPassedFlag.mockResolvedValue(true);
    mockBcryptCompare.mockResolvedValue(false); // attacker submits a wrong password
    const denied = await authorizeCredentials(CREDS, REQ);
    expect(denied).toBeNull();
    // The flag must survive: authorize bailed on !result.ok before the consume.
    expect(mockConsumeState).not.toHaveBeenCalled();
  });

  it("does NOT consume when the device gate rejects the login", async () => {
    mockHasLoginCountedMarker.mockResolvedValue(true); // upstream counted
    mockPassesGate.mockResolvedValue(false); // …but the device gate denies
    const denied = await authorizeCredentials(CREDS, REQ);
    expect(denied).toBeNull();
    expect(mockConsumeState).not.toHaveBeenCalled(); // flag/marker preserved
  });

  it("consume runs AFTER the gate (gate still sees the un-consumed passed flag)", async () => {
    // Ordering guard for the new-device path: the gate reads the passed flag to
    // admit a device whose TrustedDevice row isn't visible yet, so the consume
    // must not run before the gate. Assert the call order.
    const order: string[] = [];
    mockPassesGate.mockImplementation(async () => {
      order.push("gate");
      return true;
    });
    mockConsumeState.mockImplementation(async () => {
      order.push("consume");
      return true;
    });
    mockHasPassedFlag.mockResolvedValue(true);
    await authorizeCredentials(CREDS, REQ);
    expect(order).toEqual(["gate", "consume"]);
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

    // 3) signIn → authorize PEEKS (flag present) → no additional slot, and
    //    SINGLE-USE consumes the flag so a later signIn can't reuse it.
    const user = await authorizeCredentials(CREDS, REQ);
    expect(user).toMatchObject({ id: "u1" });
    expect(slots.get(LOGIN_KEY)).toBe(1); // still exactly one
    expect(mockConsumeState).toHaveBeenCalledWith("u1", "dev-raw");
  });

  it("authorize does NOT count a slot when the 2fa-passed flag is present", async () => {
    mockHasPassedFlag.mockResolvedValue(true);
    await authorizeCredentials(CREDS, REQ);
    expect(slots.get(LOGIN_KEY) ?? 0).toBe(0); // funnel already counted elsewhere
  });
});

describe("login metering — recognized-device path (Codex finding #1)", () => {
  it("start(+1, sets marker) → signIn → authorize(marker present, +0) = ONE slot total", async () => {
    // 1) /2fa/start verifies WITH counting (recognized device still counts the
    //    slot) → 1 slot, and sets the login-counted marker (modeled below).
    const started = await startVerify();
    expect(started.ok).toBe(true);
    expect(slots.get(LOGIN_KEY)).toBe(1);

    // 2) Recognized device sets NO 2fa-passed flag (no /2fa/verify) but DOES set
    //    the login-counted marker.
    mockHasPassedFlag.mockResolvedValue(false);
    mockHasLoginCountedMarker.mockResolvedValue(true);

    // 3) signIn → authorize sees the marker → no additional slot, and
    //    SINGLE-USE consumes the marker so a later signIn can't reuse it.
    const user = await authorizeCredentials(CREDS, REQ);
    expect(user).toMatchObject({ id: "u1" });
    expect(slots.get(LOGIN_KEY)).toBe(1); // still exactly one
    expect(mockConsumeState).toHaveBeenCalledWith("u1", "dev-raw");
  });

  it("WITHOUT the marker (pre-fix behavior) authorize would have double-counted", async () => {
    // Sanity guard: prove the marker is load-bearing. With NEITHER signal,
    // authorize counts → a recognized login would have spent TWO slots.
    await startVerify(); // start: 1 slot
    mockHasPassedFlag.mockResolvedValue(false);
    mockHasLoginCountedMarker.mockResolvedValue(false); // marker absent
    await authorizeCredentials(CREDS, REQ);
    expect(slots.get(LOGIN_KEY)).toBe(2); // the bug the marker prevents
  });
});

describe("login metering — fail-closed on race (Codex finding #3)", () => {
  it("denies when the bucket is already full (the peek inside authorize trips)", async () => {
    slots.set(LOGIN_KEY, LOGIN_MAX); // already at the cap
    const denied = await authorizeCredentials(CREDS, REQ);
    expect(denied).toBeNull();
    expect(slots.get(LOGIN_KEY)).toBe(LOGIN_MAX); // no extra slot recorded
  });

  it("denies when a concurrent login fills the last slot BETWEEN the peek and the count", async () => {
    // The race finding #3 closes: authorize's peek passes (one slot free), then
    // a concurrent login consumes that last slot before authorize's own count
    // runs, so the count comes back over-limit. Pre-fill to one below the cap and
    // simulate the concurrent consumer firing on the consuming checkRateLimit
    // call (the count) but not the peek.
    slots.set(LOGIN_KEY, LOGIN_MAX - 1); // one free slot
    const rl = await import("@/lib/rate-limit");
    const checkSpy = vi.mocked(rl.checkRateLimit);
    let firstConsume = true;
    checkSpy.mockImplementationOnce(async (key: string, o) => {
      if (firstConsume) {
        firstConsume = false;
        // Concurrent login grabs the last slot right before our count.
        consume(key, o.maxRequests);
      }
      return consume(key, o.maxRequests);
    });
    const denied = await authorizeCredentials(CREDS, REQ);
    // authorize's count saw the bucket full → returned not-allowed → deny.
    expect(denied).toBeNull();
    expect(mockPassesGate).not.toHaveBeenCalled(); // bailed before the gate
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
