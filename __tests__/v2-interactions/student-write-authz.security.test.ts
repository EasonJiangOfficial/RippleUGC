/**
 * Students cannot WRITE resources.
 *
 * Student view is a read-only cookie. `assertNotImpersonatingMutation` is
 * the Edge wall: any non-GET with `rc_student_view` present is 403, except
 * the exit path. Presence is enough — this is the write guarantee for every
 * /api resource route, including ones written later.
 */
import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";

import {
  assertNotImpersonatingMutation,
  READ_ONLY_SESSION_CODE,
} from "@/lib/community/mutation-guard";
import {
  STUDENT_VIEW_COOKIE,
  STUDENT_VIEW_EXIT_PATH,
} from "@/lib/community/student-view-cookie";

function req(method: string, path: string, cookie?: string): NextRequest {
  return new NextRequest(`http://localhost${path}`, {
    method,
    headers: cookie ? { cookie } : {},
  });
}

const STUDENT = `${STUDENT_VIEW_COOKIE}=preview-token`;

const WRITE_PATHS = [
  "/api/community/resources",
  "/api/community/resources/res_1",
  "/api/roadmap",
  "/api/lessons",
  "/api/posts",
  "/api/campaigns/camp-1/boost",
  "/api/accounts/acct-1",
] as const;

describe("student-view cookie blocks every write", () => {
  it.each(["POST", "PATCH", "PUT", "DELETE"] as const)(
    "%s /api/community/resources is 403 with read_only_session",
    async (method) => {
      const blocked = assertNotImpersonatingMutation(
        req(method, "/api/community/resources", STUDENT),
      );
      expect(blocked).not.toBeNull();
      expect(blocked!.status).toBe(403);
      const body = (await blocked!.json()) as { code?: string; error?: string };
      expect(body.code).toBe(READ_ONLY_SESSION_CODE);
      expect(body.error).toMatch(/Read-only session/i);
    },
  );

  it.each(WRITE_PATHS)("POST %s is blocked while student-view is on", (path) => {
    const blocked = assertNotImpersonatingMutation(req("POST", path, STUDENT));
    expect(blocked?.status).toBe(403);
  });

  it("GET and HEAD still pass — the wall is write-only", () => {
    expect(assertNotImpersonatingMutation(req("GET", "/api/community/resources", STUDENT))).toBeNull();
    expect(assertNotImpersonatingMutation(req("HEAD", "/api/community/resources", STUDENT))).toBeNull();
    expect(assertNotImpersonatingMutation(req("OPTIONS", "/api/community/resources", STUDENT))).toBeNull();
  });

  it("the exit path is the one write that stays open", () => {
    expect(assertNotImpersonatingMutation(req("POST", STUDENT_VIEW_EXIT_PATH, STUDENT))).toBeNull();
  });

  it("no cookie ⇒ writes are not blocked by this wall", () => {
    expect(assertNotImpersonatingMutation(req("POST", "/api/community/resources"))).toBeNull();
    expect(assertNotImpersonatingMutation(req("DELETE", "/api/posts/p1"))).toBeNull();
  });
});
