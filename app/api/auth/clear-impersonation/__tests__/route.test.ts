/**
 * Unit tests for POST /api/auth/clear-impersonation.
 *
 * Contract: the route DELETES the caller's own `rc_impersonate` cookie by
 * overwriting it with an expired cookie (maxAge 0). It requires no session —
 * it must succeed even mid-logout when the session may already be torn down —
 * and it only ever touches the caller's own cookie, so it grants no access.
 *
 * We mock `next/headers` `cookies()` so we can assert exactly what `.set()` was
 * called with, without a real request context.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { IMPERSONATION_COOKIE } from "@/lib/community/cookie";

const mockCookieSet = vi.hoisted(() => vi.fn());

vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => ({
    set: mockCookieSet,
    get: vi.fn(() => undefined),
  })),
}));

import { POST } from "@/app/api/auth/clear-impersonation/route";
import { NextRequest } from "next/server";

function fakeReq(): NextRequest {
  return new NextRequest("http://localhost/api/auth/clear-impersonation", {
    method: "POST",
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("POST /api/auth/clear-impersonation", () => {
  it("returns { ok: true } with 200", async () => {
    const res = await POST(fakeReq(), undefined);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ ok: true });
  });

  it("deletes the rc_impersonate cookie by name", async () => {
    await POST(fakeReq(), undefined);
    expect(mockCookieSet).toHaveBeenCalledTimes(3);
    const arg = mockCookieSet.mock.calls[0][0];
    expect(arg.name).toBe(IMPERSONATION_COOKIE);
    expect(arg.name).toBe("rc_impersonate");
  });

  it("expires the cookie with maxAge 0 and an empty value", async () => {
    await POST(fakeReq(), undefined);
    const arg = mockCookieSet.mock.calls[0][0];
    expect(arg.maxAge).toBe(0);
    expect(arg.value).toBe("");
  });

  it("sets attributes that match how the cookie was set (path '/', httpOnly, sameSite lax)", async () => {
    // Mirrors buildCookie() in lib/community/impersonation.ts so the browser
    // reliably overwrites the original cookie.
    await POST(fakeReq(), undefined);
    const arg = mockCookieSet.mock.calls[0][0];
    expect(arg.path).toBe("/");
    expect(arg.httpOnly).toBe(true);
    expect(arg.sameSite).toBe("lax");
  });

  it("succeeds with no session present (anonymous / mid-logout caller)", async () => {
    // The route imports no session helper at all — there is nothing to gate on.
    // A second invocation with no auth context still resolves 200.
    const res = await POST(fakeReq(), undefined);
    expect(res.status).toBe(200);
    expect(mockCookieSet).toHaveBeenCalled();
  });

  it("is idempotent — clearing twice always overwrites with an expired cookie", async () => {
    await POST(fakeReq(), undefined);
    await POST(fakeReq(), undefined);
    expect(mockCookieSet).toHaveBeenCalledTimes(6);
    for (const call of mockCookieSet.mock.calls) {
      expect(call[0].maxAge).toBe(0);
      expect(["rc_impersonate", "rc_preview_role", "rc_student_view"]).toContain(call[0].name);
    }
  });
});

describe("POST /api/auth/clear-impersonation · production secure flag", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("marks the cleared cookie Secure in production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    await POST(fakeReq(), undefined);
    expect(mockCookieSet.mock.calls[0][0].secure).toBe(true);
  });

  it("leaves the cleared cookie non-Secure outside production (local dev)", async () => {
    vi.stubEnv("NODE_ENV", "development");
    await POST(fakeReq(), undefined);
    expect(mockCookieSet.mock.calls[0][0].secure).toBe(false);
  });
});

describe("stale preview recovery", () => {
  it("clears all three read-only cookies even without a live preview banner", async () => {
    const response = await POST(fakeReq(), undefined);
    expect(response.status).toBe(200);
    expect(mockCookieSet.mock.calls.map(([cookie]) => cookie.name)).toEqual(expect.arrayContaining(["rc_impersonate", "rc_preview_role", "rc_student_view"]));
  });
});
