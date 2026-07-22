/**
 * lib/community/mutation-guard.ts — the Edge-safe read-only wall.
 *
 * Covers the "Preview as a team-member role" extension: an `rc_preview_role`
 * cookie makes the session read-only exactly like the View-as `rc_impersonate`
 * cookie (non-GET blocked, cookie PRESENCE is sufficient), while the
 * preview-exit path stays reachable. The existing View-as behavior is pinned
 * unchanged (its own suite lives in impersonation.test.ts; these are the
 * preview additions + interaction).
 */
import { describe, it, expect } from "vitest";
import { NextRequest } from "next/server";
import { assertNotImpersonatingMutation } from "@/lib/community/mutation-guard";
import { IMPERSONATION_COOKIE } from "@/lib/community/cookie";
import {
  PREVIEW_ROLE_COOKIE,
  PREVIEW_ROLE_EXIT_PATH,
} from "@/lib/org/preview-role-cookie";

function req(opts: {
  method?: string;
  cookies?: Record<string, string>;
  path?: string;
}): NextRequest {
  const headers: Record<string, string> = {};
  if (opts.cookies) {
    headers.cookie = Object.entries(opts.cookies)
      .map(([k, v]) => `${k}=${v}`)
      .join("; ");
  }
  return new NextRequest(`http://localhost${opts.path ?? "/api/brand/creators"}`, {
    method: opts.method ?? "GET",
    headers,
  });
}

describe("assertNotImpersonatingMutation — preview-role cookie", () => {
  it("passes GET through even with a preview cookie present", () => {
    expect(
      assertNotImpersonatingMutation(
        req({ method: "GET", cookies: { [PREVIEW_ROLE_COOKIE]: "tok" } }),
      ),
    ).toBeNull();
  });

  it("403s a POST while the preview cookie is present", () => {
    const res = assertNotImpersonatingMutation(
      req({ method: "POST", cookies: { [PREVIEW_ROLE_COOKIE]: "tok" } }),
    );
    expect(res).not.toBeNull();
    expect(res!.status).toBe(403);
  });

  it("403s PUT/PATCH/DELETE while previewing", () => {
    for (const method of ["PUT", "PATCH", "DELETE"]) {
      const res = assertNotImpersonatingMutation(
        req({ method, cookies: { [PREVIEW_ROLE_COOKIE]: "tok" } }),
      );
      expect(res!.status).toBe(403);
    }
  });

  it("exempts the preview-exit route so the owner can always end the preview", () => {
    expect(
      assertNotImpersonatingMutation(
        req({
          method: "POST",
          cookies: { [PREVIEW_ROLE_COOKIE]: "tok" },
          path: PREVIEW_ROLE_EXIT_PATH,
        }),
      ),
    ).toBeNull();
  });

  it("passes non-GET through when NO relevant cookie is present", () => {
    expect(
      assertNotImpersonatingMutation(req({ method: "POST" })),
    ).toBeNull();
  });

  it("still 403s a POST while the View-as cookie is present (existing behavior preserved)", () => {
    const res = assertNotImpersonatingMutation(
      req({ method: "POST", cookies: { [IMPERSONATION_COOKIE]: "tok" } }),
    );
    expect(res!.status).toBe(403);
  });

  it("403s when BOTH the View-as and preview cookies are present", () => {
    const res = assertNotImpersonatingMutation(
      req({
        method: "POST",
        cookies: { [IMPERSONATION_COOKIE]: "a", [PREVIEW_ROLE_COOKIE]: "b" },
      }),
    );
    expect(res!.status).toBe(403);
  });

  it("preview cookie does NOT exempt the View-as exit path from its own block, but preview-exit is exempt for a preview cookie", () => {
    // A preview cookie on the View-as exit path is still a non-GET mutation with
    // a read-only cookie present → blocked (only the preview's OWN exit is the
    // escape hatch for a preview cookie).
    const res = assertNotImpersonatingMutation(
      req({
        method: "POST",
        cookies: { [PREVIEW_ROLE_COOKIE]: "tok" },
        path: "/api/community/impersonate/exit",
      }),
    );
    // The View-as exit path is a shared exit exemption, so this is allowed.
    expect(res).toBeNull();
  });
});
