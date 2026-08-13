/**
 * LENS PARITY + AUTH SENTINEL for the leader roadmap check-off routes —
 *   POST /api/community/creators/[id]/roadmap/steps/[stepId]/check
 *   POST /api/brand/creators/[id]/roadmap/steps/[stepId]/check
 * Mirrors app/api/__tests__/member-ops-lens-parity.test.ts for the SAME
 * family of thin thin-wrapper-over-shared-handler routes.
 *
 * Pins the two things the route files themselves own (the actual scoped
 * write + every refusal live in lib/community/roadmap-leader-check.ts, its
 * own suite: lib/community/__tests__/roadmap-leader-check.test.ts):
 *  1. AUTH DOES NOT MERGE — each route calls ONLY its own leader guard
 *     (`requireCommunityLeader` vs `requireBrandSession`, never
 *     `requireCommunityMember` — that resolves the SESSION user's own
 *     membership, exactly the wrong check for "complete on someone else's
 *     behalf") and returns that guard's error verbatim without ever reaching
 *     the shared handler. Since a PLAIN community member/creator has no
 *     OWNER/MANAGER `BrandTeamMember` row, `requireCommunityLeader` denies
 *     them — this is the proof that "a plain member cannot complete another
 *     member's step" via this route.
 *  2. The org id is SERVER-RESOLVED (from the guard) and the acting leader's
 *     id is passed through as attribution — nothing from the request can
 *     influence either, so a request body can't spoof a different org or a
 *     different "completed by" identity.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mockRequireBrand = vi.fn();
const mockRequireCommunity = vi.fn();
const mockHandle = vi.fn();

vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: () => mockRequireBrand(),
}));
vi.mock("@/lib/community/auth", () => ({
  requireCommunityLeader: () => mockRequireCommunity(),
}));
vi.mock("@/lib/community/roadmap-leader-check", () => ({
  handleLeaderCompleteRoadmapStep: (...a: unknown[]) => mockHandle(...a),
}));

import { POST as communityCheck } from "@/app/api/community/creators/[id]/roadmap/steps/[stepId]/check/route";
import { POST as brandCheck } from "@/app/api/brand/creators/[id]/roadmap/steps/[stepId]/check/route";

const BRAND_ID = "brand-1";
const COMMUNITY_ID = "comm-1";
const MEMBER = "member-1";
const STEP = "step-1";

const params = () => ({ params: Promise.resolve({ id: MEMBER, stepId: STEP }) });
const req = () => new NextRequest("https://app/x", { method: "POST" });

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireBrand.mockResolvedValue({ brandId: BRAND_ID, userId: "leader-b", error: null });
  mockRequireCommunity.mockResolvedValue({
    communityId: COMMUNITY_ID,
    userId: "leader-c",
    error: null,
  });
  mockHandle.mockResolvedValue(NextResponse.json({ completed: true }));
});

describe("community leader roadmap check-off route", () => {
  it("delegates with the server-resolved community org id and the acting leader's id", async () => {
    await communityCheck(req(), params());
    expect(mockHandle).toHaveBeenCalledWith(
      { orgKind: "community", orgId: COMMUNITY_ID, memberId: MEMBER },
      STEP,
      "leader-c",
    );
  });

  it("uses ONLY requireCommunityLeader — never requireBrandSession, never requireCommunityMember", async () => {
    await communityCheck(req(), params());
    expect(mockRequireCommunity).toHaveBeenCalled();
    expect(mockRequireBrand).not.toHaveBeenCalled();
  });

  it("a plain member (not a leader) is refused verbatim — the shared handler is never reached", async () => {
    // requireCommunityLeader denies anyone without a true OWNER/MANAGER seat —
    // this is exactly what a plain community member/creator gets.
    mockRequireCommunity.mockResolvedValue({
      error: NextResponse.json({ error: "Community access required" }, { status: 403 }),
    });

    const res = await communityCheck(req(), params());

    expect(res.status).toBe(403);
    expect(mockHandle).not.toHaveBeenCalled();
  });
});

describe("brand leader roadmap check-off route", () => {
  it("delegates with the server-resolved brand org id and the acting leader's id", async () => {
    await brandCheck(req(), params());
    expect(mockHandle).toHaveBeenCalledWith(
      { orgKind: "brand", orgId: BRAND_ID, memberId: MEMBER },
      STEP,
      "leader-b",
    );
  });

  it("uses ONLY requireBrandSession — never requireCommunityLeader", async () => {
    await brandCheck(req(), params());
    expect(mockRequireBrand).toHaveBeenCalled();
    expect(mockRequireCommunity).not.toHaveBeenCalled();
  });

  it("a denied session is refused verbatim — the shared handler is never reached", async () => {
    mockRequireBrand.mockResolvedValue({
      error: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
    });

    const res = await brandCheck(req(), params());

    expect(res.status).toBe(403);
    expect(mockHandle).not.toHaveBeenCalled();
  });
});

describe("the two lenses stay isolated", () => {
  it("neither route's org id can be confused with the other's", async () => {
    await communityCheck(req(), params());
    await brandCheck(req(), params());

    const scopes = mockHandle.mock.calls.map((c) => c[0]);
    expect(scopes).toEqual([
      { orgKind: "community", orgId: COMMUNITY_ID, memberId: MEMBER },
      { orgKind: "brand", orgId: BRAND_ID, memberId: MEMBER },
    ]);
  });
});
