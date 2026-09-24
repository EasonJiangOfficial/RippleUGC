import { describe, expect, it, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";

const { getServerSession, redirect, notFound } = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  redirect: vi.fn((path: string) => { throw new Error(`redirect:${path}`); }),
  notFound: vi.fn(() => { throw new Error("not-found"); }),
}));
vi.mock("next-auth", () => ({ getServerSession }));
vi.mock("@/lib/auth", () => ({ authOptions: {} }));
vi.mock("next/navigation", () => ({ redirect, notFound }));
vi.mock("@/components/credits/CreditCalculator", () => ({ CreditCalculator: () => null }));

import AdminCalculator from "@/app/admin/credits/calculator/page";
import LegacyCalculator from "@/app/credits/calculator/page";
import { CreditCalculator } from "@/components/credits/CreditCalculator";
import { ADMIN_SECTIONS, visibleAdminSections } from "@/lib/admin/admin-navigation";
import { scopedAdminTabs } from "@/lib/admin/surfaces";

describe("admin credit calculator access", () => {
  beforeEach(() => vi.clearAllMocks());

  it.each([
    ["anonymous", null],
    ["creator", { user: { id: "creator", adminRole: "USER" } }],
    ["scoped admin", { user: { id: "scoped", adminRole: "USER", adminCapabilities: ["page:costs"] } }],
  ])("denies %s at both the admin and old direct URL", async (_label, session) => {
    getServerSession.mockResolvedValue(session);
    await expect(AdminCalculator()).rejects.toThrow("not-found");
    await expect(LegacyCalculator()).rejects.toThrow("not-found");
    expect(redirect).not.toHaveBeenCalled();
  });

  it("renders the unchanged calculator for a full admin", async () => {
    getServerSession.mockResolvedValue({ user: { id: "admin", adminRole: "ADMIN" } });
    expect((await AdminCalculator()).type).toBe(CreditCalculator);
    expect(notFound).not.toHaveBeenCalled();
  });

  it("redirects a full admin's old bookmark to the admin route", async () => {
    getServerSession.mockResolvedValue({ user: { id: "admin", adminRole: "ADMIN" } });
    await expect(LegacyCalculator()).rejects.toThrow("redirect:/admin/credits/calculator");
    expect(notFound).not.toHaveBeenCalled();
  });

  it("removes creator navigation and embeds the calculator only in the admin tab", () => {
    const credits = readFileSync("app/credits/page.tsx", "utf8");
    const admin = readFileSync("app/admin/page.tsx", "utf8");
    expect(credits).not.toContain("/credits/calculator");
    expect(ADMIN_SECTIONS.find((section) => section.id === "money")?.tabs).toContainEqual({ id: "credit-calculator", label: "Credit calculator" });
    expect(visibleAdminSections(scopedAdminTabs(["page:costs"]), false).flatMap((section) => section.tabs.map((tab) => tab.id))).not.toContain("credit-calculator");
    expect(admin).toContain('<CreditCalculator embedded />');
    expect(admin).not.toContain('href="/admin/credits/calculator"');
  });

  it("keeps canonical costs out of the shared admin client bundle", () => {
    const calculator = readFileSync("components/credits/CreditCalculator.tsx", "utf8");
    expect(calculator).not.toContain('from "@/lib/admin/credit-plan-economics"');
    expect(calculator).not.toContain('from "@/lib/credits/direct-costs"');
    expect(calculator).toContain('fetch("/api/admin/credit-calculator"');
  });
});
