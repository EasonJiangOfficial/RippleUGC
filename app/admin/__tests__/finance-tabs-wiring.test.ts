import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ADMIN_SECTIONS } from "@/lib/admin/admin-navigation";

const read = (path: string) => readFileSync(path, "utf8");

describe("admin finance tab wiring", () => {
  const admin = read("app/admin/page.tsx");

  it("renders the calculator and escrow overview inside /admin", () => {
    const moneyTabs = ADMIN_SECTIONS.find((section) => section.id === "money")?.tabs;
    expect(moneyTabs).toContainEqual({ id: "credit-calculator", label: "Credit calculator" });
    expect(moneyTabs).toContainEqual({ id: "escrow", label: "Escrow" });
    expect(admin).toContain('<CreditCalculator embedded />');
    expect(admin).toContain('<AdminEscrowOverview embedded />');
  });

  it("removes the stale path-only finance navigation", () => {
    expect(admin).not.toContain("pathOnlySurfaces");
    expect(admin).not.toContain('href="/admin/credits/calculator"');
  });

  it("keeps both direct routes as guarded wrappers around the same views", () => {
    const calculator = read("app/admin/credits/calculator/page.tsx");
    const escrow = read("app/admin/escrow/page.tsx");
    expect(calculator).toContain("isAdminAuthenticated");
    expect(calculator).toContain("<CreditCalculator initialEconomics={creditCalculatorEconomicsPayload()} />");
    expect(escrow).toContain("<AdminEscrowOverview />");
  });
});
