/**
 * Admin escalation list + decide routes.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const adminAuthMock = vi.hoisted(() => ({ requireAdmin: vi.fn() }));
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...a: unknown[]) => adminAuthMock.requireAdmin(...a),
}));

const queueMock = vi.hoisted(() => ({
  listAdminEditEscalations: vi.fn(),
  decideAdminEditEscalation: vi.fn(),
}));
vi.mock("@/lib/editor/admin-queue", () => ({
  listAdminEditEscalations: (...a: unknown[]) =>
    queueMock.listAdminEditEscalations(...a),
  decideAdminEditEscalation: (...a: unknown[]) =>
    queueMock.decideAdminEditEscalation(...a),
}));

import { GET } from "../route";
import { POST } from "../[id]/route";

beforeEach(() => {
  vi.clearAllMocks();
  adminAuthMock.requireAdmin.mockResolvedValue({ userId: "admin-1", error: null });
  queueMock.listAdminEditEscalations.mockResolvedValue({
    escalations: [],
    openCount: 0,
  });
  queueMock.decideAdminEditEscalation.mockResolvedValue({
    ok: true,
    decision: "keep",
    editRequestId: "er_1",
  });
});

describe("GET /api/admin/edit-request-escalations", () => {
  it("defaults to open-only", async () => {
    const res = await GET(
      new NextRequest("http://localhost/api/admin/edit-request-escalations"),
    );
    expect(res.status).toBe(200);
    expect(queueMock.listAdminEditEscalations).toHaveBeenCalledWith({
      openOnly: true,
    });
  });

  it("open=0 returns history", async () => {
    await GET(
      new NextRequest("http://localhost/api/admin/edit-request-escalations?open=0"),
    );
    expect(queueMock.listAdminEditEscalations).toHaveBeenCalledWith({
      openOnly: false,
    });
  });
});

describe("POST /api/admin/edit-request-escalations/[id]", () => {
  it("passes keep to the domain decide", async () => {
    const res = await POST(
      new NextRequest("http://localhost/api/admin/edit-request-escalations/iss_1", {
        method: "POST",
        body: JSON.stringify({ decision: "keep" }),
        headers: { "Content-Type": "application/json" },
      }),
      { params: Promise.resolve({ id: "iss_1" }) },
    );
    expect(res.status).toBe(200);
    expect(queueMock.decideAdminEditEscalation).toHaveBeenCalledWith({
      issueId: "iss_1",
      decision: "keep",
      adminUserId: "admin-1",
    });
  });

  it("400s a garbage decision", async () => {
    const res = await POST(
      new NextRequest("http://localhost/api/admin/edit-request-escalations/iss_1", {
        method: "POST",
        body: JSON.stringify({ decision: "explode" }),
        headers: { "Content-Type": "application/json" },
      }),
      { params: Promise.resolve({ id: "iss_1" }) },
    );
    expect(res.status).toBe(400);
    expect(queueMock.decideAdminEditEscalation).not.toHaveBeenCalled();
  });
});
