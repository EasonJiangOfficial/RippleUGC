/**
 * The read-only wall for "Student view".
 *
 * This is where the preview's READ-ONLY guarantee actually lives — not in any
 * route. The preview unlocks member READ routes, and nothing inside those routes
 * would stop their own POST/PATCH/DELETE handlers from running. The middleware
 * wall is method-first and cookie-presence-based, so it covers every /api path
 * uniformly, including routes written after this feature — a route that forgets
 * to guard itself is still blocked.
 *
 * Verified here rather than assumed: every non-GET verb is rejected while the
 * cookie is present, and the ONLY escape hatch is the exit handler (so a viewer
 * can never be trapped inside a read-only session).
 */
import { describe, it, expect } from "vitest";
import { NextRequest } from "next/server";
import { assertNotImpersonatingMutation } from "@/lib/community/mutation-guard";
import {
  STUDENT_VIEW_COOKIE,
  STUDENT_VIEW_EXIT_PATH,
} from "@/lib/community/student-view-cookie";

function req(
  method: string,
  path: string,
  opts: { studentView?: boolean } = {},
) {
  const headers: Record<string, string> = {};
  if (opts.studentView) headers.cookie = `${STUDENT_VIEW_COOKIE}=live-token`;
  return new NextRequest(`http://localhost${path}`, { method, headers });
}

const WRITE_VERBS = ["POST", "PATCH", "PUT", "DELETE"] as const;

describe("student-view read-only wall", () => {
  it.each(WRITE_VERBS)(
    "blocks %s on a member route while the student-view cookie is present",
    (method) => {
      const res = assertNotImpersonatingMutation(
        req(method, "/api/community/roadmap/steps/step-1/check", {
          studentView: true,
        }),
      );
      expect(res).not.toBeNull();
      expect(res!.status).toBe(403);
    },
  );

  it.each(WRITE_VERBS)(
    "blocks %s on an ARBITRARY api route too (the wall is not route-specific)",
    (method) => {
      const res = assertNotImpersonatingMutation(
        req(method, "/api/user/enable-creator", { studentView: true }),
      );
      expect(res).not.toBeNull();
      expect(res!.status).toBe(403);
    },
  );

  it("blocks PATCH /api/community/settings while the student-view cookie is present", () => {
    const res = assertNotImpersonatingMutation(
      req("PATCH", "/api/community/settings", { studentView: true }),
    );
    expect(res).not.toBeNull();
    expect(res!.status).toBe(403);
  });

  it("blocks the lesson-progress write a previewing owner would trigger by watching a lesson", () => {
    const res = assertNotImpersonatingMutation(
      req("POST", "/api/community/courses/lessons/lesson-1/progress", {
        studentView: true,
      }),
    );
    expect(res!.status).toBe(403);
  });

  it.each(["GET", "HEAD", "OPTIONS"])(
    "allows %s (the preview is a READ surface)",
    (method) => {
      expect(
        assertNotImpersonatingMutation(
          req(method, "/api/community/member/course", { studentView: true }),
        ),
      ).toBeNull();
    },
  );

  it("EXEMPTS the student-view exit handler so a viewer can always leave", () => {
    expect(
      assertNotImpersonatingMutation(
        req("POST", STUDENT_VIEW_EXIT_PATH, { studentView: true }),
      ),
    ).toBeNull();
  });

  it("does NOT block writes when no student-view cookie is present (off-preview is unchanged)", () => {
    for (const method of WRITE_VERBS) {
      expect(
        assertNotImpersonatingMutation(
          req(method, "/api/community/member/todos"),
        ),
      ).toBeNull();
    }
  });

  it("blocks the ROLE-preview start route while a student view is active (no nesting, both directions)", () => {
    const res = assertNotImpersonatingMutation(
      req("POST", "/api/org/preview-role", { studentView: true }),
    );
    expect(res!.status).toBe(403);
  });
});
