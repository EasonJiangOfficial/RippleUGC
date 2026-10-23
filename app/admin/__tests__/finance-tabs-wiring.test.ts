import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ADMIN_SECTIONS } from "@/lib/admin/admin-navigation";

const read = (path: string) => readFileSync(path, "utf8");

describe("admin finance tab wiring", () => {
  const admin = read("app/admin/page.tsx");

  // SPEC CHANGE 2026-10-23: the credit calculator is deleted with plan credits.
  it("renders the escrow overview inside /admin and no calculator", () => {
    const moneyTabs = ADMIN_SECTIONS.find((section) => section.id === "money")?.tabs;
    expect(moneyTabs).not.toContainEqual({ id: "credit-calculator", label: "Credit calculator" });
    expect(moneyTabs).toContainEqual({ id: "escrow", label: "Escrow" });
    expect(admin).not.toContain("CreditCalculator");
    expect(admin).toContain('<AdminEscrowOverview embedded />');
  });

  it("removes the stale path-only finance navigation", () => {
    expect(admin).not.toContain("pathOnlySurfaces");
    expect(admin).not.toContain('href="/admin/credits/calculator"');
  });

  // SPEC CHANGE 2026-10-23: the calculator route is deleted; only escrow remains.
  it("keeps the escrow direct route as a guarded wrapper around the same view", () => {
    const escrow = read("app/admin/escrow/page.tsx");
    expect(escrow).toContain("<AdminEscrowOverview />");
  });
});
