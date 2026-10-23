/**
 * Gate + payload tests for GET /api/admin/worker-status.
 *
 * The gate is exercised through the REAL `requireAdmin("page:stats")` (only
 * next-auth and prisma are mocked), because mocking `requireAdmin` itself
 * proves nothing about whether the route is actually gated.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const getServerSessionMock = vi.fn();
const findUniqueMock = vi.fn();
const readAllHeartbeatsMock = vi.fn();

vi.mock("next-auth", () => ({
  getServerSession: () => getServerSessionMock(),
}));
vi.mock("@/lib/auth", () => ({ authOptions: {} }));
vi.mock("@/lib/prisma", () => ({
  prisma: { user: { findUnique: (a: unknown) => findUniqueMock(a) } },
}));

vi.mock("@/lib/worker-heartbeat", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/worker-heartbeat")>();
  return { ...actual, readAllHeartbeats: () => readAllHeartbeatsMock() };
});

import { GET } from "@/app/api/admin/worker-status/route";
import { STALE_THRESHOLDS } from "@/lib/worker-heartbeat";

function req() {
  return new NextRequest("http://localhost/api/admin/worker-status");
}

beforeEach(() => {
  vi.clearAllMocks();
  readAllHeartbeatsMock.mockResolvedValue({ services: {}, workerStartedAt: null });
});

describe("GET /api/admin/worker-status — gate", () => {
  it("401s an unauthenticated caller and never reads heartbeats", async () => {
    getServerSessionMock.mockResolvedValue(null);
    const res = await GET(req());
    expect(res.status).toBe(401);
    expect(readAllHeartbeatsMock).not.toHaveBeenCalled();
  });

  it("403s a signed-in NON-admin holding no grants", async () => {
    getServerSessionMock.mockResolvedValue({
      user: { id: "u1", adminRole: "USER" },
    });
    findUniqueMock.mockResolvedValue({ adminRole: "USER", adminCapabilities: [] });
    const res = await GET(req());
    expect(res.status).toBe(403);
    expect(readAllHeartbeatsMock).not.toHaveBeenCalled();
  });

  it("403s a SCOPED admin who holds a different grant", async () => {
    getServerSessionMock.mockResolvedValue({
      user: { id: "u2", adminRole: "SCOPED" },
    });
    findUniqueMock.mockResolvedValue({
      adminRole: "SCOPED",
      adminCapabilities: ["page:system-health"],
    });
    const res = await GET(req());
    expect(res.status).toBe(403);
    expect(readAllHeartbeatsMock).not.toHaveBeenCalled();
  });

  it("403s when the scoped grant lookup throws (fails closed)", async () => {
    getServerSessionMock.mockResolvedValue({
      user: { id: "u3", adminRole: "SCOPED" },
    });
    findUniqueMock.mockRejectedValue(new Error("db down"));
    const res = await GET(req());
    expect(res.status).toBe(403);
  });

  it("200s a full admin", async () => {
    getServerSessionMock.mockResolvedValue({
      user: { id: "a1", adminRole: "ADMIN" },
    });
    const res = await GET(req());
    expect(res.status).toBe(200);
    expect(findUniqueMock).not.toHaveBeenCalled();
  });
});

describe("GET /api/admin/worker-status — payload", () => {
  beforeEach(() => {
    getServerSessionMock.mockResolvedValue({
      user: { id: "a1", adminRole: "ADMIN" },
    });
  });

  it("returns `known` so the UI can tell never-run from ran-and-did-nothing", async () => {
    const body = await (await GET(req())).json();
    expect(body.known).toEqual(Object.keys(STALE_THRESHOLDS));
    expect(body.known).toContain("clip-retention-sweep");
    // Nothing reported, so every known service is a never-run, not a zero.
    expect(Object.keys(body.services)).toHaveLength(0);
  });

  it("derives liveness from the newest heartbeat, not the boot stamp", async () => {
    readAllHeartbeatsMock.mockResolvedValue({
      services: {
        "posting-bot": {
          service: "posting-bot",
          status: "ok",
          lastRunAt: new Date(Date.now() - 2 * 60 * 1000).toISOString(),
          stale: false,
        },
      },
      workerStartedAt: new Date(Date.now() - 86_400_000).toISOString(),
    });
    const body = await (await GET(req())).json();
    expect(body.liveness.state).toBe("alive");
    expect(body.liveness.lastSeenService).toBe("posting-bot");
  });

  it("reports `never` when the boot stamp exists but nothing has ticked", async () => {
    readAllHeartbeatsMock.mockResolvedValue({
      services: {},
      workerStartedAt: new Date(Date.now() - 3600_000).toISOString(),
    });
    const body = await (await GET(req())).json();
    expect(body.liveness.state).toBe("never");
  });
});
