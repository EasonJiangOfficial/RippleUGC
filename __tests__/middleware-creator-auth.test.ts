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
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockGetToken = vi.hoisted(() => vi.fn());

vi.mock("next-auth/jwt", () => ({
  getToken: (...args: unknown[]) => mockGetToken(...args),
}));

import { middleware } from "@/middleware";

function reqFor(path: string): NextRequest {
  return new NextRequest(new Request(`https://app.test${path}`));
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
});
