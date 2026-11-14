/**
 * Integration tests for POST /api/auth/change-password.
 *
 * Focus: the route re-authenticates with the CURRENT password (real
 * bcrypt.compare — same primitive the login path uses) before swapping in a
 * new hash at register's cost, and never leaks a password in any response.
 *
 * Asserts:
 *  - unauthenticated → 401 (requireSession's response is returned as-is).
 *  - wrong current password → 403, nothing persisted.
 *  - Google-only account (passwordHash null) → 400 with a clear
 *    "uses Google sign-in" message, no compare-based oracle run.
 *  - register's password policy enforced (newPassword < 8 chars → 400).
 *  - success → 200; the persisted hash is a REAL bcrypt hash of the new
 *    password at cost 12 (register-equivalent) and differs from the old one.
 *  - no response body — success or failure — ever contains either password.
 *  - per-user rate limit trips → 429 before any DB read.
 *
 * Mocks prisma, rate-limit, and requireSession; bcryptjs is REAL so the
 * compare/hash behaviour under test is the production crypto, not a stub.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import bcrypt from "bcryptjs";

const mockPrisma = vi.hoisted(() => ({
  user: { findUnique: vi.fn(), update: vi.fn() },
  mcpGrant: { updateMany: vi.fn() },
  mcpToken: { deleteMany: vi.fn() },
  $transaction: vi.fn(),
}));
const mockCheckRateLimit = vi.hoisted(() => vi.fn());
const mockRequireSession = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: (...a: unknown[]) => mockCheckRateLimit(...a),
}));
vi.mock("@/lib/session", () => ({
  requireSession: (...a: unknown[]) => mockRequireSession(...a),
}));

import { POST } from "@/app/api/auth/change-password/route";

const CURRENT_PASSWORD = "old-password-123";
const NEW_PASSWORD = "new-password-456";
// Low cost keeps the test fast — the route's compare accepts any cost; only
// the hash the ROUTE writes must be cost 12 (asserted below).
const CURRENT_HASH = bcrypt.hashSync(CURRENT_PASSWORD, 4);

function req(body: Record<string, unknown>) {
  return new NextRequest("http://localhost/api/auth/change-password", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireSession.mockResolvedValue({
    session: { user: { id: "u1" } },
    userId: "u1",
    error: null,
  });
  mockCheckRateLimit.mockResolvedValue({ allowed: true });
  mockPrisma.user.findUnique.mockResolvedValue({ passwordHash: CURRENT_HASH });
  mockPrisma.user.update.mockResolvedValue({});
  mockPrisma.mcpGrant.updateMany.mockResolvedValue({ count: 0 });
  mockPrisma.mcpToken.deleteMany.mockResolvedValue({ count: 0 });
  mockPrisma.$transaction.mockImplementation(fn => fn(mockPrisma));
});

describe("POST /api/auth/change-password", () => {
  it("unauthenticated → 401, no DB access", async () => {
    mockRequireSession.mockResolvedValue({
      session: null,
      userId: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });
    const res = await POST(
      req({ currentPassword: CURRENT_PASSWORD, newPassword: NEW_PASSWORD }),
    );
    expect(res.status).toBe(401);
    expect(mockPrisma.user.findUnique).not.toHaveBeenCalled();
    expect(mockPrisma.user.update).not.toHaveBeenCalled();
  });

  it("wrong current password → 403, nothing persisted, password never echoed", async () => {
    const res = await POST(
      req({ currentPassword: "wrong-guess-999", newPassword: NEW_PASSWORD }),
    );
    expect(res.status).toBe(403);
    expect(mockPrisma.user.update).not.toHaveBeenCalled();

    const text = await res.text();
    expect(text).not.toContain("wrong-guess-999");
    expect(text).not.toContain(NEW_PASSWORD);
  });

  it("Google-only account (no passwordHash) → 400 with a clear Google sign-in message", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ passwordHash: null });
    const res = await POST(
      req({ currentPassword: "anything-at-all", newPassword: NEW_PASSWORD }),
    );
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/google sign-in/i);
    expect(mockPrisma.user.update).not.toHaveBeenCalled();
  });

  it("enforces register's password policy: short newPassword → 400, nothing persisted", async () => {
    const res = await POST(
      req({ currentPassword: CURRENT_PASSWORD, newPassword: "short" }),
    );
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(JSON.stringify(body.error)).toContain("at least 8 characters");
    expect(mockPrisma.user.update).not.toHaveBeenCalled();
  });

  it("missing currentPassword → 400", async () => {
    const res = await POST(req({ newPassword: NEW_PASSWORD }));
    expect(res.status).toBe(400);
    expect(mockPrisma.user.update).not.toHaveBeenCalled();
  });

  it("success → 200; persists a cost-12 bcrypt hash of the NEW password, different from the old", async () => {
    const res = await POST(
      req({ currentPassword: CURRENT_PASSWORD, newPassword: NEW_PASSWORD }),
    );
    expect(res.status).toBe(200);

    expect(mockPrisma.user.update).toHaveBeenCalledTimes(1);
    const { where, data } = mockPrisma.user.update.mock.calls[0][0];
    expect(where).toEqual({ id: "u1" });

    // The hash actually changed…
    expect(data.passwordHash).not.toBe(CURRENT_HASH);
    // …is a real bcrypt hash at register's cost (12)…
    expect(data.passwordHash).toMatch(/^\$2[aby]\$12\$/);
    // …and verifies against the NEW password with the login-path compare.
    expect(bcrypt.compareSync(NEW_PASSWORD, data.passwordHash)).toBe(true);
    expect(bcrypt.compareSync(CURRENT_PASSWORD, data.passwordHash)).toBe(false);

    // Neither password (nor any hash) is echoed back.
    const text = await res.text();
    expect(text).not.toContain(NEW_PASSWORD);
    expect(text).not.toContain(CURRENT_PASSWORD);
    expect(text).not.toContain(data.passwordHash);
  }, 20000);

  it("per-user rate limit trips → 429 before any DB read", async () => {
    mockCheckRateLimit.mockResolvedValue({
      allowed: false,
      remaining: 0,
      retryAfterSec: 60,
    });
    const res = await POST(
      req({ currentPassword: CURRENT_PASSWORD, newPassword: NEW_PASSWORD }),
    );
    expect(res.status).toBe(429);
    expect(mockCheckRateLimit).toHaveBeenCalledWith(
      "change-password:u1",
      expect.objectContaining({ failClosed: true }),
    );
    expect(mockPrisma.user.findUnique).not.toHaveBeenCalled();
    expect(mockPrisma.user.update).not.toHaveBeenCalled();
  });
});
