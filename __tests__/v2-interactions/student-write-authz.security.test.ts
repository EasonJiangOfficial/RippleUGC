/**
 * Students cannot WRITE org / community resources.
 *
 * Student read-only belongs to middleware: the Edge wall
 * (`assertNotImpersonatingMutation` behind `middleware.ts` lines 112-114)
 * is what student-view uses. This file imports and runs that entry point —
 * matcher + impersonation/student-write wall. Dropping the wall turns
 * these cases red. The denial is not mocked.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

process.env.NEXTAUTH_SECRET = "test-secret-for-student-write-authz";

const mockGetToken = vi.hoisted(() => vi.fn());

vi.mock("next-auth/jwt", () => ({
  getToken: (...args: unknown[]) => mockGetToken(...args),
}));

import { middleware, config } from "@/middleware";
import { READ_ONLY_SESSION_CODE } from "@/lib/community/mutation-guard";
import { IMPERSONATION_COOKIE } from "@/lib/community/cookie";
import {
  STUDENT_VIEW_COOKIE,
  STUDENT_VIEW_EXIT_PATH,
} from "@/lib/community/student-view-cookie";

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
const VIEW_AS = `${IMPERSONATION_COOKIE}=view-as-token`;

function matcherHits(pathname: string): boolean {
  return config.matcher.some((pattern) => new RegExp(`^${pattern}$`).test(pathname));
}

async function readOnlyBody(res: Response) {
  return (await res.json()) as { code?: string; error?: string };
}

beforeEach(() => {
  mockGetToken.mockReset();
  mockGetToken.mockResolvedValue({ role: "CREATOR" });
});

describe("the real middleware matcher covers the student-write surface", () => {
  it("admits the org and community write paths the wall must see", () => {
    expect(matcherHits("/api/org/resources")).toBe(true);
    expect(matcherHits("/api/org/resources/res_1")).toBe(true);
    expect(matcherHits("/api/community/roadmap/steps")).toBe(true);
    expect(matcherHits(STUDENT_VIEW_EXIT_PATH)).toBe(true);
  });

  it("still excludes the static assets the committed matcher skips", () => {
    expect(matcherHits("/_next/static/chunk.js")).toBe(false);
    expect(matcherHits("/favicon.ico")).toBe(false);
  });
});

describe("middleware student-write wall", () => {
  it.each(["POST", "PATCH", "PUT", "DELETE"] as const)(
    "%s /api/org/resources is 403 with read_only_session",
    async (method) => {
      const res = await middleware(req(method, "/api/org/resources", STUDENT));
      expect(res.status).toBe(403);
      const body = await readOnlyBody(res);
      expect(body.code).toBe(READ_ONLY_SESSION_CODE);
      expect(body.error).toMatch(/Read-only session/i);
    },
  );

  it("POST /api/org/resources refuses a student at middleware", async () => {
    const res = await middleware(req("POST", "/api/org/resources", STUDENT));
    expect(res.status).toBe(403);
    expect((await readOnlyBody(res)).code).toBe(READ_ONLY_SESSION_CODE);
  });

  it("PATCH /api/org/resources/[id] refuses a student at middleware", async () => {
    const res = await middleware(req("PATCH", "/api/org/resources/res_1", STUDENT));
    expect(res.status).toBe(403);
    expect((await readOnlyBody(res)).code).toBe(READ_ONLY_SESSION_CODE);
  });

  it("DELETE /api/org/resources/[id] refuses a student at middleware", async () => {
    const res = await middleware(req("DELETE", "/api/org/resources/res_1", STUDENT));
    expect(res.status).toBe(403);
    expect((await readOnlyBody(res)).code).toBe(READ_ONLY_SESSION_CODE);
  });

  it("POST /api/community/roadmap/steps refuses a student at middleware", async () => {
    const res = await middleware(req("POST", "/api/community/roadmap/steps", STUDENT));
    expect(res.status).toBe(403);
    expect((await readOnlyBody(res)).code).toBe(READ_ONLY_SESSION_CODE);
  });

  it("the same middleware wall refuses a View-as write", async () => {
    const res = await middleware(req("POST", "/api/org/resources", VIEW_AS));
    expect(res.status).toBe(403);
    expect((await readOnlyBody(res)).code).toBe(READ_ONLY_SESSION_CODE);
  });

  it("GET and HEAD still pass — the wall is write-only", async () => {
    expect((await middleware(req("GET", "/api/org/resources", STUDENT))).status).toBe(200);
    expect((await middleware(req("HEAD", "/api/org/resources", STUDENT))).status).toBe(200);
    expect((await middleware(req("OPTIONS", "/api/org/resources", STUDENT))).status).toBe(200);
  });

  it("the exit path is the one write that stays open", async () => {
    const res = await middleware(req("POST", STUDENT_VIEW_EXIT_PATH, STUDENT));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type") ?? "").not.toMatch(/json/);
  });

  it("no cookie ⇒ middleware does not apply the student-write wall", async () => {
    const res = await middleware(req("POST", "/api/org/resources"));
    expect(res.status).toBe(200);
  });
});
