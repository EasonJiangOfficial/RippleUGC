/**
 * HTTP boundary for PUT /api/community/roadmap/steps/reorder.
 *
 * `roadmap-reorder.test.ts` covers the ordering ALGORITHM; this covers the
 * things only the route owns — authz, the roadmapEnabled master toggle, the
 * request schema, and the exact status/body of each rejection. In particular a
 * stale payload must be a 409 the leader can act on, never a 500.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  requireOrgLeader: vi.fn(),
  reorderRoadmapSteps: vi.fn(),
  getRoadmapForLeader: vi.fn(),
}));

vi.mock("@/lib/community/auth", () => ({ requireOrgLeader: mocks.requireOrgLeader }));
vi.mock("@/lib/org/staff-nav-access", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/org/staff-nav-access")>()),
  // These suites cover roadmap CRUD, not the per-role staff gate (that has
  // its own tests in lib/org/__tests__). Their prisma mocks do not carry the
  // user/brandTeamMember reads the real guard makes. Same pattern as
  // app/api/community/team/__tests__/route.test.ts uses for refuseHiddenStaffNav.
  refuseHiddenStaffRoadmap: vi.fn().mockResolvedValue(null),
}));
vi.mock("@/lib/community/roadmap", () => ({
  reorderRoadmapSteps: mocks.reorderRoadmapSteps,
  getRoadmapForLeader: mocks.getRoadmapForLeader,
}));

import { PUT } from "@/app/api/community/roadmap/steps/reorder/route";

function req(body: unknown) {
  return new NextRequest("http://localhost/api/community/roadmap/steps/reorder", {
    method: "PUT",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireOrgLeader.mockResolvedValue({
    orgId: "org-1",
    roadmapEnabled: true,
    error: null,
  });
  mocks.reorderRoadmapSteps.mockResolvedValue({ ok: true, movedWeekStepIds: [] });
  mocks.getRoadmapForLeader.mockResolvedValue({
    steps: [
      { id: "b", week: 1, sortOrder: 0 },
      { id: "a", week: 1, sortOrder: 1 },
    ],
  });
});

describe("PUT .../steps/reorder — authorization", () => {
  it("passes through the leader guard's rejection and never reorders", async () => {
    mocks.requireOrgLeader.mockResolvedValue({
      orgId: null,
      roadmapEnabled: false,
      error: Response.json({ error: "Unauthorized" }, { status: 401 }),
    });

    const res = await PUT(req({ steps: [{ id: "a" }] }));

    expect(res.status).toBe(401);
    expect(mocks.reorderRoadmapSteps).not.toHaveBeenCalled();
  });

  it("404s when the org's Roadmap master toggle is OFF", async () => {
    mocks.requireOrgLeader.mockResolvedValue({
      orgId: "org-1",
      roadmapEnabled: false,
      error: null,
    });

    const res = await PUT(req({ steps: [{ id: "a" }] }));

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "roadmap_disabled" });
    expect(mocks.reorderRoadmapSteps).not.toHaveBeenCalled();
  });

  it("scopes the reorder to the ACTING org, never to an id from the body", async () => {
    await PUT(req({ steps: [{ id: "a" }, { id: "b" }] }));

    expect(mocks.reorderRoadmapSteps).toHaveBeenCalledWith("org-1", [
      { id: "a" },
      { id: "b" },
    ]);
  });
});

describe("PUT .../steps/reorder — request validation", () => {
  it("400s a malformed body", async () => {
    const res = await PUT(req({ nope: true }));
    expect(res.status).toBe(400);
    expect(mocks.reorderRoadmapSteps).not.toHaveBeenCalled();
  });

  it("400s an empty steps array", async () => {
    const res = await PUT(req({ steps: [] }));
    expect(res.status).toBe(400);
  });

  it("400s a week outside the accepted range", async () => {
    const res = await PUT(req({ steps: [{ id: "a", week: 0 }] }));
    expect(res.status).toBe(400);
    expect(mocks.reorderRoadmapSteps).not.toHaveBeenCalled();
  });

  // The cap is really a bound on transaction duration: each entry is its own
  // UPDATE inside ONE transaction, and a few thousand would exceed Prisma's
  // default 5s timeout and roll the whole reorder back.
  it("400s a payload beyond the 500-step cap rather than attempting the write", async () => {
    const steps = Array.from({ length: 501 }, (_, i) => ({ id: `s${i}` }));
    const res = await PUT(req({ steps }));
    expect(res.status).toBe(400);
    expect(mocks.reorderRoadmapSteps).not.toHaveBeenCalled();
  });

  it("accepts exactly 500", async () => {
    const steps = Array.from({ length: 500 }, (_, i) => ({ id: `s${i}` }));
    await PUT(req({ steps }));
    expect(mocks.reorderRoadmapSteps).toHaveBeenCalled();
  });
});

describe("PUT .../steps/reorder — outcomes", () => {
  it("200s with the roadmap's steps in their NEW canonical order", async () => {
    const res = await PUT(req({ steps: [{ id: "b" }, { id: "a" }] }));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      steps: [
        { id: "b", week: 1, sortOrder: 0 },
        { id: "a", week: 1, sortOrder: 1 },
      ],
    });
  });

  it("409s an incomplete order, echoing expected vs received", async () => {
    mocks.reorderRoadmapSteps.mockResolvedValue({
      ok: false,
      reason: "incomplete_order",
      expected: 3,
      received: 2,
    });

    const res = await PUT(req({ steps: [{ id: "a" }, { id: "b" }] }));

    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      code: "incomplete_order",
      expected: 3,
      received: 2,
    });
  });

  // A step deleted between the read and the write is a STALE payload, not a
  // server fault — the transaction rolled back and nothing changed. Surfacing
  // Prisma's P2025 as a 500 would tell the leader their roadmap is broken when
  // it merely moved underneath them.
  it("409s (NOT 500) when a step was deleted mid-reorder", async () => {
    mocks.reorderRoadmapSteps.mockResolvedValue({
      ok: false,
      reason: "stale_order",
      expected: 3,
      received: 3,
    });

    const res = await PUT(req({ steps: [{ id: "a" }, { id: "b" }, { id: "c" }] }));

    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.code).toBe("stale_order");
    expect(body.error).toMatch(/reload/i);
  });

  it("does not read back the roadmap when the reorder was rejected", async () => {
    mocks.reorderRoadmapSteps.mockResolvedValue({
      ok: false,
      reason: "incomplete_order",
      expected: 2,
      received: 1,
    });

    await PUT(req({ steps: [{ id: "a" }] }));

    expect(mocks.getRoadmapForLeader).not.toHaveBeenCalled();
  });
});
