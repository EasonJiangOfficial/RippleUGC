import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(path, "utf8");

describe("admin finance tab wiring", () => {
  const admin = read("app/admin/page.tsx");

  it("renders the calculator and escrow overview inside /admin", () => {
    expect(admin).toMatch(/id:\s*"credit-calculator"[\s\S]*label:\s*"Credit Calculator"/);
    expect(admin).toMatch(/id:\s*"escrow"[\s\S]*label:\s*"Escrow"/);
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
