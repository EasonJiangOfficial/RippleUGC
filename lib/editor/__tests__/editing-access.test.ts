import { describe, it, expect, vi, beforeEach } from "vitest";
import { canUseEditing } from "@/lib/editor/editing-access";

const mockFindUnique = vi.hoisted(() => vi.fn());
const mockFindFirst = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findUnique: (...args: unknown[]) => mockFindUnique(...args) },
    editorAssignment: {
      findFirst: (...args: unknown[]) => mockFindFirst(...args),
    },
  },
}));

import { resolveSendClipsAccess } from "@/lib/editor/editing-access";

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
    mockFindFirst.mockResolvedValue(null);
  });

  it("locks FREE with no assignment", async () => {
    const access = await resolveSendClipsAccess("c1");
    expect(access.allowed).toBe(false);
    expect(access.hasAssignedEditor).toBe(false);
    expect(access.label).toBe("Upload clips to your editor");
  });

  it("unlocks FREE with a named assigned editor", async () => {
    mockFindFirst.mockResolvedValue({ editor: { name: "Sam" } });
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
