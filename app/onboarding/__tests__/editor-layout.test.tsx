import { beforeEach, expect, it, vi } from "vitest";

const f = vi.hoisted(() => ({
  session: vi.fn(),
  find: vi.fn(),
  effective: vi.fn(),
  redirect: vi.fn((path: string) => { throw new Error(`REDIRECT:${path}`); }),
}));
vi.mock("next-auth", () => ({ getServerSession: f.session }));
vi.mock("next/navigation", () => ({ redirect: f.redirect }));
vi.mock("@/lib/prisma", () => ({ prisma: { user: { findUnique: f.find } } }));
vi.mock("@/lib/admin/effective-user", () => ({ resolveEffectiveSession: f.effective }));

import OnboardingLayout from "@/app/onboarding/layout";

beforeEach(() => {
  vi.clearAllMocks();
  f.session.mockResolvedValue({ user: { id: "u1" } });
  f.effective.mockResolvedValue({ userId: "u1" });
  f.find.mockResolvedValue({ role: "CREATOR", isCreatorEnabled: false, teamMemberships: [{ role: "EDITOR" }] });
});

it("keeps an editor with stale session claims out of creator onboarding", async () => {
  await expect(OnboardingLayout({ children: "creator tutorial" })).rejects.toThrow("REDIRECT:/auth/editor-refresh");
});

it.each(["EDITOR", "HEAD_EDITOR"])("excludes %s even with creator access", async role => {
  f.find.mockResolvedValue({ role: "CREATOR", isCreatorEnabled: true, teamMemberships: [{ role }] });
  await expect(OnboardingLayout({ children: "creator tutorial" })).rejects.toThrow("REDIRECT:/auth/editor-refresh");
});

it("preserves a creator's onboarding", async () => {
  f.find.mockResolvedValue({ role: "CREATOR", isCreatorEnabled: false, teamMemberships: [] });
  expect((await OnboardingLayout({ children: "creator tutorial" })).props.children).toBe("creator tutorial");
});

it("uses a validated admin act-as creator target instead of the admin's editor seat", async () => {
  f.effective.mockResolvedValue({ userId: "creator-target", actingAsTarget: true });
  f.find.mockResolvedValue({ role: "CREATOR", teamMemberships: [] });
  expect((await OnboardingLayout({ children: "creator tutorial" })).props.children).toBe("creator tutorial");
  expect(f.find).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "creator-target" } }));
});

it("preserves a brand's own onboarding", async () => {
  f.find.mockResolvedValue({ role: "BRAND", isCreatorEnabled: false, teamMemberships: [] });
  expect((await OnboardingLayout({ children: "brand tutorial" })).props.children).toBe("brand tutorial");
});
