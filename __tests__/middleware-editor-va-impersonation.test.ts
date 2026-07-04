/**
 * Middleware admin act-as exemptions for /editor and /va surfaces.
 *
 * An admin's JWT lacks EDITOR/VA team-membership claims, so the coarse
 * middleware gates would eject them off those surfaces while impersonating
 * editor/VA targets. The admin_impersonation cookie must exempt those guards
 * (Edge-safe presence check only — full trust chain runs server-side).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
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

describe("middleware — editor/VA admin act-as exemptions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetToken.mockResolvedValue({
      role: "CREATOR",
      adminRole: "ADMIN",
      teamMemberships: [],
    });
  });

  it("lets an admin through /editor while an admin act-as session is live", async () => {
    const res = await middleware(
      reqFor("/editor", `${ADMIN_IMPERSONATION_COOKIE}=signed.jwt.token`),
    );
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBe(200);
  });

  it("lets an admin through /api/editor while an admin act-as session is live", async () => {
    const res = await middleware(
      reqFor(
        "/api/editor/planner",
        `${ADMIN_IMPERSONATION_COOKIE}=signed.jwt.token`,
      ),
    );
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBe(200);
  });

  it("still redirects a non-VA without the admin act-as cookie away from /va", async () => {
    const res = await middleware(reqFor("/va"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location") ?? "").toContain("/dashboard");
  });

  it("lets an admin through /va while an admin act-as session is live", async () => {
    const res = await middleware(
      reqFor("/va", `${ADMIN_IMPERSONATION_COOKIE}=signed.jwt.token`),
    );
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBe(200);
  });

  it("lets an admin through /api/va while an admin act-as session is live", async () => {
    const res = await middleware(
      reqFor(
        "/api/va/creators",
        `${ADMIN_IMPERSONATION_COOKIE}=signed.jwt.token`,
      ),
    );
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBe(200);
  });
});
