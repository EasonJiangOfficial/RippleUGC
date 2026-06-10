/**
 * Middleware creator-route auth guard (LOW hardening).
 *
 * Previously the creator-page branch only redirected BRAND users to
 * /brand/dashboard; an anonymous request to a creator route (e.g. /dashboard)
 * fell through with no `if (!token)` guard, and neither the dashboard layout
 * nor the 'use client' page redirected, so the shell rendered for logged-out
 * users. These tests pin: anonymous creator-page requests now redirect to
 * /login (with callbackUrl), brand users still go to /brand/dashboard, and a
 * normal creator token is allowed through.
 *
 * Also pins the read-only "View as" exemption: a community leader is role=BRAND,
 * so the bare BRAND guard would eject them off creator pages. While an active
 * impersonation session is present (rc_impersonate cookie), the guard must let
 * them through so they can browse the impersonated creator's app.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { IMPERSONATION_COOKIE } from "@/lib/community/cookie";
import { ADMIN_IMPERSONATION_COOKIE } from "@/lib/admin/impersonation-cookie";

const mockGetToken = vi.hoisted(() => vi.fn());

vi.mock("next-auth/jwt", () => ({
  getToken: (...args: unknown[]) => mockGetToken(...args),
}));

import { middleware } from "@/middleware";

function reqFor(path: string, cookie?: string): NextRequest {
  const headers = cookie ? { cookie } : undefined;
  return new NextRequest(new Request(`https://app.test${path}`, { headers }));
}

describe("middleware — creator route auth", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("redirects an anonymous request to a creator page to /login with callbackUrl", async () => {
    mockGetToken.mockResolvedValue(null);
    const res = await middleware(reqFor("/dashboard"));
    expect(res.status).toBe(307); // NextResponse.redirect default
    const location = res.headers.get("location") ?? "";
    expect(location).toContain("/login");
    expect(location).toContain("callbackUrl");
  });

  it("redirects a BRAND user away from a creator page to /brand/dashboard", async () => {
    mockGetToken.mockResolvedValue({ role: "BRAND" });
    const res = await middleware(reqFor("/dashboard"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location") ?? "").toContain("/brand/dashboard");
  });

  it("lets an authenticated creator through (no redirect)", async () => {
    mockGetToken.mockResolvedValue({ role: "CREATOR" });
    const res = await middleware(reqFor("/dashboard"));
    // Passes through to NextResponse.next() → not a redirect.
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBe(200);
  });

  it("lets a BRAND user (community leader) through a creator page while impersonating", async () => {
    mockGetToken.mockResolvedValue({ role: "BRAND" });
    const res = await middleware(
      reqFor("/dashboard", `${IMPERSONATION_COOKIE}=signed.jwt.token`),
    );
    // The rc_impersonate cookie exempts the BRAND guard — no eject to /brand.
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBe(200);
  });

  it("lets a BRAND-role ADMIN through a creator page while an admin act-as session is live", async () => {
    mockGetToken.mockResolvedValue({ role: "BRAND", adminRole: "ADMIN" });
    const res = await middleware(
      reqFor("/dashboard", `${ADMIN_IMPERSONATION_COOKIE}=signed.jwt.token`),
    );
    // The admin_impersonation cookie exempts the BRAND guard the same way the
    // community View-as cookie does — Edge-safe presence check only; the full
    // trust chain runs in the server guards.
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBe(200);
  });

  it("does NOT let the admin act-as cookie trigger the community read-only non-GET block", async () => {
    mockGetToken.mockResolvedValue({ role: "CREATOR", adminRole: "ADMIN" });
    // A mutation with ONLY the admin act-as cookie present must pass the
    // community mutation guard (mutations are allowed during admin act-as —
    // the two impersonation systems must not interfere).
    const req = new NextRequest(
      new Request("https://app.test/api/posts", {
        method: "POST",
        headers: { cookie: `${ADMIN_IMPERSONATION_COOKIE}=signed.jwt.token` },
      }),
    );
    const res = await middleware(req);
    expect(res.status).toBe(200); // not the 403 read-only block
  });
});
