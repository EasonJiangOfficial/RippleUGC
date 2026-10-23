/**
 * Member resources GET: members can browse; non-members cannot.
 * Leader mutations stay on /api/org/resources. This file is GET only.
 *
 * It ALSO holds the two-doors regression: this route and
 * /api/community/member/resources hand out the same signed-URL library, so an
 * org that hides "Resources" must be refused at BOTH, not just the one the
 * student shell happens to call.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { NextResponse } from "next/server";

const h = vi.hoisted(() => ({
  requireCommunityMember: vi.fn(),
  refuseHiddenNavFeature: vi.fn(),
  listFolderContents: vi.fn(),
}));

vi.mock("@/lib/community/member-access", () => ({
  requireCommunityMember: (...a: unknown[]) => h.requireCommunityMember(...a),
}));
vi.mock("@/lib/org/nav-feature-guard", () => ({
  refuseHiddenNavFeature: (...a: unknown[]) => h.refuseHiddenNavFeature(...a),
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
  h.refuseHiddenNavFeature.mockResolvedValue(null);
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
    expect(h.requireCommunityMember).toHaveBeenCalledWith("comm-B", {
      block: "resources",
    });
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

  /**
   * THE ATTACK. A live member of an org whose leader switched the "Resources"
   * member block OFF calls this door instead of /api/community/member/resources.
   * Before the fix it answered 200 with the whole tree and a signed download URL
   * per file, because this route asked `requireCommunityMember` for membership
   * only and never named the block.
   */
  describe("the Resources master block is enforced on THIS door too", () => {
    it("asks the membership guard for the resources block", async () => {
      await GET(req(), ctx);
      expect(h.requireCommunityMember).toHaveBeenCalledWith("comm-B", {
        block: "resources",
      });
    });

    it("member block hidden → 404 resources_hidden, and nothing is listed", async () => {
      h.requireCommunityMember.mockResolvedValue({
        memberId: null,
        joinedAt: null,
        preview: false,
        error: NextResponse.json({ error: "resources_hidden" }, { status: 404 }),
      });
      const res = await GET(req(), ctx);
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: "resources_hidden" });
      expect(h.listFolderContents).not.toHaveBeenCalled();
    });

    it("nav feature hidden → 404, and nothing is listed", async () => {
      h.refuseHiddenNavFeature.mockResolvedValue(
        NextResponse.json({ error: "resources_hidden" }, { status: 404 }),
      );
      const res = await GET(req("?folderId=fold-1"), ctx);
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: "resources_hidden" });
      expect(h.listFolderContents).not.toHaveBeenCalled();
    });

    it("the nav gate runs on the proven member, keyed on 'resources'", async () => {
      await GET(req(), ctx);
      expect(h.refuseHiddenNavFeature).toHaveBeenCalledWith(
        "comm-B",
        "viewer-1",
        "resources",
      );
    });

    it("a non-member never reaches the nav gate (no config leak)", async () => {
      h.requireCommunityMember.mockResolvedValue({
        memberId: null,
        joinedAt: null,
        preview: false,
        error: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
      });
      await GET(req(), ctx);
      expect(h.refuseHiddenNavFeature).not.toHaveBeenCalled();
    });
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

  /**
   * Both gates the sibling door carries must stay on this one. Written against
   * the source because a future edit could drop either while every mocked test
   * above still passes on the remaining one.
   */
  it("source: carries BOTH gates, same as /api/community/member/resources", () => {
    const src = readFileSync(path.resolve(__dirname, "..", "route.ts"), "utf8");
    expect(src).toContain('block: "resources"');
    expect(src).toContain("refuseHiddenNavFeature");
  });
});
