/**
 * Students cannot WRITE org / community resources.
 *
 * Hits the real route modules (POST / PATCH / DELETE). The Edge wall
 * (`assertNotImpersonatingMutation`) is what student-view uses; the routes
 * themselves refuse a non-leader through `requireOrgLeader`. Dropping either
 * import turns this file red.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mockRequireOrgLeader = vi.hoisted(() => vi.fn());

vi.mock("@/lib/community/auth", () => ({
  requireOrgLeader: () => mockRequireOrgLeader(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findUnique: vi.fn() },
    orgResource: { create: vi.fn(), update: vi.fn(), delete: vi.fn() },
  },
}));

import {
  assertNotImpersonatingMutation,
  READ_ONLY_SESSION_CODE,
} from "@/lib/community/mutation-guard";
import {
  STUDENT_VIEW_COOKIE,
  STUDENT_VIEW_EXIT_PATH,
} from "@/lib/community/student-view-cookie";
import { POST as postOrgResource } from "@/app/api/org/resources/route";
import {
  PATCH as patchOrgResource,
  DELETE as deleteOrgResource,
} from "@/app/api/org/resources/[id]/route";
import { POST as postRoadmapStep } from "@/app/api/community/roadmap/steps/route";

function req(method: string, path: string, cookie?: string): NextRequest {
  return new NextRequest(`http://localhost${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      ...(cookie ? { cookie } : {}),
    },
  });
}

const STUDENT = `${STUDENT_VIEW_COOKIE}=preview-token`;

const leaderDenied = {
  userId: null,
  orgId: null,
  orgName: null,
  orgType: null,
  teamRole: null,
  roadmapEnabled: null,
  error: NextResponse.json({ error: "You are not a member of this community" }, { status: 403 }),
};

beforeEach(() => {
  mockRequireOrgLeader.mockReset();
  mockRequireOrgLeader.mockResolvedValue(leaderDenied);
});

describe("student-view cookie blocks every write", () => {
  it.each(["POST", "PATCH", "PUT", "DELETE"] as const)(
    "%s /api/org/resources is 403 with read_only_session",
    async (method) => {
      const blocked = assertNotImpersonatingMutation(
        req(method, "/api/org/resources", STUDENT),
      );
      expect(blocked).not.toBeNull();
      expect(blocked!.status).toBe(403);
      const body = (await blocked!.json()) as { code?: string; error?: string };
      expect(body.code).toBe(READ_ONLY_SESSION_CODE);
      expect(body.error).toMatch(/Read-only session/i);
    },
  );

  it("POST /api/org/resources refuses a student at the route", async () => {
    const request = req("POST", "/api/org/resources", STUDENT);
    expect(assertNotImpersonatingMutation(request)?.status).toBe(403);
    const res = await postOrgResource(request);
    expect(res.status).toBe(403);
    expect(mockRequireOrgLeader).toHaveBeenCalled();
  });

  it("PATCH /api/org/resources/[id] refuses a student at the route", async () => {
    const request = req("PATCH", "/api/org/resources/res_1", STUDENT);
    expect(assertNotImpersonatingMutation(request)?.status).toBe(403);
    const res = await patchOrgResource(request, {
      params: Promise.resolve({ id: "res_1" }),
    });
    expect(res.status).toBe(403);
    expect(mockRequireOrgLeader).toHaveBeenCalled();
  });

  it("DELETE /api/org/resources/[id] refuses a student at the route", async () => {
    const request = req("DELETE", "/api/org/resources/res_1", STUDENT);
    expect(assertNotImpersonatingMutation(request)?.status).toBe(403);
    const res = await deleteOrgResource(request, {
      params: Promise.resolve({ id: "res_1" }),
    });
    expect(res.status).toBe(403);
    expect(mockRequireOrgLeader).toHaveBeenCalled();
  });

  it("POST /api/community/roadmap/steps refuses a student at the route", async () => {
    const request = req("POST", "/api/community/roadmap/steps", STUDENT);
    expect(assertNotImpersonatingMutation(request)?.status).toBe(403);
    const res = await postRoadmapStep(request);
    expect(res.status).toBe(403);
    expect(mockRequireOrgLeader).toHaveBeenCalled();
  });

  it("GET and HEAD still pass — the wall is write-only", () => {
    expect(assertNotImpersonatingMutation(req("GET", "/api/org/resources", STUDENT))).toBeNull();
    expect(assertNotImpersonatingMutation(req("HEAD", "/api/org/resources", STUDENT))).toBeNull();
    expect(assertNotImpersonatingMutation(req("OPTIONS", "/api/org/resources", STUDENT))).toBeNull();
  });

  it("the exit path is the one write that stays open", () => {
    expect(assertNotImpersonatingMutation(req("POST", STUDENT_VIEW_EXIT_PATH, STUDENT))).toBeNull();
  });

  it("no cookie ⇒ writes are not blocked by this wall, but the route still refuses a non-leader", async () => {
    expect(assertNotImpersonatingMutation(req("POST", "/api/org/resources"))).toBeNull();
    const res = await postOrgResource(req("POST", "/api/org/resources"));
    expect(res.status).toBe(403);
  });
});
