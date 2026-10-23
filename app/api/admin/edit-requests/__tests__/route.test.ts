/**
 * GET /api/admin/edit-requests — admin-gated job queue.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const adminAuthMock = vi.hoisted(() => ({ requireAdmin: vi.fn() }));
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...a: unknown[]) => adminAuthMock.requireAdmin(...a),
}));

const queueMock = vi.hoisted(() => ({ listAdminEditJobs: vi.fn() }));
vi.mock("@/lib/editor/admin-queue", () => ({
  listAdminEditJobs: (...a: unknown[]) => queueMock.listAdminEditJobs(...a),
}));

import { GET } from "../route";

beforeEach(() => {
  vi.clearAllMocks();
  adminAuthMock.requireAdmin.mockResolvedValue({ userId: "admin-1", error: null });
  queueMock.listAdminEditJobs.mockResolvedValue({ jobs: [], total: 0 });
});

describe("GET /api/admin/edit-requests", () => {
  it("401s when requireAdmin refuses", async () => {
    const { NextResponse } = await import("next/server");
    adminAuthMock.requireAdmin.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });
    const res = await GET(new NextRequest("http://localhost/api/admin/edit-requests"));
    expect(res.status).toBe(401);
    expect(queueMock.listAdminEditJobs).not.toHaveBeenCalled();
  });

  it("forwards the status filter to the domain list", async () => {
    const res = await GET(
      new NextRequest("http://localhost/api/admin/edit-requests?status=CLAIMED"),
    );
    expect(res.status).toBe(200);
    expect(queueMock.listAdminEditJobs).toHaveBeenCalledWith({ status: "CLAIMED" });
  });
});
