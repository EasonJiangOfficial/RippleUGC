/**
 * Tests for POST /api/community/roadmap/steps/[id]/check. This route had
 * ZERO try/catch before the tranche-1 JSON error boundary sweep — an
 * uncaught throw from recordRoadmapCompletion or the Prisma upsert would
 * have produced a bodyless response. Covers step-not-found, LESSON-step
 * rejection, validation, the toggle-off path, and the boundary's 500
 * mapping when the underlying completion write rejects.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  prisma: {
    roadmapStepProgress: { upsert: vi.fn() },
    user: { findUnique: vi.fn() },
  },
  requireCommunityMember: vi.fn(),
  getStepForMember: vi.fn(),
  finishedLessonIdsFor: vi.fn(),
  recordRoadmapCompletion: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/community/member-access", () => ({
  requireCommunityMember: mocks.requireCommunityMember,
}));
vi.mock("@/lib/community/roadmap", () => ({
  getStepForMember: mocks.getStepForMember,
  finishedLessonIdsFor: mocks.finishedLessonIdsFor,
}));
vi.mock("@/lib/community/roadmap-completion", () => ({
  recordRoadmapCompletion: mocks.recordRoadmapCompletion,
  RoadmapFieldValidationError: class RoadmapFieldValidationError extends Error {
    fieldErrors: Record<string, string>;
    constructor(fieldErrors: Record<string, string>) {
      super("Required roadmap step fields are missing or invalid");
      this.fieldErrors = fieldErrors;
    }
  },
}));

import { POST } from "../route";
import { RoadmapFieldValidationError } from "@/lib/community/roadmap-completion";

const MEMBER_ID = "member-1";
const STEP_ID = "step-1";
const BRAND_ID = "brand-1";

function todoStep() {
  return {
    id: STEP_ID,
    kind: "TODO",
    roadmap: { published: true, brandId: BRAND_ID },
    // The lessons a LESSON step requires, already scoped to PUBLISHED courses by
    // getStepForMember. Only meaningful for kind=LESSON; a TODO never has any.
    lessons: [],
  };
}

function req(body?: unknown) {
  return new NextRequest(`http://localhost/api/community/roadmap/steps/${STEP_ID}/check`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

function params(id = STEP_ID) {
  return { params: Promise.resolve({ id }) };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getStepForMember.mockResolvedValue(todoStep());
  mocks.requireCommunityMember.mockResolvedValue({ memberId: MEMBER_ID, error: null });
  mocks.recordRoadmapCompletion.mockResolvedValue(undefined);
  mocks.prisma.roadmapStepProgress.upsert.mockResolvedValue({});
  mocks.prisma.user.findUnique.mockResolvedValue({ roadmapEnabled: true });
  // Default: no finished lessons at all — individual tests override.
  mocks.finishedLessonIdsFor.mockResolvedValue(new Set());
});

describe("editor roadmap: this route admits an approved Ripple editor", () => {
  // The editor roadmap (owner ask) reuses this exact route for the platform
  // org — see app/editor/roadmap/page.tsx. `requireCommunityMember` itself is
  // exhaustively tested for the `allowPlatformEditor` predicate elsewhere
  // (app/api/community/courses/__tests__/editor-course-access.test.ts); this
  // pins the ONE thing that regresses if someone edits this route: the call
  // site must actually pass the flag, on the step's OWN brandId (never a
  // hardcoded or client-supplied id).
  it("calls requireCommunityMember with { allowPlatformEditor: true } on the step's roadmap.brandId", async () => {
    await POST(req({ completed: true }), params());
    expect(mocks.requireCommunityMember).toHaveBeenCalledWith(BRAND_ID, {
      allowPlatformEditor: true,
    });
  });

  // The required-field gate (RoadmapFieldValidationError → 400, asserted
  // above) and the linked-lesson gate (409, asserted below) are already
  // ORG-AGNOSTIC — neither branches on brandId — so an editor completing a
  // step on the platform org's roadmap is gated identically to a brand/
  // community member. This test is the composition proof: the SAME route,
  // reached via the SAME allowPlatformEditor admission, still refuses an
  // unmet required field.
  it("still 400s a missing required field for the editor-roadmap path (gating is unaffected by who's admitted)", async () => {
    mocks.recordRoadmapCompletion.mockRejectedValue(
      new RoadmapFieldValidationError({ f1: "This field is required" }),
    );
    const res = await POST(req({ completed: true }), params());
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({
      error: "Missing or invalid required fields",
      fieldErrors: { f1: "This field is required" },
    });
  });
});

describe("POST /api/community/roadmap/steps/[id]/check", () => {
  it("checks a TODO step (completed: true) via recordRoadmapCompletion", async () => {
    const res = await POST(req({ completed: true }), params());
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ completed: true });
    // 3rd arg (now) is left undefined so recordRoadmapCompletion's own default
    // applies; 4th arg defaults to [] when the body carries no fieldResponses.
    expect(mocks.recordRoadmapCompletion).toHaveBeenCalledWith(STEP_ID, MEMBER_ID, undefined, []);
    expect(mocks.prisma.roadmapStepProgress.upsert).not.toHaveBeenCalled();
  });

  it("passes fieldResponses through to recordRoadmapCompletion when the body includes them", async () => {
    const fieldResponses = [{ fieldId: "f1", value: "https://x.com/portfolio" }];
    const res = await POST(req({ completed: true, fieldResponses }), params());
    expect(res.status).toBe(200);
    expect(mocks.recordRoadmapCompletion).toHaveBeenCalledWith(
      STEP_ID,
      MEMBER_ID,
      undefined,
      fieldResponses,
    );
  });

  it("maps a RoadmapFieldValidationError to 400 with the per-field errors in the body", async () => {
    mocks.recordRoadmapCompletion.mockRejectedValue(
      new RoadmapFieldValidationError({ f1: "This field is required" }),
    );
    const res = await POST(req({ completed: true }), params());
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({
      error: "Missing or invalid required fields",
      fieldErrors: { f1: "This field is required" },
    });
  });

  it("rejects a fieldResponses array over the 10-field cap with 400 (never reaches recordRoadmapCompletion)", async () => {
    const fieldResponses = Array.from({ length: 11 }, (_, i) => ({ fieldId: `f${i}`, value: "x" }));
    const res = await POST(req({ completed: true, fieldResponses }), params());
    expect(res.status).toBe(400);
    expect(mocks.recordRoadmapCompletion).not.toHaveBeenCalled();
  });

  it("rejects a malformed fieldResponses entry (missing value) with 400", async () => {
    const res = await POST(
      req({ completed: true, fieldResponses: [{ fieldId: "f1" }] }),
      params(),
    );
    expect(res.status).toBe(400);
    expect(mocks.recordRoadmapCompletion).not.toHaveBeenCalled();
  });

  it("unchecks a TODO step (completed: false) via the Prisma upsert, not recordRoadmapCompletion", async () => {
    const res = await POST(req({ completed: false }), params());
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ completed: false });
    expect(mocks.recordRoadmapCompletion).not.toHaveBeenCalled();
    expect(mocks.prisma.roadmapStepProgress.upsert).toHaveBeenCalledWith({
      where: { stepId_userId: { stepId: STEP_ID, userId: MEMBER_ID } },
      update: { completedAt: null },
      create: { stepId: STEP_ID, userId: MEMBER_ID, completedAt: null },
    });
  });

  it("returns 404 when the step doesn't exist", async () => {
    mocks.getStepForMember.mockResolvedValue(null);
    const res = await POST(req({ completed: true }), params());
    expect(res.status).toBe(404);
  });

  it("returns 404 when the parent roadmap is unpublished (not just missing)", async () => {
    mocks.getStepForMember.mockResolvedValue({
      ...todoStep(),
      roadmap: { published: false, brandId: BRAND_ID },
    });
    const res = await POST(req({ completed: true }), params());
    expect(res.status).toBe(404);
  });

  it("returns 404 when the org's Roadmap master toggle (roadmapEnabled) is off, even for a published roadmap, for a VERIFIED member", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({ roadmapEnabled: false });
    const res = await POST(req({ completed: true }), params());
    expect(res.status).toBe(404);
    expect(mocks.recordRoadmapCompletion).not.toHaveBeenCalled();
    // requireCommunityMember now runs FIRST (fix round 1, finding 3) — a
    // legitimate member still gets checked before the roadmapEnabled lookup.
    expect(mocks.requireCommunityMember).toHaveBeenCalledWith(BRAND_ID, {
      allowPlatformEditor: true,
    });
  });

  it("checks the org's roadmapEnabled by the step's roadmap.brandId (not some other id)", async () => {
    await POST(req({ completed: true }), params());
    expect(mocks.prisma.user.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: BRAND_ID } }),
    );
  });

  describe("fix round 1, finding 3 — auth runs BEFORE the roadmapEnabled lookup", () => {
    /** A non-member/unauthenticated caller: requireCommunityMember denies. */
    function denyMembership() {
      mocks.requireCommunityMember.mockResolvedValue({
        memberId: null,
        error: new Response(JSON.stringify({ error: "Forbidden" }), { status: 403 }),
      });
    }

    it("a denied caller gets the SAME rejection whether roadmapEnabled is true or false — no timing/existence oracle", async () => {
      denyMembership();
      mocks.prisma.user.findUnique.mockResolvedValue({ roadmapEnabled: true });
      const resEnabled = await POST(req({ completed: true }), params());

      vi.clearAllMocks();
      mocks.getStepForMember.mockResolvedValue(todoStep());
      denyMembership();
      mocks.prisma.user.findUnique.mockResolvedValue({ roadmapEnabled: false });
      const resDisabled = await POST(req({ completed: true }), params());

      expect(resEnabled.status).toBe(403);
      expect(resDisabled.status).toBe(403);
      expect(await resEnabled.json()).toEqual(await resDisabled.json());
    });

    it("a denied caller's request NEVER reaches the roadmapEnabled lookup — the extra query only fires for verified members (closes the timing oracle)", async () => {
      denyMembership();
      const res = await POST(req({ completed: true }), params());
      expect(res.status).toBe(403);
      expect(mocks.prisma.user.findUnique).not.toHaveBeenCalled();
      expect(mocks.recordRoadmapCompletion).not.toHaveBeenCalled();
    });

    it("membership is checked before the org lookup for a step that exists+published, regardless of flag value", async () => {
      denyMembership();
      mocks.prisma.user.findUnique.mockResolvedValue({ roadmapEnabled: false });
      await POST(req({ completed: true }), params());
      expect(mocks.requireCommunityMember).toHaveBeenCalledWith(BRAND_ID, {
      allowPlatformEditor: true,
    });
      expect(mocks.prisma.user.findUnique).not.toHaveBeenCalled();
    });
  });

  it("returns 409 for a LESSON-kind step that REQUIRES lessons — it completes off finishing them, never a manual toggle", async () => {
    mocks.getStepForMember.mockResolvedValue({
      ...todoStep(),
      kind: "LESSON",
      lessons: [{ lessonId: "l1" }, { lessonId: "l2" }],
    });
    const res = await POST(req({ completed: true }), params());
    expect(res.status).toBe(409);
    expect(mocks.recordRoadmapCompletion).not.toHaveBeenCalled();
  });

  // D5 empty-set rule: a LESSON step whose links all went away (leader unlinked
  // them, or the lessons were deleted) has NO derivable completion source. If it
  // kept 409-ing it would be permanently incomplete for every member, so it
  // falls back to being manually checkable — "0 of 0" means "tick it yourself".
  it("ALLOWS a manual check on a LESSON step whose linked-lesson set is EMPTY (never stranded)", async () => {
    mocks.getStepForMember.mockResolvedValue({
      ...todoStep(),
      kind: "LESSON",
      lessons: [],
    });
    const res = await POST(req({ completed: true }), params());
    expect(res.status).toBe(200);
    expect(mocks.recordRoadmapCompletion).toHaveBeenCalledWith(
      STEP_ID,
      MEMBER_ID,
      undefined,
      [],
    );
  });

  // ─── #79: TODO/MODULE steps that link lessons (PREREQUISITE, not derived) ───
  describe("TODO/MODULE steps with linked lessons — gate, not auto-complete (#79)", () => {
    function stepWithLessons(kind: "TODO" | "MODULE", lessonIds: string[]) {
      return {
        ...todoStep(),
        kind,
        lessons: lessonIds.map((lessonId) => ({ lessonId })),
      };
    }

    it("REFUSES the tick (409) while any linked lesson is unfinished", async () => {
      mocks.getStepForMember.mockResolvedValue(stepWithLessons("TODO", ["l1", "l2"]));
      mocks.finishedLessonIdsFor.mockResolvedValue(new Set(["l1"])); // l2 not finished

      const res = await POST(req({ completed: true }), params());

      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({
        error: "Finish every linked lesson before you can check this off.",
      });
      expect(mocks.recordRoadmapCompletion).not.toHaveBeenCalled();
      expect(mocks.finishedLessonIdsFor).toHaveBeenCalledWith(MEMBER_ID, ["l1", "l2"]);
    });

    it("SUCCEEDS once every linked lesson is finished", async () => {
      mocks.getStepForMember.mockResolvedValue(stepWithLessons("TODO", ["l1", "l2"]));
      mocks.finishedLessonIdsFor.mockResolvedValue(new Set(["l1", "l2"]));

      const res = await POST(req({ completed: true }), params());

      expect(res.status).toBe(200);
      expect(mocks.recordRoadmapCompletion).toHaveBeenCalledWith(
        STEP_ID,
        MEMBER_ID,
        undefined,
        [],
      );
    });

    it("also gates a MODULE step's own linked lessons the same way", async () => {
      mocks.getStepForMember.mockResolvedValue(stepWithLessons("MODULE", ["l1"]));
      mocks.finishedLessonIdsFor.mockResolvedValue(new Set());

      const res = await POST(req({ completed: true }), params());

      expect(res.status).toBe(409);
    });

    // D5 empty-set rule inherited: getStepForMember already scopes `lessons`
    // to PUBLISHED courses, so a TODO/MODULE step whose linked lessons are
    // ALL in an unpublished course reports an EMPTY `lessons` array here —
    // indistinguishable from "links nothing" — and must stay checkable
    // exactly like a plain TODO, never permanently gated.
    it("D5 empty-set: a TODO step whose linked lessons are all unpublished (reported as []) stays checkable", async () => {
      mocks.getStepForMember.mockResolvedValue(stepWithLessons("TODO", []));

      const res = await POST(req({ completed: true }), params());

      expect(res.status).toBe(200);
      expect(mocks.finishedLessonIdsFor).not.toHaveBeenCalled();
      expect(mocks.recordRoadmapCompletion).toHaveBeenCalledWith(
        STEP_ID,
        MEMBER_ID,
        undefined,
        [],
      );
    });

    it("a plain TODO with no linked lessons at all is unaffected by the new gate", async () => {
      const res = await POST(req({ completed: true }), params()); // todoStep(): lessons: []
      expect(res.status).toBe(200);
      expect(mocks.finishedLessonIdsFor).not.toHaveBeenCalled();
    });
  });

  // Enforcement site 3 of 3 for "no RoadmapStepField on a LESSON step": a LESSON
  // step's completion is DERIVED, never SUBMITTED, so there is no submission
  // moment that could carry field values. Rejected explicitly rather than
  // silently dropped.
  it("400s fieldResponses submitted against a LESSON step, and writes nothing", async () => {
    mocks.getStepForMember.mockResolvedValue({
      ...todoStep(),
      kind: "LESSON",
      lessons: [],
    });
    const res = await POST(
      req({ completed: true, fieldResponses: [{ fieldId: "f1", value: "x" }] }),
      params(),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Lesson steps can't have input fields" });
    expect(mocks.recordRoadmapCompletion).not.toHaveBeenCalled();
  });

  it("returns 400 on a malformed body (missing/wrong-typed `completed`)", async () => {
    const res = await POST(req({ completed: "yes" }), params());
    expect(res.status).toBe(400);
    expect(mocks.recordRoadmapCompletion).not.toHaveBeenCalled();
  });

  it("returns 400 (not a bodyless crash) on a completely empty body — the route's own .catch(()=>null) guard", async () => {
    const res = await POST(req(undefined), params());
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({ error: "Invalid input" });
  });

  it("MUTATION-TARGET: maps a rejected recordRoadmapCompletion to 500 with a generic JSON body, never an empty one", async () => {
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.recordRoadmapCompletion.mockRejectedValue(new Error("email provider timeout"));

    const res = await POST(req({ completed: true }), params());

    expect(res.status).toBe(500);
    await expect(res.json()).resolves.toEqual({ error: "Internal server error" });
    expect(consoleErrorSpy).toHaveBeenCalled();

    consoleErrorSpy.mockRestore();
  });

  it("maps a rejected uncheck-path Prisma upsert to 500 as well", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.prisma.roadmapStepProgress.upsert.mockRejectedValue(new Error("db down"));

    const res = await POST(req({ completed: false }), params());

    expect(res.status).toBe(500);
    await expect(res.json()).resolves.toEqual({ error: "Internal server error" });
  });
});
