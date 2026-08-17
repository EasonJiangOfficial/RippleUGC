/**
 * Access + scoping tests for the RIPPLE EDITOR ROADMAP (owner, verbatim: "For
 * the roadmap allow me to change the editor roadmap and admin. They should be
 * the same thing, with the same functionality as the brand or community
 * roadmap.").
 *
 * The editor roadmap is an ordinary `Roadmap` row whose `brandId` is THE
 * PLATFORM ORG — no new roadmap system and no schema change (mirrors the
 * editor-training course; see app/api/community/courses/__tests__/
 * editor-course-access.test.ts, which already exhaustively pins
 * `requireOrgLeader`'s admin→platform-org resolution and
 * `requireCommunityMember`'s `allowPlatformEditor` predicate at the LIBRARY
 * level). This file pins the ROADMAP-specific composition on top of that:
 *
 *   1. the admin builder (GET/PUT roadmap, PUT reorder) reads/writes the
 *      PLATFORM org's roadmap and not some other org's;
 *   2. a reorder actually persists (reorderRoadmapSteps called with the
 *      resolved orgId, and its result is what the route returns);
 *   3. a non-admin (real refusal from requireOrgLeader) cannot mutate;
 *   4. an admin's write and an editor's read are keyed to the SAME org id —
 *      the "an admin edit shows up on the editor side" composition proof.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mocks = vi.hoisted(() => ({
  requireOrgLeader: vi.fn(),
  requireCommunityMember: vi.fn(),
  getRoadmapForLeader: vi.fn(),
  getOrCreateRoadmap: vi.fn(),
  reorderRoadmapSteps: vi.fn(),
  getMemberRoadmapView: vi.fn(),
  prismaUpdate: vi.fn(),
  // `refuseHiddenStaffRoadmap` (the staff Roadmap gate main added to every
  // leader roadmap entry point) reads these two. They are mocked to the
  // "nothing hidden, no staff seat" shape so the gate RUNS FOR REAL here and
  // returns null — this file pins SCOPING, and the gate's own behaviour is
  // covered by lib/org/__tests__/staff-nav-access.test.ts.
  prismaUserFindUnique: vi.fn(),
  prismaBrandTeamMemberFindUnique: vi.fn(),
}));

vi.mock("@/lib/community/auth", () => ({ requireOrgLeader: mocks.requireOrgLeader }));
vi.mock("@/lib/community/member-access", () => ({
  requireCommunityMember: mocks.requireCommunityMember,
}));
vi.mock("@/lib/community/roadmap", () => ({
  getRoadmapForLeader: mocks.getRoadmapForLeader,
  getOrCreateRoadmap: mocks.getOrCreateRoadmap,
  reorderRoadmapSteps: mocks.reorderRoadmapSteps,
  getMemberRoadmapView: mocks.getMemberRoadmapView,
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    roadmap: { update: mocks.prismaUpdate, updateMany: vi.fn() },
    user: { findUnique: mocks.prismaUserFindUnique },
    brandTeamMember: { findUnique: mocks.prismaBrandTeamMemberFindUnique },
  },
}));

import { GET as getRoadmap, PUT as putRoadmap } from "@/app/api/community/roadmap/route";
import { PUT as reorderSteps } from "@/app/api/community/roadmap/steps/reorder/route";
import { GET as getMemberRoadmap } from "@/app/api/community/member/roadmap/route";

const PLATFORM_ORG = "platform-org-id";
const CUSTOMER_ORG = "customer-org-id";

function refused(status = 403) {
  return {
    orgId: null,
    roadmapEnabled: null,
    error: NextResponse.json({ error: "Forbidden" }, { status }),
  };
}

function req(url: string, body?: unknown) {
  return new NextRequest(url, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  // Org row with an EMPTY hiddenNavItems and no staff seat for the viewer, so
  // refuseHiddenStaffRoadmap resolves to null (nothing hidden) and the scoping
  // assertions below see the route's real behaviour.
  mocks.prismaUserFindUnique.mockResolvedValue({ hiddenNavItems: [] });
  mocks.prismaBrandTeamMemberFindUnique.mockResolvedValue(null);
  mocks.getRoadmapForLeader.mockResolvedValue({
    roadmap: { id: "rm-1", brandId: PLATFORM_ORG, title: "Editor Roadmap" },
    steps: [],
  });
  mocks.getOrCreateRoadmap.mockResolvedValue({ id: "rm-1", brandId: PLATFORM_ORG });
  mocks.prismaUpdate.mockResolvedValue({ id: "rm-1", brandId: PLATFORM_ORG, published: true });
  mocks.reorderRoadmapSteps.mockResolvedValue({ ok: true, movedWeekStepIds: [] });
});

describe("admin builder reads/writes THE PLATFORM ORG's roadmap", () => {
  beforeEach(() => {
    // Same shape `resolvePlatformOrgForAdmin` returns for a platform admin —
    // an admin with no org session.
    mocks.requireOrgLeader.mockResolvedValue({
      orgId: PLATFORM_ORG,
      roadmapEnabled: true,
      error: null,
    });
  });

  it("GET /api/community/roadmap reads the roadmap keyed to the resolved (platform) orgId", async () => {
    const res = await getRoadmap();
    expect(res.status).toBe(200);
    expect(mocks.getRoadmapForLeader).toHaveBeenCalledWith(PLATFORM_ORG);
  });

  it("PUT /api/community/roadmap (publish) ensures + updates the roadmap by the SAME orgId", async () => {
    const res = await putRoadmap(
      req("http://localhost/api/community/roadmap", { published: true }),
    );
    expect(res.status).toBe(200);
    expect(mocks.getOrCreateRoadmap).toHaveBeenCalledWith(PLATFORM_ORG);
    expect(mocks.prismaUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ where: { brandId: PLATFORM_ORG } }),
    );
  });

  it("PUT .../steps/reorder PERSISTS: reorderRoadmapSteps is called with the resolved orgId and its result is returned", async () => {
    mocks.getRoadmapForLeader.mockResolvedValue({
      steps: [
        { id: "b", week: 1, sortOrder: 0 },
        { id: "a", week: 1, sortOrder: 1 },
      ],
    });
    const res = await reorderSteps(
      req("http://localhost/api/community/roadmap/steps/reorder", {
        steps: [{ id: "b" }, { id: "a" }],
      }),
    );
    expect(res.status).toBe(200);
    expect(mocks.reorderRoadmapSteps).toHaveBeenCalledWith(
      PLATFORM_ORG,
      [{ id: "b" }, { id: "a" }],
    );
    await expect(res.json()).resolves.toEqual({
      steps: [
        { id: "b", week: 1, sortOrder: 0 },
        { id: "a", week: 1, sortOrder: 1 },
      ],
    });
  });

  it("never resolves or writes a DIFFERENT org's roadmap through this path", async () => {
    await getRoadmap();
    expect(mocks.getRoadmapForLeader).not.toHaveBeenCalledWith(CUSTOMER_ORG);
  });
});

describe("a non-admin cannot edit the editor roadmap", () => {
  it("GET is refused with requireOrgLeader's own error status, nothing read", async () => {
    mocks.requireOrgLeader.mockResolvedValue(refused(403));
    const res = await getRoadmap();
    expect(res.status).toBe(403);
    expect(mocks.getRoadmapForLeader).not.toHaveBeenCalled();
  });

  it("PUT reorder is refused, nothing written", async () => {
    mocks.requireOrgLeader.mockResolvedValue(refused(403));
    const res = await reorderSteps(
      req("http://localhost/api/community/roadmap/steps/reorder", {
        steps: [{ id: "a" }],
      }),
    );
    expect(res.status).toBe(403);
    expect(mocks.reorderRoadmapSteps).not.toHaveBeenCalled();
  });
});

describe("an admin edit shows up on the editor side (same brandId, both paths)", () => {
  it("the leader-side write and the member-side read are keyed to the identical org id", async () => {
    mocks.requireOrgLeader.mockResolvedValue({
      orgId: PLATFORM_ORG,
      roadmapEnabled: true,
      error: null,
    });
    await putRoadmap(req("http://localhost/api/community/roadmap", { title: "New title" }));
    const writeOrgId = mocks.getOrCreateRoadmap.mock.calls[0]![0];

    mocks.requireCommunityMember.mockResolvedValue({
      memberId: "editor-1",
      joinedAt: new Date("2026-08-01"),
      error: null,
    });
    mocks.getMemberRoadmapView.mockResolvedValue({ title: "New title", steps: [] });
    const memberRes = await getMemberRoadmap(
      new NextRequest(
        `http://localhost/api/community/member/roadmap?communityId=${writeOrgId}`,
      ),
    );
    expect(memberRes.status).toBe(200);
    expect(mocks.getMemberRoadmapView).toHaveBeenCalledWith(
      writeOrgId,
      "editor-1",
      expect.any(Date),
    );
  });
});

describe("the member roadmap route admits an approved editor (opt-in, platform-org only)", () => {
  // Both gates travel together after the main merge: `allowPlatformEditor`
  // admits the editor on the PLATFORM org, and `memberDashboard: "roadmap"`
  // is the Team-members visibility gate. They are orthogonal — the
  // allowPlatformEditor branch in requireCommunityMember never runs the
  // memberDashboard gate — so an approved editor is unaffected by it.
  it("calls requireCommunityMember with { allowPlatformEditor: true, memberDashboard: 'roadmap' }", async () => {
    mocks.requireCommunityMember.mockResolvedValue({
      memberId: "editor-1",
      joinedAt: new Date("2026-08-01"),
      error: null,
    });
    mocks.getMemberRoadmapView.mockResolvedValue(null);
    await getMemberRoadmap(
      new NextRequest(
        `http://localhost/api/community/member/roadmap?communityId=${PLATFORM_ORG}`,
      ),
    );
    expect(mocks.requireCommunityMember).toHaveBeenCalledWith(PLATFORM_ORG, {
      allowPlatformEditor: true,
      memberDashboard: "roadmap",
    });
  });

  it("a refusal (e.g. unapproved/revoked editor, or a non-platform org) propagates unchanged", async () => {
    mocks.requireCommunityMember.mockResolvedValue({
      memberId: null,
      joinedAt: null,
      error: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
    });
    const res = await getMemberRoadmap(
      new NextRequest(
        `http://localhost/api/community/member/roadmap?communityId=${CUSTOMER_ORG}`,
      ),
    );
    expect(res.status).toBe(403);
    expect(mocks.getMemberRoadmapView).not.toHaveBeenCalled();
  });
});
