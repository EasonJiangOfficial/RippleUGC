import { describe, it, expect, vi, beforeEach } from "vitest";
import { canUseEditing } from "@/lib/editor/editing-access";

const mockFindUnique = vi.hoisted(() => vi.fn());
const mockFindMany = vi.hoisted(() => vi.fn());
const mockAssignmentFindUnique = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findUnique: (...args: unknown[]) => mockFindUnique(...args) },
    editorAssignment: {
      findMany: (...args: unknown[]) => mockFindMany(...args),
      findUnique: (...args: unknown[]) => mockAssignmentFindUnique(...args),
    },
  },
}));

import {
  isEditorAssignedToCreator,
  resolveSendClipsAccess,
} from "@/lib/editor/editing-access";

/** One EditorAssignment row, as the resolver selects it. */
function row(editorUserId: string, name: string | null, brandId: string) {
  return { editorUserId, brandId, editor: { name } };
}

describe("canUseEditing", () => {
  it("allows Pro and Max without an assignment", () => {
    expect(canUseEditing("PRO", false)).toBe(true);
    expect(canUseEditing("MAX", false)).toBe(true);
    expect(canUseEditing("ULTRA", false)).toBe(true);
    expect(canUseEditing("ADMIN", false)).toBe(true);
  });

  it("blocks FREE with no assigned editor", () => {
    expect(canUseEditing("FREE", false)).toBe(false);
  });

  it("allows FREE when an org assigned an editor", () => {
    expect(canUseEditing("FREE", true)).toBe(true);
  });
});

describe("resolveSendClipsAccess", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFindUnique.mockResolvedValue({
      plan: "FREE",
      trialEndsAt: null,
      stripeSubscriptionId: null,
      trialDecisionMade: true,
    });
    mockFindMany.mockResolvedValue([]);
  });

  it("locks FREE with no assignment", async () => {
    const access = await resolveSendClipsAccess("c1");
    expect(access.allowed).toBe(false);
    expect(access.hasAssignedEditor).toBe(false);
    expect(access.label).toBe("Upload clips to your editor");
  });

  it("unlocks FREE with a named assigned editor", async () => {
    mockFindMany.mockResolvedValue([row("ed-sam", "Sam", "brand-a")]);
    const access = await resolveSendClipsAccess("c1");
    expect(access.allowed).toBe(true);
    expect(access.hasAssignedEditor).toBe(true);
    expect(access.label).toBe("Send clips to Sam");
  });

  it("unlocks Pro and uses the fallback when no editor name is known", async () => {
    mockFindUnique.mockResolvedValue({
      plan: "PRO",
      trialEndsAt: null,
      stripeSubscriptionId: "sub_1",
      trialDecisionMade: true,
    });
    const access = await resolveSendClipsAccess("c1");
    expect(access.allowed).toBe(true);
    expect(access.label).toBe("Upload clips to your editor");
  });
});

/**
 * ── A creator with editors in SEVERAL orgs ────────────────────────────────
 *
 * Owner, 2026-08-19: every assigned editor shows up on every send surface and
 * the creator picks. `brandId` therefore stopped NARROWING who counts; it only
 * chooses the DEFAULT. That is a deliberate widening, and it is only safe
 * because the server HAND_OFF widened on the same fact — see
 * `isEditorAssignedToCreator` below and app/api/posts/[id]/route.ts.
 */
describe("resolveSendClipsAccess — several orgs at once", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFindUnique.mockResolvedValue({
      plan: "FREE",
      trialEndsAt: null,
      stripeSubscriptionId: null,
      trialDecisionMade: true,
    });
    // Newest first, which is the order the resolver asks for.
    mockFindMany.mockResolvedValue([
      row("ed-riley", "Riley", "brand-b"),
      row("ed-sam", "Sam", "brand-a"),
    ]);
  });

  it("returns EVERY assigned editor, in any org", async () => {
    const access = await resolveSendClipsAccess("c1", "brand-a");
    expect(access.editors.map((e) => e.userId)).toEqual(["ed-riley", "ed-sam"]);
  });

  it("never narrows the query to one org — that is what would hide an editor", async () => {
    await resolveSendClipsAccess("c1", "brand-a");
    const where = mockFindMany.mock.calls[0][0].where;
    expect(where).toEqual({ creatorUserId: "c1" });
  });

  it("defaults to the editor assigned by the POST's own org", async () => {
    const access = await resolveSendClipsAccess("c1", "brand-a");
    expect(access.defaultEditorUserId).toBe("ed-sam");
    expect(access.label).toBe("Send clips to Sam");
  });

  it("falls back to the MOST RECENT assignment when the org has none", async () => {
    const access = await resolveSendClipsAccess("c1", "brand-zzz");
    expect(access.defaultEditorUserId).toBe("ed-riley");
    expect(access.label).toBe("Send clips to Riley");
  });

  it("a campaign-less post gets the most recent assignment too", async () => {
    const access = await resolveSendClipsAccess("c1");
    expect(access.defaultEditorUserId).toBe("ed-riley");
    expect(access.allowed).toBe(true);
  });
});

describe("isEditorAssignedToCreator — the server fence", () => {
  beforeEach(() => vi.clearAllMocks());

  it("reads the ASSIGNMENT ROW, not a seat or team-role flag", async () => {
    mockAssignmentFindUnique.mockResolvedValue({ id: "a1" });
    expect(await isEditorAssignedToCreator("c1", "ed-sam")).toBe(true);
    expect(mockAssignmentFindUnique.mock.calls[0][0].where).toEqual({
      editorUserId_creatorUserId: { editorUserId: "ed-sam", creatorUserId: "c1" },
    });
  });

  it("refuses an editor this creator is not assigned to", async () => {
    mockAssignmentFindUnique.mockResolvedValue(null);
    expect(await isEditorAssignedToCreator("c1", "ed-stranger")).toBe(false);
  });
});
