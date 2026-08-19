/**
 * GUARD: the "course" MEMBER BLOCK is a MASTER toggle, enforced at the SERVER.
 *
 * Owner, 2026-08-08: "allow managers to turn off or on what blocks students
 * see". Most member blocks are payload-only (their data is dropped from
 * /members-view). "course" is the one MASTER-kind block: switching it off drops
 * the member Course TAB *and* takes every member-facing course route out of
 * effect, because a tab hidden while its APIs still answer is a privacy setting
 * anyone can defeat with a saved URL.
 *
 * The gate lives in the ONE shared member guard
 * (lib/community/member-access.ts `requireCommunityMember(id, { block })`), so
 * every member course route inherits it by passing one option — there is no
 * per-route copy to drift.
 *
 * ORDERING is load-bearing and pinned here: membership is checked BEFORE the
 * block, so a non-member never learns which blocks an org hides (the same
 * ordering `requireCommunityMemberForOpportunities` uses for its flag).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { stripComments } from "@/__tests__/design/strip-comments";

const mocks = vi.hoisted(() => ({
  prisma: {
    user: { findUnique: vi.fn() },
    brandMembership: { findUnique: vi.fn() },
  },
  resolveActingUserId: vi.fn(),
  resolveStudentView: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/community/acting-user", () => ({
  resolveActingUserId: () => mocks.resolveActingUserId(),
}));
vi.mock("@/lib/community/student-view", () => ({
  resolveStudentView: (...a: unknown[]) => mocks.resolveStudentView(...a),
}));

import { requireCommunityMember } from "@/lib/community/member-access";

const COMMUNITY = "community-1";
const MEMBER = "member-1";

function seedMember() {
  mocks.resolveActingUserId.mockResolvedValue({
    actingUserId: MEMBER,
    sessionUserId: MEMBER,
    impersonating: false,
    leaderId: null,
    error: null,
  });
  mocks.prisma.brandMembership.findUnique.mockResolvedValue({
    joinedAt: new Date("2026-01-01T00:00:00Z"),
  });
  mocks.resolveStudentView.mockResolvedValue({ active: false });
}

function seedOrg(row: Record<string, unknown> | null) {
  mocks.prisma.user.findUnique.mockResolvedValue(row);
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("requireCommunityMember — no block option (every existing call site)", () => {
  it("reads NO org row at all, so existing query profiles are unchanged", async () => {
    seedMember();
    const result = await requireCommunityMember(COMMUNITY);
    expect(result.error).toBeNull();
    expect(result.memberId).toBe(MEMBER);
    expect(mocks.prisma.user.findUnique).not.toHaveBeenCalled();
  });
});

describe("requireCommunityMember — { block: 'course' }", () => {
  it("admits a member when the block is ON (pristine org)", async () => {
    seedMember();
    seedOrg({ hiddenMemberBlocks: [], showMemberCommunityAnalytics: true });
    const result = await requireCommunityMember(COMMUNITY, { block: "course" });
    expect(result.error).toBeNull();
    expect(result.memberId).toBe(MEMBER);
  });

  it("404s a member when the manager switched the Course block OFF", async () => {
    seedMember();
    seedOrg({ hiddenMemberBlocks: ["course"], showMemberCommunityAnalytics: true });
    const result = await requireCommunityMember(COMMUNITY, { block: "course" });
    expect(result.memberId).toBeNull();
    expect(result.error?.status).toBe(404);
    expect(await result.error?.json()).toEqual({ error: "course_hidden" });
  });

  it("the coarse analytics master does NOT hide the Course block", async () => {
    // `course` is deliberately outside ANALYTICS_MASTER_BLOCK_KEYS — a manager
    // who hid community analytics did not thereby hide their course.
    seedMember();
    seedOrg({ hiddenMemberBlocks: [], showMemberCommunityAnalytics: false });
    const result = await requireCommunityMember(COMMUNITY, { block: "course" });
    expect(result.error).toBeNull();
  });

  it("an unknown stored key never hides anything", async () => {
    seedMember();
    seedOrg({ hiddenMemberBlocks: ["kourse"], showMemberCommunityAnalytics: true });
    const result = await requireCommunityMember(COMMUNITY, { block: "course" });
    expect(result.error).toBeNull();
  });

  it("fails OPEN when the org row cannot be read (never invents a hide)", async () => {
    seedMember();
    seedOrg(null);
    const result = await requireCommunityMember(COMMUNITY, { block: "course" });
    expect(result.error).toBeNull();
  });

  it("a NON-member is 403 and the org's block state is never read", async () => {
    seedMember();
    mocks.prisma.brandMembership.findUnique.mockResolvedValue(null);
    mocks.resolveStudentView.mockResolvedValue({ active: false });
    seedOrg({ hiddenMemberBlocks: ["course"] });
    const result = await requireCommunityMember(COMMUNITY, { block: "course" });
    expect(result.error?.status).toBe(403);
    // Membership is checked FIRST — a non-member learns nothing about blocks.
    expect(mocks.prisma.user.findUnique).not.toHaveBeenCalled();
  });

  it("STUDENT VIEW honours the block too (the preview must not lie)", async () => {
    seedMember();
    mocks.prisma.brandMembership.findUnique.mockResolvedValue(null);
    mocks.resolveStudentView.mockResolvedValue({
      active: true,
      viewerUserId: "leader-1",
      joinedAt: new Date("2026-01-01T00:00:00Z"),
    });
    seedOrg({ hiddenMemberBlocks: ["course"] });
    const result = await requireCommunityMember(COMMUNITY, { block: "course" });
    expect(result.error?.status).toBe(404);
  });

  it("STUDENT VIEW is admitted when the block is ON", async () => {
    seedMember();
    mocks.prisma.brandMembership.findUnique.mockResolvedValue(null);
    mocks.resolveStudentView.mockResolvedValue({
      active: true,
      viewerUserId: "leader-1",
      joinedAt: new Date("2026-01-01T00:00:00Z"),
    });
    seedOrg({ hiddenMemberBlocks: [] });
    const result = await requireCommunityMember(COMMUNITY, { block: "course" });
    expect(result.error).toBeNull();
    expect(result.preview).toBe(true);
  });
});

// ── SOURCE GUARD: every member-facing course route passes the block option. ──
// Comments are stripped first: a route that only MENTIONS the gate in prose
// must not satisfy this.
describe("every member-facing course route is gated", () => {
  // The three lesson routes serve BOTH collections off the same Course tables,
  // so their block is derived from the row's kind (memberBlockForCourseKind ->
  // "course" | "recorded-calls", both MASTER blocks). The two collection routes
  // are single-kind and still name their block literally.
  const MEMBER_COURSE_ROUTES: [rel: string, expected: string][] = [
    ["app/api/community/member/course/route.ts", 'block: "course"'],
    [
      "app/api/community/member/recorded-calls/route.ts",
      'block: "recorded-calls"',
    ],
    [
      "app/api/community/courses/lessons/[id]/play/route.ts",
      "block: memberBlockForCourseKind(",
    ],
    [
      "app/api/community/courses/lessons/[id]/progress/route.ts",
      "block: memberBlockForCourseKind(",
    ],
    [
      "app/api/community/courses/lessons/[id]/finish/route.ts",
      "block: memberBlockForCourseKind(",
    ],
  ];

  it("the derived route list is non-empty (this guard can fail)", () => {
    expect(MEMBER_COURSE_ROUTES.length).toBeGreaterThan(0);
  });

  for (const [rel, expected] of MEMBER_COURSE_ROUTES) {
    it(`${rel} passes ${expected}`, () => {
      const src = stripComments(
        readFileSync(path.join(process.cwd(), rel), "utf8"),
      );
      expect(src.includes(expected)).toBe(true);
    });
  }

  it("the play route collapses the block 404 into its lesson-not-found body", () => {
    // Otherwise `course_hidden` becomes an oracle for which OTHER communities
    // have hidden their course — a strictly wider leak than the J3-2 existence
    // oracle this route already had to close.
    const src = stripComments(
      readFileSync(
        path.join(process.cwd(), "app/api/community/courses/lessons/[id]/play/route.ts"),
        "utf8",
      ),
    );
    expect(src.includes("error.status === 404")).toBe(true);
    expect(src.includes('"Lesson not found"')).toBe(true);
  });
});
