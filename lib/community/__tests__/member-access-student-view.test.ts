/**
 * requireCommunityMember × "Student view".
 *
 * The guard's default refusal — *"a leader hitting a member route as themselves
 * is NOT a member of their own community → 403"* — must be UNCHANGED for every
 * ambient session. The preview is the one narrow, explicitly-entered exception.
 *
 * Pinned here:
 *  - a live preview admits the viewer AS THEMSELVES (never as another member);
 *  - the real-membership path still wins and never consults the preview;
 *  - no preview ⇒ the 403 is byte-identical to before;
 *  - the preview is resolved against the LIVE SESSION user, not the acting id;
 *  - an impersonation suppresses the preview entirely (no composing).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  prisma: { brandMembership: { findUnique: vi.fn() } },
  resolveActingUserId: vi.fn(),
  resolveStudentView: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/community/acting-user", () => ({
  resolveActingUserId: mocks.resolveActingUserId,
}));
vi.mock("@/lib/community/student-view", () => ({
  resolveStudentView: mocks.resolveStudentView,
}));

import { requireCommunityMember } from "@/lib/community/member-access";

const COMMUNITY = "community-a";
const OWNER = "owner-1";
const PREVIEW_START = new Date("2026-07-24T12:00:00Z");

function seedActing(overrides: Record<string, unknown> = {}) {
  mocks.resolveActingUserId.mockResolvedValue({
    actingUserId: OWNER,
    sessionUserId: OWNER,
    scopeOrgId: null,
    impersonating: false,
    leaderId: null,
    error: null,
    ...overrides,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  seedActing();
  // Default: the caller has NO membership (the founder's real production shape).
  mocks.prisma.brandMembership.findUnique.mockResolvedValue(null);
  mocks.resolveStudentView.mockResolvedValue({ active: false });
});

describe("requireCommunityMember — student-view admission", () => {
  it("still 403s a non-member with NO preview (the default refusal is unchanged)", async () => {
    const res = await requireCommunityMember(COMMUNITY);
    expect(res.error).not.toBeNull();
    expect(res.error!.status).toBe(403);
    expect(res.memberId).toBeNull();
    expect(res.preview).toBe(false);
  });

  it("admits the viewer under a live preview, as THEMSELVES", async () => {
    mocks.resolveStudentView.mockResolvedValue({
      active: true,
      communityId: COMMUNITY,
      viewerUserId: OWNER,
      relation: "OWNER",
      joinedAt: PREVIEW_START,
    });
    const res = await requireCommunityMember(COMMUNITY);
    expect(res.error).toBeNull();
    expect(res.memberId).toBe(OWNER);
    expect(res.preview).toBe(true);
  });

  it("anchors joinedAt to the preview start (roadmap renders as a day-1 student)", async () => {
    mocks.resolveStudentView.mockResolvedValue({
      active: true,
      communityId: COMMUNITY,
      viewerUserId: OWNER,
      relation: "OWNER",
      joinedAt: PREVIEW_START,
    });
    const res = await requireCommunityMember(COMMUNITY);
    expect(res.joinedAt).toEqual(PREVIEW_START);
  });

  it("resolves the preview against the LIVE SESSION user, not the acting id", async () => {
    seedActing({ actingUserId: "acting-x", sessionUserId: "session-y" });
    await requireCommunityMember(COMMUNITY);
    expect(mocks.resolveStudentView).toHaveBeenCalledWith(COMMUNITY, "session-y");
  });

  it("does NOT consult the preview when a real membership exists (real data wins)", async () => {
    mocks.prisma.brandMembership.findUnique.mockResolvedValue({
      joinedAt: new Date("2026-01-01T00:00:00Z"),
    });
    const res = await requireCommunityMember(COMMUNITY);
    expect(res.error).toBeNull();
    expect(res.preview).toBe(false);
    expect(res.joinedAt).toEqual(new Date("2026-01-01T00:00:00Z"));
    expect(mocks.resolveStudentView).not.toHaveBeenCalled();
  });

  it("NEVER consults the preview while impersonating (a preview cannot compose with an identity swap)", async () => {
    seedActing({ impersonating: true, leaderId: COMMUNITY });
    const res = await requireCommunityMember(COMMUNITY);
    expect(mocks.resolveStudentView).not.toHaveBeenCalled();
    expect(res.error!.status).toBe(403);
  });
});
