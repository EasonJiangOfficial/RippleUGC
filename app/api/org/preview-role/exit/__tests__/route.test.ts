/**
 * POST /api/org/preview-role/exit — end a "Preview as a role" session.
 * Requires a session, closes the live audit row, and clears the cookie.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

process.env.NEXTAUTH_SECRET = "test-secret-exit";

const mockRequireSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({ requireSession: () => mockRequireSession() }));

const mockRequireBrandSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: () => mockRequireBrandSession(),
}));

const mockPrisma = vi.hoisted(() => ({
  user: { findUnique: vi.fn() },
  previewRoleSession: { updateMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

const mockCookies = vi.hoisted(() => vi.fn());
vi.mock("next/headers", () => ({ cookies: () => mockCookies() }));

import { POST } from "@/app/api/org/preview-role/exit/route";
import {
  PREVIEW_ROLE_COOKIE,
  signPreviewRoleToken,
} from "@/lib/org/preview-role-cookie";

beforeEach(() => {
  vi.resetAllMocks();
  mockRequireSession.mockResolvedValue({ userId: "org-1", error: null });
  mockRequireBrandSession.mockResolvedValue({ brandId: "org-1", error: null });
  mockPrisma.user.findUnique.mockResolvedValue({ orgType: "COMMUNITY" });
  mockPrisma.previewRoleSession.updateMany.mockResolvedValue({ count: 1 });
});

describe("POST /api/org/preview-role/exit", () => {
  it("401s (propagates) when there is no session, without clearing anything", async () => {
    const { NextResponse } = await import("next/server");
    mockRequireSession.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });
    const res = await POST(new NextRequest("http://localhost/api/org/preview-role/exit", { method: "POST" }));
    expect(res.status).toBe(401);
    expect(mockPrisma.previewRoleSession.updateMany).not.toHaveBeenCalled();
  });

  it("closes the live audit row and clears the cookie, returning the leader home", async () => {
    const token = await signPreviewRoleToken({
      previewId: "prev-9",
      orgId: "org-1",
      orgKind: "community",
      role: "MANAGER",
      targetUserId: "member-1",
    });
    mockCookies.mockResolvedValue({
      get: (n: string) => (n === PREVIEW_ROLE_COOKIE ? { value: token } : undefined),
    });

    const res = await POST(new NextRequest("http://localhost/api/org/preview-role/exit", { method: "POST" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, home: "/community/dashboard" });

    // Audit row closed by previewId.
    expect(mockPrisma.previewRoleSession.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "prev-9", endedAt: null },
        data: expect.objectContaining({ endedAt: expect.any(Date) }),
      }),
    );

    // Cookie cleared (maxAge 0).
    const cleared = res.cookies.get(PREVIEW_ROLE_COOKIE);
    expect(cleared!.value).toBe("");
    expect(cleared!.maxAge).toBe(0);
  });

  it("still clears the cookie when no valid preview cookie is present", async () => {
    mockCookies.mockResolvedValue({ get: () => undefined });
    const res = await POST(new NextRequest("http://localhost/api/org/preview-role/exit", { method: "POST" }));
    expect(res.status).toBe(200);
    expect(mockPrisma.previewRoleSession.updateMany).not.toHaveBeenCalled();
    expect(res.cookies.get(PREVIEW_ROLE_COOKIE)!.maxAge).toBe(0);
  });
});
