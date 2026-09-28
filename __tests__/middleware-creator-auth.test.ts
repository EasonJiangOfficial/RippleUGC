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
import { describe, it, expect, vi, beforeEach, beforeAll } from "vitest";
import { NextRequest } from "next/server";
import { IMPERSONATION_COOKIE } from "@/lib/community/cookie";

process.env.NEXTAUTH_SECRET = "test-secret-for-middleware-creator-auth-tests";

import {
  ADMIN_IMPERSONATION_COOKIE,
  signAdminImpersonationToken,
} from "@/lib/admin/impersonation-cookie";

const mockGetToken = vi.hoisted(() => vi.fn());

vi.mock("next-auth/jwt", () => ({
  getToken: (...args: unknown[]) => mockGetToken(...args),
}));

import { middleware } from "@/middleware";

/**
 * A GENUINE admin act-as cookie value. Middleware verifies the signature +
 * audience (the C1 fix), so a placeholder string no longer exempts anything —
 * see __tests__/middleware-admin-impersonation-forgery.test.ts.
 */
let SIGNED = "";

beforeAll(async () => {
  SIGNED = await signAdminImpersonationToken({
    sessionId: "audit-row-1",
    adminId: "admin-1",
    targetUserId: "target-1",
  });
});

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
    mockGetToken.mockResolvedValue({
      id: "admin-1",
      role: "BRAND",
      adminRole: "ADMIN",
    });
    const res = await middleware(
      reqFor("/dashboard", `${ADMIN_IMPERSONATION_COOKIE}=${SIGNED}`),
    );
    // A VERIFIED admin_impersonation cookie exempts the BRAND guard the same
    // way the community View-as cookie does. Middleware proves only that the
    // token is ours (signature + audience); the rest of the trust chain
    // (adminId binding, DB admin re-check, live audit row) runs server-side.
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBe(200);
  });

  it("does NOT let the admin act-as cookie trigger the community read-only non-GET block", async () => {
    mockGetToken.mockResolvedValue({
      id: "admin-1",
      role: "CREATOR",
      adminRole: "ADMIN",
    });
    // A mutation with ONLY the admin act-as cookie present must pass the
    // community mutation guard (mutations are allowed during admin act-as —
    // the two impersonation systems must not interfere).
    const req = new NextRequest(
      new Request("https://app.test/api/posts", {
        method: "POST",
        headers: { cookie: `${ADMIN_IMPERSONATION_COOKIE}=${SIGNED}` },
      }),
    );
    const res = await middleware(req);
    expect(res.status).toBe(200); // not the 403 read-only block
  });
});


describe("middleware — editor + VA route auth under admin act-as", () => {
  it("lets a non-editor through /editor while an admin act-as cookie is present", async () => {
    mockGetToken.mockResolvedValue({
      id: "admin-1",
      role: "CREATOR",
      adminRole: "ADMIN",
    });
    const res = await middleware(
      reqFor("/editor", `${ADMIN_IMPERSONATION_COOKIE}=${SIGNED}`),
    );
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBe(200);
  });

  it("lets a non-VA through /va while an admin act-as cookie is present", async () => {
    mockGetToken.mockResolvedValue({
      id: "admin-1",
      role: "CREATOR",
      adminRole: "ADMIN",
    });
    const res = await middleware(
      reqFor("/va", `${ADMIN_IMPERSONATION_COOKIE}=${SIGNED}`),
    );
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBe(200);
  });

  it("still redirects a non-editor away from /editor without the act-as cookie", async () => {
    mockGetToken.mockResolvedValue({ role: "CREATOR" });
    const res = await middleware(reqFor("/editor"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location") ?? "").toContain("/dashboard");
  });

  it("still bounces an editor away from /dashboard to /editor without act-as", async () => {
    mockGetToken.mockResolvedValue({
      role: "CREATOR",
      teamMemberships: [{ role: "EDITOR", orgType: "BRAND" }],
    });
    const res = await middleware(reqFor("/dashboard"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location") ?? "").toContain("/editor");
  });

  it("DOES bounce an editor off creator pages, act-as cookie or not", async () => {
    // ⛳ MOVED TO THE NEW RULING (security, 2026-09-06), NOT WEAKENED. This
    // asserted that an EDITOR session holding a signed act-as cookie stayed on
    // the creator surface — which is the escalation itself: the session is the
    // editor's, not an admin's, and a signed cookie says nothing about who is
    // holding it (a revoked session's surviving copy, or a demoted admin's).
    // A verified claim now exempts only the live full-admin session it names.
    mockGetToken.mockResolvedValue({
      role: "CREATOR",
      teamMemberships: [{ role: "EDITOR", orgType: "BRAND" }],
    });
    const res = await middleware(
      reqFor("/dashboard", `${ADMIN_IMPERSONATION_COOKIE}=${SIGNED}`),
    );
    expect(res.status).toBe(307);
    expect(res.headers.get("location") ?? "").toContain("/editor");
  });
});

describe("middleware — /inspiration deep link survives sign-in", () => {
  beforeEach(() => vi.clearAllMocks());

  it("an anonymous /inspiration?video=<id> bounces to /login carrying the full relative deep link", async () => {
    mockGetToken.mockResolvedValue(null);
    const res = await middleware(reqFor("/inspiration?video=tv1"));
    expect(res.status).toBe(307);
    const location = new URL(res.headers.get("location") ?? "");
    expect(location.pathname).toBe("/login");
    expect(location.searchParams.get("callbackUrl")).toBe("/inspiration?video=tv1");
  });

  it("a signed-in BRAND user is NOT ejected from /inspiration (only the no-token case is new)", async () => {
    mockGetToken.mockResolvedValue({ role: "BRAND" });
    const res = await middleware(reqFor("/inspiration?video=tv1"));
    expect(res.headers.get("location") ?? "").not.toContain("/login");
    expect(res.headers.get("location") ?? "").not.toContain("/brand/dashboard");
  });
});
