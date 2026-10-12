/**
 * Edge regression for the client plan gate (2026-10-12).
 *
 * TrialGate stops fetching /api/user/plan for confined staff BECAUSE the edge
 * 403s them. If the edge ever opens that route, the client guard is dead
 * weight; if the client guard is ever removed, this 403 is what it was
 * protecting. Pin the 403 so the two stay in step.
 */
import { describe, it, expect, vi } from "vitest";
import { NextRequest } from "next/server";

const mockGetToken = vi.hoisted(() => vi.fn());
vi.mock("next-auth/jwt", () => ({
  getToken: (...args: unknown[]) => mockGetToken(...args),
}));

import { middleware } from "@/middleware";

const get = (path: string) =>
  new NextRequest(new Request(`https://app.test${path}`, { method: "GET" }));

describe("GET /api/user/plan — confined staff stay 403 at the edge", () => {
  it.each([
    ["EDITOR", [{ role: "EDITOR", orgType: "BRAND" }]],
    ["VA", [{ role: "VA", orgType: "BRAND" }]],
  ])("confined %s (no creator opt-in) is 403", async (_label, teamMemberships) => {
    mockGetToken.mockResolvedValue({ role: "CREATOR", teamMemberships });
    const res = await middleware(get("/api/user/plan"));
    expect(res.status).toBe(403);
  });
});
