/**
 * LENS PARITY + AUTH SENTINEL for the leader roadmap check-off routes —
 *   POST /api/community/creators/[id]/roadmap/steps/[stepId]/check
 *   POST /api/brand/creators/[id]/roadmap/steps/[stepId]/check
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
  handleLeaderToggleRoadmapStep: (...a: unknown[]) => mockHandle(...a),
}));

import { POST as communityCheck } from "@/app/api/community/creators/[id]/roadmap/steps/[stepId]/check/route";
import { POST as brandCheck } from "@/app/api/brand/creators/[id]/roadmap/steps/[stepId]/check/route";

const BRAND_ID = "brand-1";
const COMMUNITY_ID = "comm-1";
const MEMBER = "member-1";
const STEP = "step-1";

const params = () => ({ params: Promise.resolve({ id: MEMBER, stepId: STEP }) });
const req = () =>
  new NextRequest("https://app/x", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ completed: true }),
  });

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
  it("delegates with the server-resolved community org id", async () => {
    await communityCheck(req(), params());
    expect(mockHandle).toHaveBeenCalledWith(
      expect.anything(),
      { orgKind: "community", orgId: COMMUNITY_ID, memberId: MEMBER },
      STEP,
    );
  });

  it("a plain member (not a leader) is 403 — the shared handler is never reached", async () => {
    mockRequireCommunity.mockResolvedValue({
      error: NextResponse.json({ error: "Community access required" }, { status: 403 }),
    });
    const res = await communityCheck(req(), params());
    expect(res.status).toBe(403);
    expect(mockHandle).not.toHaveBeenCalled();
  });
});

describe("brand leader roadmap check-off route", () => {
  it("delegates with the server-resolved brand org id", async () => {
    await brandCheck(req(), params());
    expect(mockHandle).toHaveBeenCalledWith(
      expect.anything(),
      { orgKind: "brand", orgId: BRAND_ID, memberId: MEMBER },
      STEP,
    );
  });

  it("an outsider is 403 — the shared handler is never reached", async () => {
    mockRequireBrand.mockResolvedValue({
      error: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
    });
    const res = await brandCheck(req(), params());
    expect(res.status).toBe(403);
    expect(mockHandle).not.toHaveBeenCalled();
  });
});
