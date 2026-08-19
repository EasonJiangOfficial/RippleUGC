/**
 * roadmapEnabled master toggle (Settings → Features) — leader route gate.
 *
 * Covers EVERY leader Roadmap route that reads requireOrgLeader() and must
 * 403/404 with { error: "roadmap_disabled" } when the org's roadmapEnabled
 * is false: GET/PUT /api/community/roadmap, PUT weeks, GET progress, GET
 * overview, POST steps, PATCH/DELETE steps/[id]. (POST
 * steps/[id]/check — the MEMBER-facing route — is covered separately in its
 * own __tests__/route.test.ts; it doesn't use requireOrgLeader.)
 *
 * These route files had NO dedicated test coverage before this change (only
 * lib/community/__tests__/roadmap-day-range-routes.test.ts and
 * roadmap-module-step.test.ts exercise the steps POST/PATCH routes, and only
 * for validation/persistence behavior) — this file is scoped to the
 * roadmapEnabled gate only; broader route-level coverage for
 * route.ts/weeks/progress/overview is a pre-existing gap out of scope here.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const { requireLeaderMock, prismaMock } = vi.hoisted(() => ({
  requireLeaderMock: vi.fn(),
  prismaMock: {
    roadmap: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    roadmapStep: { findFirst: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn(), findMany: vi.fn() },
    roadmapWeek: { findMany: vi.fn(), upsert: vi.fn() },
    roadmapStepProgress: { findMany: vi.fn(), updateMany: vi.fn() },
    brandMembership: { findMany: vi.fn() },
    // PATCH steps/[id] bundles the scalar update (+ reminder-clear + field
    // reconcile, when present) into ONE $transaction (fix round 1: all-or-
    // nothing). No test here sends `fields`, so this just runs the array through.
    $transaction: vi.fn((arr: unknown[]) => Promise.all(arr)),
  },
}));
vi.mock("@/lib/community/auth", () => ({ requireOrgLeader: requireLeaderMock }));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/org/staff-nav-access", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/org/staff-nav-access")>()),
  // These suites cover roadmap CRUD, not the per-role staff gate (that has
  // its own tests in lib/org/__tests__). Their prisma mocks do not carry the
  // user/brandTeamMember reads the real guard makes. Same pattern as
  // app/api/community/team/__tests__/route.test.ts uses for refuseHiddenStaffNav.
  refuseHiddenStaffRoadmap: vi.fn().mockResolvedValue(null),
}));
vi.mock("@/lib/community/courses", () => ({
  findOwnedLesson: vi.fn(),
  findOwnedModule: vi.fn(),
}));

import { GET as getRoadmap, PUT as putRoadmap } from "@/app/api/community/roadmap/route";
import { PUT as putWeeks } from "@/app/api/community/roadmap/weeks/route";
import { GET as getProgress } from "@/app/api/community/roadmap/progress/route";
import { GET as getOverview } from "@/app/api/community/roadmap/overview/route";
import { POST as postSteps } from "@/app/api/community/roadmap/steps/route";
import {
  PATCH as patchStep,
  DELETE as deleteStep,
} from "@/app/api/community/roadmap/steps/[id]/route";

function jsonReq(url: string, body?: unknown, method = "POST"): NextRequest {
  return new NextRequest(`http://localhost${url}`, {
    method,
    ...(body !== undefined
      ? { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } }
      : {}),
  });
}

const stepParams = { params: Promise.resolve({ id: "step-1" }) };

function seedLeader(roadmapEnabled: boolean) {
  requireLeaderMock.mockResolvedValue({
    userId: "leader-1",
    orgId: "comm-1",
    orgName: "Comm",
    orgType: "COMMUNITY",
    teamRole: "OWNER",
    roadmapEnabled,
    error: null,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.roadmap.findUnique.mockResolvedValue({ id: "rm-1", brandId: "comm-1", title: "R", published: true });
  prismaMock.roadmap.create.mockResolvedValue({ id: "rm-1", brandId: "comm-1", title: "R", published: false });
  prismaMock.roadmapStep.findMany.mockResolvedValue([]);
  prismaMock.roadmapWeek.findMany.mockResolvedValue([]);
  prismaMock.brandMembership.findMany.mockResolvedValue([]);
  prismaMock.roadmapStep.findFirst.mockResolvedValue({ id: "step-1", dueDayOffset: 2, startDayOffset: null });
  prismaMock.roadmapStep.update.mockResolvedValue({ id: "step-1" });
  prismaMock.roadmapStep.delete.mockResolvedValue({ id: "step-1" });
  prismaMock.roadmapStepProgress.updateMany.mockResolvedValue({ count: 0 });
  prismaMock.roadmapStepProgress.findMany.mockResolvedValue([]);
});

describe("roadmapEnabled gate — GET/PUT /api/community/roadmap", () => {
  it("GET 404s with roadmap_disabled when off, never touching roadmap data", async () => {
    seedLeader(false);
    const res = await getRoadmap();
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "roadmap_disabled" });
    expect(prismaMock.roadmap.findUnique).not.toHaveBeenCalled();
  });

  it("GET 200s when on", async () => {
    seedLeader(true);
    const res = await getRoadmap();
    expect(res.status).toBe(200);
  });

  it("PUT 404s with roadmap_disabled when off, never writes", async () => {
    seedLeader(false);
    const res = await putRoadmap(jsonReq("/api/community/roadmap", { published: true }, "PUT"));
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "roadmap_disabled" });
    expect(prismaMock.roadmap.update).not.toHaveBeenCalled();
  });

  it("PUT 200s when on", async () => {
    seedLeader(true);
    prismaMock.roadmap.update.mockResolvedValue({ id: "rm-1", brandId: "comm-1", title: "R", published: true });
    const res = await putRoadmap(jsonReq("/api/community/roadmap", { published: true }, "PUT"));
    expect(res.status).toBe(200);
  });
});

describe("roadmapEnabled gate — PUT /api/community/roadmap/weeks", () => {
  it("404s with roadmap_disabled when off, never writes", async () => {
    seedLeader(false);
    const res = await putWeeks(
      jsonReq("/api/community/roadmap/weeks", { weekNumber: 1, title: "Week 1" }, "PUT"),
    );
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "roadmap_disabled" });
    expect(prismaMock.roadmapWeek.upsert).not.toHaveBeenCalled();
  });

  it("200s when on", async () => {
    seedLeader(true);
    const res = await putWeeks(
      jsonReq("/api/community/roadmap/weeks", { weekNumber: 1, title: "Week 1" }, "PUT"),
    );
    expect(res.status).toBe(200);
  });
});

describe("roadmapEnabled gate — GET /api/community/roadmap/progress", () => {
  it("404s with roadmap_disabled when off", async () => {
    seedLeader(false);
    const res = await getProgress();
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "roadmap_disabled" });
    expect(prismaMock.roadmapStep.findMany).not.toHaveBeenCalled();
  });

  it("200s when on", async () => {
    seedLeader(true);
    const res = await getProgress();
    expect(res.status).toBe(200);
  });
});

describe("roadmapEnabled gate — GET /api/community/roadmap/overview", () => {
  it("404s with roadmap_disabled when off — lands in CommunityRoadmapOverview's existing non-ok→null self-hide path", async () => {
    seedLeader(false);
    const res = await getOverview();
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "roadmap_disabled" });
  });

  it("200s with { overview: null } when on but no published roadmap (unaffected by this gate)", async () => {
    seedLeader(true);
    prismaMock.roadmap.findUnique.mockResolvedValue(null);
    const res = await getOverview();
    expect(res.status).toBe(200);
    expect((await res.json()).overview).toBeNull();
  });
});

describe("roadmapEnabled gate — POST /api/community/roadmap/steps", () => {
  it("404s with roadmap_disabled when off, never creates a step", async () => {
    seedLeader(false);
    const res = await postSteps(
      jsonReq("/api/community/roadmap/steps", { kind: "TODO", title: "x", dueDayOffset: 0 }),
    );
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "roadmap_disabled" });
    expect(prismaMock.roadmapStep.create).not.toHaveBeenCalled();
  });
});

describe("roadmapEnabled gate — PATCH/DELETE /api/community/roadmap/steps/[id]", () => {
  it("PATCH 404s with roadmap_disabled when off, never writes", async () => {
    seedLeader(false);
    const res = await patchStep(
      jsonReq("/api/community/roadmap/steps/step-1", { title: "New" }, "PATCH"),
      stepParams,
    );
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "roadmap_disabled" });
    expect(prismaMock.roadmapStep.update).not.toHaveBeenCalled();
  });

  it("DELETE 404s with roadmap_disabled when off, never deletes", async () => {
    seedLeader(false);
    const res = await deleteStep(jsonReq("/api/community/roadmap/steps/step-1", undefined, "DELETE"), stepParams);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "roadmap_disabled" });
    expect(prismaMock.roadmapStep.delete).not.toHaveBeenCalled();
  });

  it("PATCH 200s when on", async () => {
    seedLeader(true);
    const res = await patchStep(
      jsonReq("/api/community/roadmap/steps/step-1", { title: "New" }, "PATCH"),
      stepParams,
    );
    expect(res.status).toBe(200);
  });
});
