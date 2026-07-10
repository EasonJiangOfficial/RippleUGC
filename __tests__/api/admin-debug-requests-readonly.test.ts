/**
 * #181 — debug-requests route is GET-only (archive is read-only).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireAdmin = vi.hoisted(() => vi.fn());
const mockPrisma = vi.hoisted(() => ({
  debugRequest: {
    findMany: vi.fn(),
    count: vi.fn(),
  },
}));

vi.mock("@/lib/admin-auth", () => ({ requireAdmin: mockRequireAdmin }));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import * as route from "@/app/api/admin/debug-requests/route";

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireAdmin.mockResolvedValue({ error: null });
  mockPrisma.debugRequest.findMany.mockResolvedValue([]);
  mockPrisma.debugRequest.count.mockResolvedValue(0);
});

describe("GET /api/admin/debug-requests", () => {
  it("returns paginated archive data", async () => {
    const req = new NextRequest("http://localhost/api/admin/debug-requests?page=1");
    const res = await route.GET(req);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toHaveProperty("requests");
    expect(body).toHaveProperty("summary");
  });

  it("rejects unauthenticated callers", async () => {
    mockRequireAdmin.mockResolvedValueOnce({
      error: new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401 }),
    });
    const res = await route.GET(new NextRequest("http://localhost/api/admin/debug-requests"));
    expect(res.status).toBe(401);
  });
});

describe("PATCH removed (#181)", () => {
  it("route module does not export PATCH", () => {
    expect("PATCH" in route).toBe(false);
  });
});
