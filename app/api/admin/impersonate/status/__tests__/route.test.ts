/**
 * Integration tests for GET /api/admin/impersonate/status — the act-as state
 * the client banner / sidebar / layout guards poll.
 *
 * Pins that `impersonating: true` is returned ONLY for a genuine live session
 * (full validation via the shared validator), with the TARGET's identity
 * payload; every failure mode resolves to `impersonating: false`.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  prisma: { user: { findUnique: vi.fn() } },
  getServerSession: vi.fn(),
  readClaim: vi.fn(),
  validate: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("@/lib/auth", () => ({ authOptions: {} }));
vi.mock("@/lib/admin/impersonation", () => ({
  readAdminImpersonationClaim: () => mocks.readClaim(),
  validateAdminImpersonationClaimForSession: (
    sessionUserId: string | null,
    claim: unknown,
  ) => mocks.validate(sessionUserId, claim),
}));

import { GET } from "@/app/api/admin/impersonate/status/route";

const ADMIN = "admin-1";
const TARGET = "target-1";
const CLAIM = { sessionId: "row-1", adminId: ADMIN, targetUserId: TARGET };

beforeEach(() => {
  vi.clearAllMocks();
});

describe("GET /api/admin/impersonate/status", () => {
  it("returns impersonating:false when no claim cookie is present", async () => {
    mocks.readClaim.mockResolvedValue(null);
    const res = await GET();
    expect(await res.json()).toEqual({ impersonating: false, target: null });
    expect(mocks.getServerSession).not.toHaveBeenCalled();
  });

  it("returns impersonating:false when the claim fails full validation", async () => {
    mocks.readClaim.mockResolvedValue(CLAIM);
    mocks.getServerSession.mockResolvedValue({ user: { id: ADMIN } });
    mocks.validate.mockResolvedValue(null); // ended row / demoted / mismatch
    const res = await GET();
    expect(await res.json()).toEqual({ impersonating: false, target: null });
    expect(mocks.validate).toHaveBeenCalledWith(ADMIN, CLAIM);
  });

  it("returns the TARGET identity payload for a genuine live session", async () => {
    mocks.readClaim.mockResolvedValue(CLAIM);
    mocks.getServerSession.mockResolvedValue({ user: { id: ADMIN } });
    mocks.validate.mockResolvedValue(CLAIM);
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: TARGET,
      name: "Catalyst",
      email: "c@x.com",
      image: null,
      role: "BRAND",
      orgType: "COMMUNITY",
      brandName: "Creator Catalyst",
      isCoachingAccount: false,
      teamMemberships: [
        {
          brandId: "b-1",
          role: "MANAGER",
          brand: { brandName: "Acme", orgType: "BRAND" },
        },
      ],
    });

    const res = await GET();
    const body = await res.json();
    expect(body.impersonating).toBe(true);
    expect(body.target).toEqual({
      id: TARGET,
      name: "Catalyst",
      email: "c@x.com",
      image: null,
      role: "BRAND",
      orgType: "COMMUNITY",
      brandName: "Creator Catalyst",
      isCoachingAccount: false,
      teamMemberships: [
        { brandId: "b-1", role: "MANAGER", brandName: "Acme", orgType: "BRAND" },
      ],
    });
  });

  it("returns impersonating:false when the target row is gone", async () => {
    mocks.readClaim.mockResolvedValue(CLAIM);
    mocks.getServerSession.mockResolvedValue({ user: { id: ADMIN } });
    mocks.validate.mockResolvedValue(CLAIM);
    mocks.prisma.user.findUnique.mockResolvedValue(null);
    const res = await GET();
    expect(await res.json()).toEqual({ impersonating: false, target: null });
  });
});
