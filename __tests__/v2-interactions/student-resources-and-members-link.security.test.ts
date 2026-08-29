/**
 * Students: GET-only resources, members deep-link gone, write wall.
 *
 * Member browse is GET /api/community/[id]/resources (no write verbs).
 * Leader writes stay on /api/org/resources* and die at the real middleware
 * wall. `?tab=members` is not a visible tab — that assertion lives in the
 * sibling jsdom file so this one can keep calling the real handlers.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

process.env.NEXTAUTH_SECRET = "test-secret-for-student-resources";

const mockGetToken = vi.hoisted(() => vi.fn());
vi.mock("next-auth/jwt", () => ({
  getToken: (...args: unknown[]) => mockGetToken(...args),
}));

const h = vi.hoisted(() => ({
  requireCommunityMember: vi.fn(),
  listFolderContents: vi.fn(),
  refuseHiddenNavFeature: vi.fn(),
}));
vi.mock("@/lib/community/member-access", () => ({
  requireCommunityMember: (...a: unknown[]) => h.requireCommunityMember(...a),
}));
vi.mock("@/lib/org/resources", () => ({
  listFolderContents: (...a: unknown[]) => h.listFolderContents(...a),
}));
// The org-wide MASTER nav gate this door gained on 2026-08-28. Stubbed here
// (it reads the DB) but still ASSERTED below — its own behaviour is covered by
// app/api/community/[communityId]/resources/__tests__/route.test.ts.
vi.mock("@/lib/org/nav-feature-guard", () => ({
  refuseHiddenNavFeature: (...a: unknown[]) => h.refuseHiddenNavFeature(...a),
}));

import { middleware, config } from "@/middleware";
import { GET as memberResourcesGet } from "@/app/api/community/[communityId]/resources/route";
import { READ_ONLY_SESSION_CODE } from "@/lib/community/mutation-guard";
import { STUDENT_VIEW_COOKIE } from "@/lib/community/student-view-cookie";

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

function matcherHits(pathname: string): boolean {
  return config.matcher.some((pattern) => new RegExp(`^${pattern}$`).test(pathname));
}

async function readOnlyBody(res: Response) {
  return (await res.json()) as { code?: string; error?: string };
}

beforeEach(() => {
  mockGetToken.mockReset();
  mockGetToken.mockResolvedValue({ role: "CREATOR" });
  h.requireCommunityMember.mockReset();
  h.listFolderContents.mockReset();
  h.refuseHiddenNavFeature.mockReset();
  h.refuseHiddenNavFeature.mockResolvedValue(null);
  h.requireCommunityMember.mockResolvedValue({
    memberId: "student-1",
    joinedAt: new Date("2026-08-01T00:00:00.000Z"),
    preview: true,
    error: null,
  });
  h.listFolderContents.mockResolvedValue({
    folderId: null,
    breadcrumbs: [],
    folders: [],
    resources: [{ id: "res-1", kind: "LINK", title: "Brief", url: "https://x.test" }],
  });
});

describe("middleware: student GET resources pass; writes do not", () => {
  it("the matcher sees the member library and the leader write surfaces", () => {
    expect(matcherHits("/api/community/comm-1/resources")).toBe(true);
    expect(matcherHits("/api/org/resources/folders")).toBe(true);
    expect(matcherHits("/api/org/resources/upload-url")).toBe(true);
    expect(matcherHits("/api/org/resources/res_1")).toBe(true);
  });

  it("GET member library and GET leader library both pass the write wall", async () => {
    expect(
      (await middleware(req("GET", "/api/community/comm-1/resources", STUDENT))).status,
    ).toBe(200);
    expect((await middleware(req("GET", "/api/org/resources", STUDENT))).status).toBe(200);
  });

  it.each([
    ["POST", "/api/org/resources/folders"],
    ["POST", "/api/org/resources/upload-url"],
    ["PATCH", "/api/org/resources/res_1"],
    ["DELETE", "/api/org/resources/res_1"],
    ["POST", "/api/community/comm-1/resources"],
  ] as const)("%s %s is 403 read_only_session", async (method, path) => {
    const res = await middleware(req(method, path, STUDENT));
    expect(res.status).toBe(403);
    expect((await readOnlyBody(res)).code).toBe(READ_ONLY_SESSION_CODE);
  });
});

describe("GET /api/community/[id]/resources is the student library", () => {
  it("a member preview receives the listing and never needs a leader session", async () => {
    const res = await memberResourcesGet(
      new NextRequest("http://localhost/api/community/comm-1/resources"),
      { params: Promise.resolve({ communityId: "comm-1" }) },
    );
    expect(res.status).toBe(200);
    // BOTH visibility gates run: the membership check carries the "resources"
    // member block, and the org-wide nav gate is consulted for the proven
    // member. This door served the library with neither until 2026-08-28.
    expect(h.requireCommunityMember).toHaveBeenCalledWith("comm-1", {
      block: "resources",
    });
    expect(h.refuseHiddenNavFeature).toHaveBeenCalledWith(
      "comm-1",
      "student-1",
      "resources",
    );
    expect(h.listFolderContents).toHaveBeenCalledWith("comm-1", null);
    const body = (await res.json()) as { resources: { title: string }[] };
    expect(body.resources[0]?.title).toBe("Brief");
  });

  it("a non-member is 403 and the folder list is not read", async () => {
    h.requireCommunityMember.mockResolvedValue({
      memberId: null,
      joinedAt: null,
      preview: false,
      error: NextResponse.json({ error: "not a member" }, { status: 403 }),
    });
    const res = await memberResourcesGet(
      new NextRequest("http://localhost/api/community/comm-1/resources"),
      { params: Promise.resolve({ communityId: "comm-1" }) },
    );
    expect(res.status).toBe(403);
    expect(h.listFolderContents).not.toHaveBeenCalled();
    // Membership is decided BEFORE the nav gate, so a non-member never learns
    // the org's visibility config.
    expect(h.refuseHiddenNavFeature).not.toHaveBeenCalled();
  });

  it("the member route exports GET only — writes stay on /api/org/resources", () => {
    const src = readFileSync(
      fileURLToPath(new URL("../../app/api/community/[communityId]/resources/route.ts", import.meta.url)),
      "utf8",
    );
    expect(src).toMatch(/export async function GET/);
    expect(src).not.toMatch(/export async function (POST|PATCH|PUT|DELETE)/);
    expect(src).toContain("requireCommunityMember");
    expect(src).not.toContain("requireOrgLeader");
  });

  it("the student Resources pane only fetches that GET — no upload or delete", () => {
    const src = readFileSync(
      fileURLToPath(new URL("../../components/community/MemberResourcesView.tsx", import.meta.url)),
      "utf8",
    );
    expect(src).toMatch(/\/api\/community\/member\/resources/);
    expect(src).not.toMatch(/\/api\/org\/resources/);
    expect(src).not.toMatch(/method:\s*["'](POST|PATCH|PUT|DELETE)["']/);
    expect(src).not.toMatch(/upload-url/);
  });
});
