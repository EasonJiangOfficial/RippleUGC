/**
 * GET /api/community/member/resources — student library, GET only.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import path from "path";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  requireCommunityMember: vi.fn(),
  listFolderContents: vi.fn(),
}));

vi.mock("@/lib/community/member-access", () => ({
  requireCommunityMember: mocks.requireCommunityMember,
}));
vi.mock("@/lib/org/resources", () => ({
  listFolderContents: mocks.listFolderContents,
}));
vi.mock("@/lib/org/nav-feature-guard", () => ({
  refuseHiddenNavFeature: vi.fn().mockResolvedValue(null),
}));

import { GET } from "@/app/api/community/member/resources/route";

function req(qs: string): NextRequest {
  return new NextRequest(
    `http://localhost/api/community/member/resources${qs}`,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireCommunityMember.mockResolvedValue({
    memberId: "member-1",
    error: null,
  });
  mocks.listFolderContents.mockResolvedValue({
    folderId: null,
    breadcrumbs: [],
    folders: [],
    resources: [],
  });
});

describe("GET /api/community/member/resources", () => {
  it("400s without communityId", async () => {
    const res = await GET(req(""));
    expect(res.status).toBe(400);
    expect(mocks.requireCommunityMember).not.toHaveBeenCalled();
  });

  it("returns the membership error when the caller is not a member", async () => {
    mocks.requireCommunityMember.mockResolvedValue({
      memberId: null,
      error: new Response(JSON.stringify({ error: "forbidden" }), {
        status: 403,
      }),
    });
    const res = await GET(req("?communityId=c-1"));
    expect(res.status).toBe(403);
    expect(mocks.listFolderContents).not.toHaveBeenCalled();
  });

  it("lists folder contents for a member", async () => {
    const res = await GET(req("?communityId=c-1&folderId=f-1"));
    expect(res.status).toBe(200);
    expect(mocks.requireCommunityMember).toHaveBeenCalledWith("c-1", {
      block: "resources",
    });
    expect(mocks.listFolderContents).toHaveBeenCalledWith("c-1", "f-1");
    expect(await res.json()).toEqual({
      folderId: null,
      breadcrumbs: [],
      folders: [],
      resources: [],
    });
  });

  it("404s when the folder is missing", async () => {
    mocks.listFolderContents.mockResolvedValue(null);
    const res = await GET(req("?communityId=c-1&folderId=missing"));
    expect(res.status).toBe(404);
  });

  it("the module exports GET only — no write verbs", () => {
    const src = readFileSync(
      path.join(__dirname, "..", "route.ts"),
      "utf8",
    );
    expect(src).toMatch(/export async function GET/);
    expect(src).not.toMatch(/export async function POST/);
    expect(src).not.toMatch(/export async function PATCH/);
    expect(src).not.toMatch(/export async function DELETE/);
  });
});
