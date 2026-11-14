/**
 * SR-42: under a leader View-as (or preview role / student view) cookie, the
 * edge 403s the AI-connections DELETE before the route runs, so a viewer can
 * never revoke the viewed creator's Claude / ChatGPT connection. GET still
 * reaches the route, which reports `impersonating:true` and hides the card.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockGetToken = vi.hoisted(() => vi.fn());
vi.mock("next-auth/jwt", () => ({
  getToken: (...args: unknown[]) => mockGetToken(...args),
}));

import { middleware } from "@/middleware";

const req = (method: string, cookie: string) =>
  new NextRequest(new Request("https://app.test/api/user/mcp-connections/grant-1", { method, headers: { cookie } }));

beforeEach(() => {
  vi.clearAllMocks();
  mockGetToken.mockResolvedValue({ id: "u1", role: "CREATOR" });
});

describe("AI connections under a view-as cookie", () => {
  for (const cookie of ["rc_impersonate=x", "rc_preview_role=x", "rc_student_view=x"]) {
    it(`DELETE with ${cookie.split("=")[0]} → 403 at the edge`, async () => {
      expect((await middleware(req("DELETE", cookie)))?.status).toBe(403);
    });
  }
  it("GET is not walled (the route answers impersonating:true)", async () => {
    expect((await middleware(req("GET", "rc_impersonate=x")))?.status).not.toBe(403);
  });
});
