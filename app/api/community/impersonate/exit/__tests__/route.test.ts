/**
 * Integration tests for POST /api/community/impersonate/exit — the SHARED
 * read-only "View as" exit handler (community AND brand).
 *
 * Verifies:
 *  - Requires a logged-in session (propagates the 401 otherwise).
 *  - Closes the session via endImpersonation and forwards its cookie-clearing
 *    directive.
 *  - Returns the correct `home` for the LEADER's org type so the banner does not
 *    bounce a brand impersonator to the community surface: a COMMUNITY leader
 *    lands on /community/dashboard, a plain brand owner/manager on
 *    /brand/dashboard.
 *
 * requireSession, requireBrandSession, prisma, and endImpersonation are mocked.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mocks = vi.hoisted(() => ({
  requireSession: vi.fn(),
  requireBrandSession: vi.fn(),
  endImpersonation: vi.fn(),
  prisma: { user: { findUnique: vi.fn() } },
}));

vi.mock("@/lib/session", () => ({ requireSession: mocks.requireSession }));
vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: mocks.requireBrandSession,
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/community", () => ({
  endImpersonation: () => mocks.endImpersonation(),
}));

import { POST } from "@/app/api/community/impersonate/exit/route";

// postHandler ignores req/ctx entirely (this route takes neither), but the
// withJsonErrorBoundary wrapper's TYPE always requires (req, ctx) — pass
// throwaway values so call sites still type-check.
const callRoute = () =>
  POST(new NextRequest("http://localhost/api/community/impersonate/exit"), undefined);

const clearCookie = {
  name: "rc_impersonate",
  value: "",
  httpOnly: true,
  secure: false,
  sameSite: "lax" as const,
  path: "/",
  maxAge: 0,
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireSession.mockResolvedValue({
    session: { user: { id: "leader-1" } },
    userId: "leader-1",
    error: null,
  });
  mocks.endImpersonation.mockResolvedValue({ cookie: clearCookie });
});

describe("POST /api/community/impersonate/exit", () => {
  it("401s when unauthenticated (no session)", async () => {
    mocks.requireSession.mockResolvedValue({
      session: null,
      userId: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });

    const res = await callRoute();
    expect(res.status).toBe(401);
    expect(mocks.endImpersonation).not.toHaveBeenCalled();
  });

  it("sends a COMMUNITY leader home to /community/dashboard + clears the cookie", async () => {
    mocks.requireBrandSession.mockResolvedValue({
      userId: "leader-1",
      brandId: "community-1",
      teamRole: "OWNER",
      error: null,
    });
    mocks.prisma.user.findUnique.mockResolvedValue({ orgType: "COMMUNITY" });

    const res = await callRoute();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ ok: true, home: "/community/dashboard" });
    expect(res.cookies.get("rc_impersonate")?.value).toBe("");
    expect(res.cookies.get("rc_impersonate")?.maxAge).toBe(0);
  });

  it("sends a plain BRAND owner home to /brand/dashboard", async () => {
    mocks.requireBrandSession.mockResolvedValue({
      userId: "leader-1",
      brandId: "brand-1",
      teamRole: "OWNER",
      error: null,
    });
    mocks.prisma.user.findUnique.mockResolvedValue({ orgType: "BRAND" });

    const res = await callRoute();
    const body = await res.json();
    expect(body.home).toBe("/brand/dashboard");
  });

  it("falls back to /brand/dashboard when the org cannot be resolved", async () => {
    mocks.requireBrandSession.mockResolvedValue({
      userId: null,
      brandId: null,
      teamRole: null,
      error: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
    });

    const res = await callRoute();
    const body = await res.json();
    expect(body.home).toBe("/brand/dashboard");
    // No org lookup attempted once requireBrandSession errors.
    expect(mocks.prisma.user.findUnique).not.toHaveBeenCalled();
  });

  it("still returns ok + home when there is no cookie to clear", async () => {
    mocks.requireBrandSession.mockResolvedValue({
      userId: "leader-1",
      brandId: "brand-1",
      teamRole: "OWNER",
      error: null,
    });
    mocks.prisma.user.findUnique.mockResolvedValue({ orgType: "BRAND" });
    mocks.endImpersonation.mockResolvedValue(null);

    const res = await callRoute();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ ok: true, home: "/brand/dashboard" });
    expect(res.cookies.get("rc_impersonate")).toBeUndefined();
  });
});
