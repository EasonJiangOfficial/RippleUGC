import { beforeEach, describe, expect, it, vi } from "vitest";

const f = vi.hoisted(() => ({
  session: vi.fn(),
  find: vi.fn(),
  roadmap: vi.fn(),
  effective: vi.fn(),
  acting: vi.fn(),
  redirect: vi.fn((path: string) => { throw new Error(`REDIRECT:${path}`); }),
}));
vi.mock("next-auth", () => ({ getServerSession: f.session }));
vi.mock("next/navigation", () => ({ redirect: f.redirect }));
vi.mock("@/lib/prisma", () => ({ prisma: { user: { findUnique: f.find } } }));
vi.mock("@/lib/admin/effective-user", () => ({ resolveEffectiveSession: f.effective }));
vi.mock("@/lib/creator/onboarding-roadmap", () => ({ getCreatorOnboardingRoadmap: f.roadmap }));
vi.mock("@/lib/community/acting-user", () => ({
  resolveActingUserId: f.acting,
}));
vi.mock("@/lib/admin/impersonation", () => ({ guardAdminImpersonation: async () => false }));
vi.mock("@/components/creator/CreatorRoadmapPageBody", () => ({ CreatorRoadmapPageBody: () => null }));

import CreatorRoadmapPage from "@/app/roadmap/page";

beforeEach(() => {
  vi.clearAllMocks();
  f.session.mockResolvedValue({ user: { id: "u1", role: "CREATOR", teamMemberships: [] } });
  f.effective.mockResolvedValue({ userId: "u1" });
  f.acting.mockResolvedValue({ actingUserId: "u1", impersonating: false });
  f.find.mockResolvedValue({ role: "CREATOR", isCreatorEnabled: false, teamMemberships: [] });
  f.roadmap.mockResolvedValue({ steps: [] });
});

describe("creator roadmap identity", () => {
  it("uses the validated admin act-as creator target instead of an editor admin's own seat", async () => {
    f.session.mockResolvedValue({ user: { id: "admin-editor" } });
    f.effective.mockResolvedValue({ userId: "creator-target", actingAsTarget: true });
    f.acting.mockResolvedValue({ actingUserId: "creator-target", impersonating: false });
    f.find.mockResolvedValue({ role: "CREATOR", teamMemberships: [] });
    await CreatorRoadmapPage({});
    expect(f.find).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "creator-target" } }));
    expect(f.roadmap).toHaveBeenCalledWith("creator-target");
  });
  it.each(["EDITOR", "HEAD_EDITOR"])("sends a fresh %s seat to the editor workspace before loading creator content", async role => {
    f.find.mockResolvedValue({ role: "CREATOR", isCreatorEnabled: false, teamMemberships: [{ role }] });
    await expect(CreatorRoadmapPage({})).rejects.toThrow("REDIRECT:/auth/editor-refresh");
    expect(f.roadmap).not.toHaveBeenCalled();
  });

  it("uses fresh seats when the JWT lacks a newly granted editor seat", async () => {
    f.find.mockResolvedValue({ role: "CREATOR", isCreatorEnabled: false, teamMemberships: [{ role: "EDITOR" }] });
    await expect(CreatorRoadmapPage({})).rejects.toThrow("REDIRECT:/auth/editor-refresh");
  });

  it("keeps a creator on their checklist", async () => {
    await CreatorRoadmapPage({});
    expect(f.roadmap).toHaveBeenCalledWith("u1");
  });

  it("excludes an editor with creator opt-in", async () => {
    f.find.mockResolvedValue({ role: "CREATOR", isCreatorEnabled: true, teamMemberships: [{ role: "EDITOR" }] });
    await expect(CreatorRoadmapPage({})).rejects.toThrow("REDIRECT:/auth/editor-refresh");
    expect(f.roadmap).not.toHaveBeenCalled();
  });
});
