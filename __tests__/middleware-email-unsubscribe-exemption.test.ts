/**
 * The one-click unsubscribe link in the daily video target emails
 * (app/api/email/unsubscribe/route.ts) reads no session: a signed token names
 * the one user it can switch off. So the edge must not turn it away for the
 * browser it happens to be opened in:
 *
 *   - a signed-in editor or VA (the editor/VA confinement 403s every /api/
 *     path it does not know), and
 *   - a browser holding a view-as cookie (the read-only wall 403s every
 *     non-GET /api/ request, and the confirm button is a POST).
 *
 * Whole path, GET + POST only: nothing deeper and no other verb inherits it.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockGetToken = vi.hoisted(() => vi.fn());
vi.mock("next-auth/jwt", () => ({
  getToken: (...args: unknown[]) => mockGetToken(...args),
}));

import { middleware } from "@/middleware";

const PATH = "/api/email/unsubscribe?t=abc.def";

function reqFor(path: string, method: string, cookie?: string): NextRequest {
  return new NextRequest(
    new Request(`https://app.test${path}`, { method, ...(cookie ? { headers: { cookie } } : {}) }),
  );
}

const EDITOR = { role: "CREATOR", teamMemberships: [{ role: "EDITOR", orgType: "BRAND" }] };
const VA = { role: "CREATOR", teamMemberships: [{ role: "VA", orgType: "BRAND" }] };

beforeEach(() => {
  vi.clearAllMocks();
  mockGetToken.mockResolvedValue(null);
});

describe("the unsubscribe link reaches its route", () => {
  for (const [who, token] of [["editor", EDITOR], ["VA", VA]] as const) {
    for (const method of ["GET", "POST"]) {
      it(`${method} for a signed-in ${who}`, async () => {
        mockGetToken.mockResolvedValue(token);
        const res = await middleware(reqFor(PATH, method));
        expect(res?.status).not.toBe(403);
        expect(res?.headers.get("location") ?? "").toBe("");
      });
    }
  }

  it("POST from a browser holding a view-as cookie", async () => {
    const res = await middleware(reqFor(PATH, "POST", "rc_impersonate=x"));
    expect(res?.status).not.toBe(403);
  });
});

describe("and nothing else moves", () => {
  it("other verbs and deeper paths stay confined for an editor", async () => {
    mockGetToken.mockResolvedValue(EDITOR);
    for (const [path, method] of [
      [PATH, "DELETE"],
      ["/api/email/unsubscribe/all", "POST"],
      ["/api/email/other", "GET"],
    ]) {
      expect((await middleware(reqFor(path, method)))?.status, `${method} ${path}`).toBe(403);
    }
  });

  it("other writes still hit the view-as wall", async () => {
    const res = await middleware(reqFor("/api/user/profile", "PATCH", "rc_impersonate=x"));
    expect(res?.status).toBe(403);
  });
});
