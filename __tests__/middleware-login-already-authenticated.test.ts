/**
 * Middleware — already-signed-in guard on /login and /login/brand.
 *
 * Owner request: "if I go to ripple login page and im already logged in can
 * it just redirect me to the app". A valid session visiting either login
 * surface should skip straight to exactly the same destination a fresh
 * sign-in would have sent it — resolveLoginRedirect (lib/account-home.ts) is
 * the ONE rule shared with app/login/page.tsx's post-credential redirect, so
 * these two can never drift apart.
 *
 * Also pins:
 *  - a signed-out visitor still sees the form (no redirect, 200 pass-through)
 *  - callbackUrl is honored, and an open-redirect payload falls back
 *  - VA / editor / brand landings are preserved
 *  - a callbackUrl pointing back at a login page does NOT create a redirect
 *    loop (recomputed without the callback instead)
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

describe("middleware — already-signed-in visit to /login", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("does NOT redirect a signed-out visitor — the form still renders", async () => {
    mockGetToken.mockResolvedValue(null);
    const res = await middleware(reqFor("/login"));
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBe(200);
  });

  it("does NOT redirect a signed-out visitor on /login/brand either", async () => {
    mockGetToken.mockResolvedValue(null);
    const res = await middleware(reqFor("/login/brand"));
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBe(200);
  });

  it("checks the creator offer before the /posts/create landing", async () => {
    mockGetToken.mockResolvedValue({ role: "CREATOR" });
    const res = await middleware(reqFor("/login"));
    expect(res.status).toBe(307);
    expect(new URL(res.headers.get("location")!).pathname).toBe("/auth/continue");
    expect(new URL(res.headers.get("location")!).searchParams.get("next")).toBe("/posts/create");
  });

  it("redirects a signed-in creator visiting /login/brand the same way", async () => {
    mockGetToken.mockResolvedValue({ role: "CREATOR" });
    const res = await middleware(reqFor("/login/brand"));
    expect(res.status).toBe(307);
    expect(new URL(res.headers.get("location")!).pathname).toBe("/auth/continue");
    expect(new URL(res.headers.get("location")!).searchParams.get("next")).toBe("/posts/create");
  });

  it("lands a signed-in VA on /va, not /posts/create", async () => {
    mockGetToken.mockResolvedValue({
      role: "CREATOR",
      teamMemberships: [{ role: "VA", orgType: "BRAND" }],
    });
    const res = await middleware(reqFor("/login"));
    expect(res.status).toBe(307);
    const location = res.headers.get("location") ?? "";
    expect(location).toContain("/va");
    expect(location).not.toContain("/posts/create");
  });

  it("ignores a deep-link callbackUrl for a signed-in VA (unconditional /va)", async () => {
    mockGetToken.mockResolvedValue({
      role: "CREATOR",
      teamMemberships: [{ role: "VA", orgType: "BRAND" }],
    });
    const res = await middleware(reqFor("/login?callbackUrl=/dashboard"));
    expect(res.headers.get("location") ?? "").toContain("/va");
  });

  it("lands a signed-in editor on /editor", async () => {
    mockGetToken.mockResolvedValue({
      role: "CREATOR",
      teamMemberships: [{ role: "EDITOR", orgType: "BRAND" }],
    });
    const res = await middleware(reqFor("/login"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location") ?? "").toContain("/editor");
  });

  it("lands a signed-in BRAND account on /brand/dashboard", async () => {
    mockGetToken.mockResolvedValue({ role: "BRAND", orgType: "BRAND" });
    const res = await middleware(reqFor("/login"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location") ?? "").toContain("/brand/dashboard");
  });

  it("lands a signed-in COMMUNITY-org BRAND account on /community/dashboard", async () => {
    mockGetToken.mockResolvedValue({ role: "BRAND", orgType: "COMMUNITY" });
    const res = await middleware(reqFor("/login/brand"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location") ?? "").toContain(
      "/community/dashboard",
    );
  });

  it("honors a validated internal callbackUrl for a signed-in creator", async () => {
    mockGetToken.mockResolvedValue({ role: "CREATOR" });
    const res = await middleware(reqFor("/login?callbackUrl=%2Fsettings"));
    expect(res.status).toBe(307);
    expect(new URL(res.headers.get("location")!).pathname).toBe("/auth/continue");
    expect(new URL(res.headers.get("location")!).searchParams.get("next")).toBe("/settings");
  });

  it("falls back an open-redirect callbackUrl payload instead of honoring it", async () => {
    mockGetToken.mockResolvedValue({ role: "CREATOR" });
    const res = await middleware(
      reqFor("/login?callbackUrl=https%3A%2F%2Fevil.com"),
    );
    expect(res.status).toBe(307);
    const location = res.headers.get("location") ?? "";
    expect(location).not.toContain("evil.com");
    expect(new URL(location).pathname).toBe("/auth/continue");
    expect(new URL(location).searchParams.get("next")).toBe("/posts/create");
  });

  it("does not loop when callbackUrl points back at /login — recomputes without it", async () => {
    mockGetToken.mockResolvedValue({ role: "CREATOR" });
    const res = await middleware(reqFor("/login?callbackUrl=%2Flogin"));
    expect(res.status).toBe(307);
    const location = res.headers.get("location") ?? "";
    expect(location).not.toContain("/login");
    expect(new URL(location).pathname).toBe("/auth/continue");
    expect(new URL(location).searchParams.get("next")).toBe("/posts/create");
  });

  it("does not loop when callbackUrl points at /login/brand either", async () => {
    mockGetToken.mockResolvedValue({ role: "CREATOR" });
    const res = await middleware(
      reqFor("/login?callbackUrl=%2Flogin%2Fbrand"),
    );
    expect(res.status).toBe(307);
    const location = res.headers.get("location") ?? "";
    expect(location).not.toContain("/login/brand");
    expect(new URL(location).pathname).toBe("/auth/continue");
    expect(new URL(location).searchParams.get("next")).toBe("/posts/create");
  });

  it("does not fire on a POST to /login (credential-flow interference guard)", async () => {
    mockGetToken.mockResolvedValue({ role: "CREATOR" });
    const req = new NextRequest(
      new Request("https://app.test/login", { method: "POST" }),
    );
    const res = await middleware(req);
    // No redirect: this guard is GET-only, matching the two login pages.
    expect(res.headers.get("location")).toBeNull();
  });
});

it("routes an existing creator community callback through the server offer check", async () => {
  mockGetToken.mockResolvedValue({role:"CREATOR"});
  const response=await middleware(reqFor("/login?callbackUrl=%2Fcommunity-view%2Fcatalyst"));
  const destination=new URL(response.headers.get("location")!);
  expect(destination.pathname).toBe("/auth/continue");
  expect(destination.searchParams.get("next")).toBe("/community-view/catalyst");
});

it("lets a creator reach continuation without creating a redirect loop",async()=>{
  mockGetToken.mockResolvedValue({role:"CREATOR"});
  const response=await middleware(reqFor("/auth/continue?next=%2Fcommunity-view%2Fcatalyst"));
  expect(response.headers.get("location")).toBeNull();
});
it.each([["EDITOR","/editor"],["VA","/va"]])("keeps Google-returning %s staff on their workspace",async(role,destination)=>{
  mockGetToken.mockResolvedValue({role:"CREATOR",teamMemberships:[{role,orgType:"BRAND"}]});
  const response=await middleware(reqFor("/auth/continue?next=%2Fcommunity-view%2Fcatalyst"));
  expect(new URL(response.headers.get("location")!).pathname).toBe(destination);
});
