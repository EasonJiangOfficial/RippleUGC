/**
 * S2.3 — the support escape hatch.
 *
 * There were ZERO writers of `emailVerified` for an existing user anywhere
 * under app/api/admin or app/admin. Login refuses an unverified account and
 * /support needs a session the user cannot get, so a verification mail that
 * landed in spam was a dead customer no human could rescue.
 *
 * POST /api/admin/users { userId, action: "verify-email" } is that hatch. It
 * is admin-gated, idempotent, and it must not have loosened the surface it
 * shares with "restore-trial".
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockPrisma = vi.hoisted(() => ({
  user: { findUnique: vi.fn(), update: vi.fn() },
}));
const mockRequireAdmin = vi.hoisted(() => vi.fn());
const mockRestoreTrial = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...a: unknown[]) => mockRequireAdmin(...a),
}));
vi.mock("@/lib/connected-account/trial-restore", () => ({
  restoreTrialAndClearFingerprints: (...a: unknown[]) => mockRestoreTrial(...a),
}));
vi.mock("@/lib/plan", () => ({ cancelStripeSubscription: vi.fn() }));
vi.mock("@/lib/user-delete", () => ({
  assertUserDeletable: vi.fn(),
  deleteUserPreservingFinancials: vi.fn(),
  InFlightPayoutError: class extends Error {},
  UserNotFoundError: class extends Error {},
}));

import { POST } from "@/app/api/admin/users/route";
import { NextResponse } from "next/server";

function req(body: unknown) {
  return new NextRequest("http://localhost/api/admin/users", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireAdmin.mockResolvedValue({ userId: "admin1", error: null });
  mockPrisma.user.findUnique.mockResolvedValue({
    id: "u1",
    emailVerified: false,
  });
  mockPrisma.user.update.mockResolvedValue({ id: "u1" });
  mockRestoreTrial.mockResolvedValue({
    fingerprintsRepointed: 0,
    trialRestored: true,
  });
});

describe("admin verify-email action", () => {
  it("marks an unverified account verified", async () => {
    const res = await POST(req({ userId: "u1", action: "verify-email" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, alreadyVerified: false });

    expect(mockPrisma.user.update).toHaveBeenCalledWith({
      where: { id: "u1" },
      data: {
        emailVerified: true,
        verificationCode: null,
        verificationExpiry: null,
      },
    });
  });

  it("clears the pending code with it — no live credential left behind", async () => {
    await POST(req({ userId: "u1", action: "verify-email" }));
    const data = mockPrisma.user.update.mock.calls[0][0].data;
    expect(data.verificationCode).toBeNull();
    expect(data.verificationExpiry).toBeNull();
  });

  it("is idempotent and says so", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      id: "u1",
      emailVerified: true,
    });
    const res = await POST(req({ userId: "u1", action: "verify-email" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, alreadyVerified: true });
    expect(mockPrisma.user.update).not.toHaveBeenCalled();
  });

  it("404s for an unknown user", async () => {
    mockPrisma.user.findUnique.mockResolvedValue(null);
    const res = await POST(req({ userId: "nope", action: "verify-email" }));
    expect(res.status).toBe(404);
    expect(mockPrisma.user.update).not.toHaveBeenCalled();
  });

  it("is admin-gated — a non-admin never reaches the write", async () => {
    mockRequireAdmin.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
    });
    const res = await POST(req({ userId: "u1", action: "verify-email" }));
    expect(res.status).toBe(403);
    expect(mockPrisma.user.update).not.toHaveBeenCalled();
    expect(mockPrisma.user.findUnique).not.toHaveBeenCalled();
  });

  it("rejects an unknown action — the surface did not widen", async () => {
    const res = await POST(req({ userId: "u1", action: "make-admin" }));
    expect(res.status).toBe(400);
    expect(mockPrisma.user.update).not.toHaveBeenCalled();
  });

  it("restore-trial still works and does NOT verify anything", async () => {
    const res = await POST(req({ userId: "u1", action: "restore-trial" }));
    expect(res.status).toBe(200);
    expect(mockRestoreTrial).toHaveBeenCalledWith("u1");
    expect(mockPrisma.user.update).not.toHaveBeenCalled();
  });
});
