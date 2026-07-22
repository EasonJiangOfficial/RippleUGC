/**
 * GET /api/org/preview-role/status — banner state.
 * previewing:true ONLY for a signed cookie bound to the current session's org
 * with a live audit row; otherwise previewing:false.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

process.env.NEXTAUTH_SECRET = "test-secret-status";

const mockRequireBrandSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: () => mockRequireBrandSession(),
}));

const mockPrisma = vi.hoisted(() => ({
  user: { findUnique: vi.fn() },
  previewRoleSession: { findFirst: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

const mockCookies = vi.hoisted(() => vi.fn());
vi.mock("next/headers", () => ({ cookies: () => mockCookies() }));

import { GET } from "@/app/api/org/preview-role/status/route";
import {
  PREVIEW_ROLE_COOKIE,
  signPreviewRoleToken,
} from "@/lib/org/preview-role-cookie";

async function cookieStoreWith(orgId: string) {
  const token = await signPreviewRoleToken({
    previewId: "prev-1",
    orgId,
    orgKind: "brand",
    role: "VA",
    targetUserId: "member-1",
  });
  return {
    get: (n: string) => (n === PREVIEW_ROLE_COOKIE ? { value: token } : undefined),
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  mockRequireBrandSession.mockResolvedValue({ brandId: "org-1", error: null });
  mockPrisma.previewRoleSession.findFirst.mockResolvedValue({ id: "prev-1" });
  mockPrisma.user.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) =>
    where.id === "member-1" ? { name: "Casey (new CSM)" } : { orgType: "BRAND" },
  );
});

describe("GET /api/org/preview-role/status", () => {
  it("previewing:false when no cookie is present", async () => {
    mockCookies.mockResolvedValue({ get: () => undefined });
    const res = await GET();
    expect(await res.json()).toEqual({
      previewing: false,
      role: null,
      name: null,
      home: null,
    });
  });

  it("previewing:true with role + name + home for a live, org-matched cookie", async () => {
    mockCookies.mockResolvedValue(await cookieStoreWith("org-1"));
    const res = await GET();
    const body = await res.json();
    expect(body).toMatchObject({
      previewing: true,
      role: "VA",
      name: "Casey (new CSM)",
      home: "/brand/dashboard",
    });
  });

  it("previewing:false when the cookie is bound to a DIFFERENT org", async () => {
    mockCookies.mockResolvedValue(await cookieStoreWith("other-org"));
    const res = await GET();
    expect((await res.json()).previewing).toBe(false);
    // Never even looks up the audit row for a foreign-org cookie.
    expect(mockPrisma.previewRoleSession.findFirst).not.toHaveBeenCalled();
  });

  it("previewing:false when the audit row is ENDED (no live row)", async () => {
    mockCookies.mockResolvedValue(await cookieStoreWith("org-1"));
    mockPrisma.previewRoleSession.findFirst.mockResolvedValue(null);
    const res = await GET();
    expect((await res.json()).previewing).toBe(false);
  });
});
