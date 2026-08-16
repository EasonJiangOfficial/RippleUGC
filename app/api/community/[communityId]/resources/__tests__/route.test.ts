/**
 * Member resources GET: members can browse; non-members cannot.
 * Leader mutations stay on /api/org/resources. This file is GET only.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { NextResponse } from "next/server";

const h = vi.hoisted(() => ({
  requireCommunityMember: vi.fn(),
  listFolderContents: vi.fn(),
}));

vi.mock("@/lib/community/member-access", () => ({
  requireCommunityMember: (...a: unknown[]) => h.requireCommunityMember(...a),
}));
vi.mock("@/lib/org/resources", () => ({
  listFolderContents: (...a: unknown[]) => h.listFolderContents(...a),
}));

import { GET } from "@/app/api/community/[communityId]/resources/route";

const ctx = { params: Promise.resolve({ communityId: "comm-B" }) };

function req(qs = "") {
  return new Request(
    `http://localhost/api/community/comm-B/resources${qs}`,
  ) as unknown as import("next/server").NextRequest;
}

beforeEach(() => {
  vi.clearAllMocks();
  h.requireCommunityMember.mockResolvedValue({
    memberId: "viewer-1",
    joinedAt: new Date(),
    preview: false,
    error: null,
  });
  h.listFolderContents.mockResolvedValue({
    folderId: null,
    breadcrumbs: [],
    folders: [],
    resources: [],
  });
});

describe("GET /api/community/[communityId]/resources", () => {
  it("a member receives the folder listing for THAT community", async () => {
    const res = await GET(req(), ctx);
    expect(res.status).toBe(200);
    expect(h.requireCommunityMember).toHaveBeenCalledWith("comm-B");
    expect(h.listFolderContents).toHaveBeenCalledWith("comm-B", null);
    const body = await res.json();
    expect(body.folderId).toBeNull();
    expect(body.resources).toEqual([]);
  });

  it("passes folderId through to listFolderContents", async () => {
    h.listFolderContents.mockResolvedValue({
      folderId: "fold-1",
      breadcrumbs: [{ id: "fold-1", name: "Brand kit" }],
      folders: [],
      resources: [],
    });
    const res = await GET(req("?folderId=fold-1"), ctx);
    expect(res.status).toBe(200);
    expect(h.listFolderContents).toHaveBeenCalledWith("comm-B", "fold-1");
  });

  it("a non-member gets the guard error and never lists folders", async () => {
    h.requireCommunityMember.mockResolvedValue({
      memberId: null,
      joinedAt: null,
      preview: false,
      error: NextResponse.json(
        { error: "You are not a member of this community" },
        { status: 403 },
      ),
    });
    const res = await GET(req(), ctx);
    expect(res.status).toBe(403);
    expect(h.listFolderContents).not.toHaveBeenCalled();
  });

  it("unknown folder is 404", async () => {
    h.listFolderContents.mockResolvedValue(null);
    const res = await GET(req("?folderId=missing"), ctx);
    expect(res.status).toBe(404);
  });

  it("source: GET only, requireCommunityMember, never requireOrgLeader", () => {
    const src = readFileSync(
      path.resolve(__dirname, "..", "route.ts"),
      "utf8",
    );
    expect(src).toContain("requireCommunityMember");
    expect(src).not.toContain("requireOrgLeader");
    expect(src).not.toContain("allowPlatformEditor");
    expect(src).not.toMatch(/export async function (POST|PATCH|PUT|DELETE)/);
  });
});
