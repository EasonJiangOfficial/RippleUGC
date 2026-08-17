/**
 * Leader CRUD for roadmap step INPUT FIELDS — POST create (nested field
 * create) + PATCH full-replace reconcile (update-by-id / create-without-id /
 * delete-missing). Mirrors lib/community/__tests__/roadmap-module-step.test.ts's
 * mocking pattern (hoisted vi.fn mocks for @/lib/prisma + @/lib/community/auth).
 *
 * Covered: LESSON+fields → 400 at BOTH routes; type↔mapping incompatibility →
 * 400 (schema refine, never hits the DB); the 10-field cap; PATCH IDOR
 * (a field id not owned by THIS step is rejected, whether it belongs to
 * another step in the SAME org or a different org entirely); manager vs
 * leader auth parity (shared requireOrgLeader).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const { requireLeaderMock, prismaMock } = vi.hoisted(() => ({
  requireLeaderMock: vi.fn(),
  prismaMock: {
    roadmap: { findUnique: vi.fn(), create: vi.fn() },
    roadmapStep: { create: vi.fn(), findFirst: vi.fn(), update: vi.fn() },
    roadmapStepProgress: { updateMany: vi.fn() },
    roadmapStepField: {
      findMany: vi.fn(),
      update: vi.fn(),
      create: vi.fn(),
      deleteMany: vi.fn(),
    },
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

import { POST as createStep } from "@/app/api/community/roadmap/steps/route";
import { PATCH as patchStep } from "@/app/api/community/roadmap/steps/[id]/route";

function jsonReq(body: unknown, method = "POST"): NextRequest {
  return new NextRequest("http://localhost/x", {
    method,
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}
function params(id = "step-1") {
  return { params: Promise.resolve({ id }) };
}
function primeCreatePath() {
  prismaMock.roadmap.findUnique.mockResolvedValue({ id: "rm-1", brandId: "comm-1" });
  prismaMock.roadmapStep.findFirst.mockResolvedValue({ sortOrder: 2 });
  prismaMock.roadmapStep.create.mockImplementation(({ data }: { data: unknown }) =>
    Promise.resolve({ id: "step-new", ...(data as object) }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  requireLeaderMock.mockResolvedValue({ orgId: "comm-1", roadmapEnabled: true, error: null });
  prismaMock.$transaction.mockImplementation((arr: unknown[]) => Promise.all(arr));
});

// ───────────────────────── POST create ─────────────────────────
describe("POST /roadmap/steps — field create", () => {
  it("persists nested fields via create, sortOrder = array index", async () => {
    primeCreatePath();
    const res = await createStep(
      jsonReq({
        kind: "TODO",
        title: "Finish portfolio",
        dueDayOffset: 2,
        fields: [
          { label: "Portfolio URL", type: "URL", required: true, mapping: "PORTFOLIO_URL" },
          { label: "Notes", type: "TEXT", required: false, mapping: "NONE" },
        ],
      }),
    );
    expect(res.status).toBe(201);
    const arg = prismaMock.roadmapStep.create.mock.calls[0][0];
    expect(arg.data.fields.create).toEqual([
      { label: "Portfolio URL", type: "URL", required: true, mapping: "PORTFOLIO_URL", sortOrder: 0 },
      { label: "Notes", type: "TEXT", required: false, mapping: "NONE", sortOrder: 1 },
    ]);
  });

  it("a TODO/MODULE step with no fields sends no nested create key", async () => {
    primeCreatePath();
    const res = await createStep(jsonReq({ kind: "TODO", title: "x", dueDayOffset: 1 }));
    expect(res.status).toBe(201);
    const arg = prismaMock.roadmapStep.create.mock.calls[0][0];
    expect(arg.data.fields).toBeUndefined();
  });

  it("LESSON + fields → 400, never writes (server validation layer)", async () => {
    primeCreatePath();
    const res = await createStep(
      jsonReq({
        kind: "LESSON",
        title: "Watch intro",
        dueDayOffset: 0,
        lessonId: "les-1",
        fields: [{ label: "x", type: "TEXT", required: false, mapping: "NONE" }],
      }),
    );
    expect(res.status).toBe(400);
    expect(prismaMock.roadmapStep.create).not.toHaveBeenCalled();
  });

  it("type↔mapping incompatibility (TEXT + PORTFOLIO_URL) → 400, never writes", async () => {
    primeCreatePath();
    const res = await createStep(
      jsonReq({
        kind: "TODO",
        title: "x",
        dueDayOffset: 1,
        fields: [{ label: "x", type: "TEXT", required: false, mapping: "PORTFOLIO_URL" }],
      }),
    );
    expect(res.status).toBe(400);
    expect(prismaMock.roadmapStep.create).not.toHaveBeenCalled();
  });

  it("type↔mapping incompatibility (EMAIL can never carry a live mapping) → 400", async () => {
    primeCreatePath();
    const res = await createStep(
      jsonReq({
        kind: "TODO",
        title: "x",
        dueDayOffset: 1,
        fields: [{ label: "x", type: "EMAIL", required: false, mapping: "PHONE" }],
      }),
    );
    expect(res.status).toBe(400);
    expect(prismaMock.roadmapStep.create).not.toHaveBeenCalled();
  });

  it("more than 10 fields → 400 (cap), never writes", async () => {
    primeCreatePath();
    const fields = Array.from({ length: 11 }, (_, i) => ({
      label: `f${i}`,
      type: "TEXT" as const,
      required: false,
      mapping: "NONE" as const,
    }));
    const res = await createStep(
      jsonReq({ kind: "TODO", title: "x", dueDayOffset: 1, fields }),
    );
    expect(res.status).toBe(400);
    expect(prismaMock.roadmapStep.create).not.toHaveBeenCalled();
  });

  it("a leader whose requireOrgLeader call fails (e.g. non-leader) never reaches field writes — auth parity with existing step CRUD", async () => {
    requireLeaderMock.mockResolvedValue({
      orgId: null,
      roadmapEnabled: null,
      error: new Response(JSON.stringify({ error: "Forbidden" }), { status: 403 }),
    });
    const res = await createStep(
      jsonReq({
        kind: "TODO",
        title: "x",
        dueDayOffset: 1,
        fields: [{ label: "x", type: "TEXT", required: false, mapping: "NONE" }],
      }),
    );
    expect(res.status).toBe(403);
    expect(prismaMock.roadmapStep.create).not.toHaveBeenCalled();
  });
});

// ───────────────────────── PATCH full-replace reconcile ─────────────────────────
describe("PATCH /roadmap/steps/[id] — field full-replace reconcile", () => {
  function ownStep(kind = "TODO") {
    prismaMock.roadmapStep.findFirst.mockResolvedValue({
      id: "step-1",
      kind,
      dueDayOffset: 2,
      startDayOffset: null,
    });
  }
  function echoUpdate() {
    prismaMock.roadmapStep.update.mockImplementation(({ data }: { data: unknown }) =>
      Promise.resolve({ id: "step-1", ...(data as object) }),
    );
  }

  it("LESSON step + fields → 400, never touches roadmapStepField", async () => {
    ownStep("LESSON");
    const res = await patchStep(
      jsonReq({ fields: [{ label: "x", type: "TEXT", required: false, mapping: "NONE" }] }, "PATCH"),
      params(),
    );
    expect(res.status).toBe(400);
    expect(prismaMock.roadmapStepField.create).not.toHaveBeenCalled();
    expect(prismaMock.roadmapStepField.update).not.toHaveBeenCalled();
  });

  it("type↔mapping incompatibility → 400 at the schema layer, before any DB read", async () => {
    ownStep("TODO");
    const res = await patchStep(
      jsonReq({ fields: [{ label: "x", type: "NUMBER", required: false, mapping: "PHONE" }] }, "PATCH"),
      params(),
    );
    expect(res.status).toBe(400);
    expect(prismaMock.roadmapStepField.findMany).not.toHaveBeenCalled();
  });

  it("full-replace: updates an existing field (has id), creates a new one (no id), deletes one missing from the payload", async () => {
    ownStep("TODO");
    echoUpdate();
    prismaMock.roadmapStepField.findMany
      .mockResolvedValueOnce([{ id: "f-existing-1" }, { id: "f-existing-2" }]) // existing, pre-reconcile
      .mockResolvedValueOnce([ // post-reconcile re-fetch for the response
        { id: "f-existing-1", label: "Updated", type: "URL", required: true, mapping: "PORTFOLIO_URL", sortOrder: 0 },
        { id: "f-new", label: "Phone", type: "PHONE", required: false, mapping: "PHONE", sortOrder: 1 },
      ]);

    const res = await patchStep(
      jsonReq(
        {
          fields: [
            { id: "f-existing-1", label: "Updated", type: "URL", required: true, mapping: "PORTFOLIO_URL" },
            { label: "Phone", type: "PHONE", required: false, mapping: "PHONE" }, // new (no id)
            // f-existing-2 intentionally omitted → deleted
          ],
        },
        "PATCH",
      ),
      params(),
    );

    expect(res.status).toBe(200);
    expect(prismaMock.roadmapStepField.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ["f-existing-2"] } },
    });
    expect(prismaMock.roadmapStepField.update).toHaveBeenCalledWith({
      where: { id: "f-existing-1" },
      data: { label: "Updated", type: "URL", required: true, mapping: "PORTFOLIO_URL", sortOrder: 0 },
    });
    expect(prismaMock.roadmapStepField.create).toHaveBeenCalledWith({
      data: {
        stepId: "step-1",
        label: "Phone",
        type: "PHONE",
        required: false,
        mapping: "PHONE",
        sortOrder: 1,
      },
    });
    const body = await res.json();
    expect(body.step.fields).toHaveLength(2);
  });

  it("IDOR: a field id NOT owned by this step (belongs to a different step) is rejected 400, no writes", async () => {
    ownStep("TODO");
    prismaMock.roadmapStepField.findMany.mockResolvedValueOnce([{ id: "f-own-1" }]); // this step's real fields
    const res = await patchStep(
      jsonReq(
        { fields: [{ id: "someone-elses-field-id", label: "x", type: "TEXT", required: false, mapping: "NONE" }] },
        "PATCH",
      ),
      params(),
    );
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({ error: "Field not found on this step" });
    expect(prismaMock.roadmapStepField.update).not.toHaveBeenCalled();
    expect(prismaMock.roadmapStepField.create).not.toHaveBeenCalled();
    expect(prismaMock.roadmapStepField.deleteMany).not.toHaveBeenCalled();
  });

  it("ATOMICITY (fix round 1): a PATCH with valid scalar edits + one foreign fieldId → 400, and the scalar update NEVER writes (all-or-nothing)", async () => {
    ownStep("TODO");
    echoUpdate();
    prismaMock.roadmapStepField.findMany.mockResolvedValueOnce([{ id: "f-own-1" }]); // this step's real fields
    const res = await patchStep(
      jsonReq(
        {
          title: "New title", // valid scalar edit, carried in the SAME PATCH
          fields: [{ id: "someone-elses-field-id", label: "x", type: "TEXT", required: false, mapping: "NONE" }],
        },
        "PATCH",
      ),
      params(),
    );
    expect(res.status).toBe(400);
    // The bug this guards against: the scalar roadmapStep.update used to
    // commit BEFORE the field IDOR check ran, so a 400 here still persisted
    // "New title". Now the IDOR check runs before ANY write, so the scalar
    // update must never even be attempted (never mind commit) on this path.
    expect(prismaMock.roadmapStep.update).not.toHaveBeenCalled();
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
    expect(prismaMock.roadmapStepField.update).not.toHaveBeenCalled();
    expect(prismaMock.roadmapStepField.create).not.toHaveBeenCalled();
    expect(prismaMock.roadmapStepField.deleteMany).not.toHaveBeenCalled();
  });

  it("an empty fields array deletes ALL existing fields (cascade — responses go with them)", async () => {
    ownStep("TODO");
    echoUpdate();
    prismaMock.roadmapStepField.findMany
      .mockResolvedValueOnce([{ id: "f-1" }, { id: "f-2" }])
      .mockResolvedValueOnce([]);
    const res = await patchStep(jsonReq({ fields: [] }, "PATCH"), params());
    expect(res.status).toBe(200);
    expect(prismaMock.roadmapStepField.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ["f-1", "f-2"] } },
    });
  });

  it("omitting `fields` entirely leaves existing fields untouched (no reconcile at all)", async () => {
    ownStep("TODO");
    echoUpdate();
    const res = await patchStep(jsonReq({ title: "New title" }, "PATCH"), params());
    expect(res.status).toBe(200);
    expect(prismaMock.roadmapStepField.findMany).not.toHaveBeenCalled();
    expect(prismaMock.roadmapStepField.deleteMany).not.toHaveBeenCalled();
  });

  it("more than 10 fields on PATCH → 400 (cap), never reconciles", async () => {
    ownStep("TODO");
    const fields = Array.from({ length: 11 }, (_, i) => ({
      label: `f${i}`,
      type: "TEXT" as const,
      required: false,
      mapping: "NONE" as const,
    }));
    const res = await patchStep(jsonReq({ fields }, "PATCH"), params());
    expect(res.status).toBe(400);
    expect(prismaMock.roadmapStepField.findMany).not.toHaveBeenCalled();
  });

  it("a leader whose requireOrgLeader call fails never reaches the field reconcile — auth parity with existing step CRUD", async () => {
    requireLeaderMock.mockResolvedValue({
      orgId: null,
      roadmapEnabled: null,
      error: new Response(JSON.stringify({ error: "Forbidden" }), { status: 403 }),
    });
    const res = await patchStep(
      jsonReq({ fields: [{ label: "x", type: "TEXT", required: false, mapping: "NONE" }] }, "PATCH"),
      params(),
    );
    expect(res.status).toBe(403);
    expect(prismaMock.roadmapStep.findFirst).not.toHaveBeenCalled();
  });
});
