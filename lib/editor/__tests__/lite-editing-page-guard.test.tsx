/**
 * /editing lets a LITE creator with an assigned editor in (owner, 2026-10-21:
 * *"keep everythign about editors the same only availbe on max and pro plan
 * unless assigned an editor"*).
 *
 * Only the leaves are mocked (session, acting user, Prisma, the page-access
 * resolver, the view), so the page's own guard chain runs for real. On the
 * pre-2026-10-21 page the plan-only lock ran first and sent this creator to
 * /billing.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`);
  }),
  session: vi.fn(),
  acting: vi.fn(),
  effective: vi.fn(),
  pageAccess: vi.fn(),
  userFindUnique: vi.fn(),
  assignmentFindFirst: vi.fn(),
  stamp: vi.fn(),
}));

vi.mock("next/navigation", () => ({ redirect: (url: string) => m.redirect(url) }));
vi.mock("next-auth", () => ({ getServerSession: (...a: unknown[]) => m.session(...a) }));
vi.mock("@/lib/auth", () => ({ authOptions: {} }));
vi.mock("@/lib/community/acting-user", () => ({ resolveActingUserId: (...a: unknown[]) => m.acting(...a) }));
vi.mock("@/lib/admin/effective-user", () => ({ resolveEffectiveSession: (...a: unknown[]) => m.effective(...a) }));
vi.mock("@/lib/editor/editing-page-access", () => ({ resolveEditingPageAccess: (...a: unknown[]) => m.pageAccess(...a) }));
vi.mock("@/lib/creator/editing-visit", () => ({ markEditingVisited: (...a: unknown[]) => m.stamp(...a) }));
vi.mock("@/components/creator-editing/EditingQueueView", () => ({ EditingQueueView: () => null }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findUnique: (...a: unknown[]) => m.userFindUnique(...a) },
    editorAssignment: { findFirst: (...a: unknown[]) => m.assignmentFindFirst(...a) },
  },
}));

import EditingPage from "@/app/editing/page";
import { redirectIfLiteEditingLocked } from "@/lib/editor/require-lite-editing";

const LITE_USER = {
  plan: "LITE",
  trialEndsAt: null,
  stripeSubscriptionId: "sub_lite",
  trialDecisionMade: true,
  autoEditingEnabled: true,
};

beforeEach(() => {
  vi.clearAllMocks();
  m.session.mockResolvedValue({ user: { id: "lite-1" } });
  m.acting.mockResolvedValue({ actingUserId: "lite-1", error: null });
  m.effective.mockResolvedValue({ userId: "lite-1" });
  m.userFindUnique.mockResolvedValue(LITE_USER);
});

describe("/editing for a LITE creator", () => {
  it("lets a LITE creator with an EditorAssignment in", async () => {
    m.assignmentFindFirst.mockResolvedValue({ id: "assign-1" });
    m.pageAccess.mockResolvedValue({ visible: true, hasAssignedEditor: true, poolEligible: false });
    await expect(EditingPage()).resolves.toBeTruthy();
    expect(m.redirect).not.toHaveBeenCalled();
    expect(m.stamp).toHaveBeenCalledWith("lite-1");
  });

  it("still bounces a LITE creator with no editor", async () => {
    m.assignmentFindFirst.mockResolvedValue(null);
    m.pageAccess.mockResolvedValue({ visible: false, hasAssignedEditor: false, poolEligible: false });
    await expect(EditingPage()).rejects.toThrow(/NEXT_REDIRECT/);
    expect(m.stamp).not.toHaveBeenCalled();
  });
});

describe("redirectIfLiteEditingLocked takes the assignment into account", () => {
  it("does not redirect a LITE creator with an assigned editor", async () => {
    m.assignmentFindFirst.mockResolvedValue({ id: "assign-1" });
    await expect(redirectIfLiteEditingLocked()).resolves.toBeUndefined();
    expect(m.assignmentFindFirst).toHaveBeenCalledWith({ where: { creatorUserId: "lite-1" }, select: { id: true } });
  });

  it("redirects a LITE creator with no editor to /billing", async () => {
    m.assignmentFindFirst.mockResolvedValue(null);
    await expect(redirectIfLiteEditingLocked()).rejects.toThrow("NEXT_REDIRECT:/billing");
  });

  it("never looks up an assignment for a PRO creator", async () => {
    m.userFindUnique.mockResolvedValue({ ...LITE_USER, plan: "PRO", stripeSubscriptionId: "sub_pro" });
    await expect(redirectIfLiteEditingLocked()).resolves.toBeUndefined();
    expect(m.assignmentFindFirst).not.toHaveBeenCalled();
  });
});
