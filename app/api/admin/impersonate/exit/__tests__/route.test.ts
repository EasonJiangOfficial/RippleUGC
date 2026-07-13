/**
 * Integration tests for POST /api/admin/impersonate/exit — end the admin
 * "Log in as" session.
 *
 * Pins:
 *  - 401 for anonymous callers.
 *  - The exit binds to the REAL session user (getServerSession directly, not
 *    the swapping requireSession) — endAdminImpersonation receives the real
 *    admin id so the audit-row close cannot be hijacked by the swap.
 *  - The cookie-clearing directive lands on the response and home=/admin.
 *  - No cookie present → still ok:true (idempotent exit).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockGetServerSession = vi.hoisted(() => vi.fn());
const mockEnd = vi.hoisted(() => vi.fn());

vi.mock("next-auth", () => ({
  getServerSession: () => mockGetServerSession(),
}));
vi.mock("@/lib/auth", () => ({ authOptions: {} }));
vi.mock("@/lib/admin/impersonation", () => ({
  endAdminImpersonation: (userId: string) => mockEnd(userId),
}));

import { POST } from "@/app/api/admin/impersonate/exit/route";

const ADMIN = "admin-1";

// postHandler ignores req/ctx entirely (this route takes neither), but the
// withJsonErrorBoundary wrapper's TYPE always requires (req, ctx) — pass a
// throwaway request so call sites still type-check.
const callRoute = () =>
  POST(new NextRequest("http://localhost/api/admin/impersonate/exit"), undefined);

beforeEach(() => {
  vi.clearAllMocks();
});

describe("POST /api/admin/impersonate/exit", () => {
  it("401s anonymous callers", async () => {
    mockGetServerSession.mockResolvedValue(null);
    const res = await callRoute();
    expect(res.status).toBe(401);
    expect(mockEnd).not.toHaveBeenCalled();
  });

  it("ends the session for the REAL session user and clears the cookie", async () => {
    mockGetServerSession.mockResolvedValue({ user: { id: ADMIN } });
    mockEnd.mockResolvedValue({
      cookie: {
        name: "admin_impersonation",
        value: "",
        httpOnly: true,
        secure: false,
        sameSite: "lax" as const,
        path: "/",
        maxAge: 0,
      },
    });

    const res = await callRoute();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ ok: true, home: "/admin" });

    // Bound to the real admin id — server-side revocation stamps THEIR row.
    expect(mockEnd).toHaveBeenCalledWith(ADMIN);

    const setCookie = res.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain("admin_impersonation=");
    expect(setCookie).toContain("Max-Age=0");
  });

  it("is idempotent when no act-as cookie is present", async () => {
    mockGetServerSession.mockResolvedValue({ user: { id: ADMIN } });
    mockEnd.mockResolvedValue(null);

    const res = await callRoute();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(res.headers.get("set-cookie")).toBeNull();
  });
});
