/**
 * ⛔ THE ONE THING THIS FEATURE COULD GET CATASTROPHICALLY WRONG.
 *
 * `EditorProfile` is brand new. EVERY editor working today was seated by
 * `TeamInvite` and has NO ROW in that table. A gate written the obvious way —
 * `if (!profile?.onboardingCompletedAt) block` — LOCKS OUT THE ENTIRE EXISTING
 * EDITOR ROSTER the moment it deploys, silently, on the first request each of
 * them makes.
 *
 * The correct predicate blocks ONLY `profile !== null && status === "APPROVED"
 * && onboardingCompletedAt === null`. An ABSENT ROW IS ALWAYS ALLOWED.
 *
 * If you are reading this because the suite went red: do NOT "fix" it by
 * changing the assertion. The assertion is the requirement.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockGetServerSession = vi.hoisted(() => vi.fn());
const mockResolveEffectiveSession = vi.hoisted(() => vi.fn());
const mockTeamMemberFindMany = vi.hoisted(() => vi.fn());
const mockAssignmentFindMany = vi.hoisted(() => vi.fn());
const mockEditorProfileFindUnique = vi.hoisted(() => vi.fn());

vi.mock("next-auth", () => ({
  getServerSession: (...args: unknown[]) => mockGetServerSession(...args),
}));
vi.mock("@/lib/auth", () => ({ authOptions: {} }));
vi.mock("@/lib/admin/effective-user", () => ({
  resolveEffectiveSession: (...args: unknown[]) =>
    mockResolveEffectiveSession(...args),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    brandTeamMember: {
      findMany: (...args: unknown[]) => mockTeamMemberFindMany(...args),
    },
    editorAssignment: {
      findMany: (...args: unknown[]) => mockAssignmentFindMany(...args),
    },
    editorProfile: {
      findUnique: (...args: unknown[]) => mockEditorProfileFindUnique(...args),
    },
  },
}));

import { requireEditor, editorOnboardingBlocks } from "@/lib/editor/auth";

const EDITOR = "editor-seated-by-team-invite";
const ORG = "org-a";

beforeEach(() => {
  vi.clearAllMocks();
  mockGetServerSession.mockResolvedValue({ user: { id: EDITOR } });
  mockResolveEffectiveSession.mockResolvedValue({
    session: { user: { id: EDITOR } },
  });
  mockTeamMemberFindMany.mockResolvedValue([
    { brandId: ORG, role: "EDITOR", brand: { isPlatformOrg: false } },
  ]);
  mockAssignmentFindMany.mockResolvedValue([]);
});

describe("an editor seated the OLD way (no EditorProfile row) can still work", () => {
  it("requireEditor SUCCEEDS for an editor with NO EditorProfile row", async () => {
    // This is every editor on production the day this ships.
    mockEditorProfileFindUnique.mockResolvedValue(null);

    const result = await requireEditor();

    expect(result.error).toBeNull();
    expect(result.userId).toBe(EDITOR);
    expect(result.brandIds).toEqual([ORG]);
  });

  it("still succeeds when the EditorProfile read THROWS (a blip is not a lockout)", async () => {
    mockEditorProfileFindUnique.mockRejectedValue(new Error("db down"));

    const result = await requireEditor();

    expect(result.error).toBeNull();
  });

  it("the predicate itself says an absent profile does not block", () => {
    expect(editorOnboardingBlocks(null)).toBe(false);
    expect(editorOnboardingBlocks(undefined)).toBe(false);
  });
});

describe("the gate blocks ONLY an approved applicant who has not onboarded", () => {
  it("403s an APPROVED profile with a null onboardingCompletedAt", async () => {
    mockEditorProfileFindUnique.mockResolvedValue({
      status: "APPROVED",
      onboardingCompletedAt: null,
    });

    const result = await requireEditor();

    expect(result.error).not.toBeNull();
    expect(result.error?.status).toBe(403);
  });

  it("lets an APPROVED profile through once onboarding is stamped", async () => {
    mockEditorProfileFindUnique.mockResolvedValue({
      status: "APPROVED",
      onboardingCompletedAt: new Date("2026-08-20T00:00:00Z"),
    });

    expect((await requireEditor()).error).toBeNull();
  });

  it.each(["PENDING", "REJECTED", "REVOKED"])(
    "does NOT block a seated editor whose profile is %s (they keep the seat they already hold)",
    async (status) => {
      // An existing editor who fills in the self-serve form must not lose
      // access while the application sits in the queue.
      mockEditorProfileFindUnique.mockResolvedValue({
        status,
        onboardingCompletedAt: null,
      });

      expect((await requireEditor()).error).toBeNull();
    },
  );
});

describe("the onboarding surface itself is exempt, or the gate is a deadlock", () => {
  it("allowIncompleteOnboarding lets a blocked editor through WITHOUT reading the profile", async () => {
    mockEditorProfileFindUnique.mockResolvedValue({
      status: "APPROVED",
      onboardingCompletedAt: null,
    });

    const result = await requireEditor({ allowIncompleteOnboarding: true });

    expect(result.error).toBeNull();
    expect(mockEditorProfileFindUnique).not.toHaveBeenCalled();
  });
});
