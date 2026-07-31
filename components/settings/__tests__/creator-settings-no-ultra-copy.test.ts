/**
 * CreatorSettingsSections · Plan & Billing — Ultra tier purge, both halves.
 *
 * Static-source guard (see app/__tests__/landing-no-ultra-tier.test.ts for the
 * convention this mirrors).
 *
 * ═══ TWO SEPARATE PURGES, AND THIS FILE NOW COVERS BOTH ═══════════════════
 * 1. The COPY purge (owner directive 2026-07-23) removed the dedicated
 *    "Ultra: managed plan with full access — contact support to change
 *    billing." sentence. At that point the plan-comparison checks were
 *    deliberately KEPT — they were functional gates (badge colour, billing
 *    button) that never rendered the word "Ultra" to a user.
 * 2. The TIER deletion (spec Q17) removed the plan itself, so those comparisons
 *    went too: `profile?.plan === "ULTRA"` is now unrepresentable in the app's
 *    `PlanTier` union and would be a compile error, not merely dead.
 *
 * The behaviour that the copy purge cared about is unchanged and still pinned
 * below: a residual ULTRA row must never be stranded on the "Upgrade to PRO"
 * fallback, which would be actively wrong for an account that already has full
 * access. It gets there by a different route now — `planTierFromDb` maps ULTRA
 * to MAX at the boundary, so this component only ever sees MAX.
 */
import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
import { planTierFromDb } from "@/lib/plan-tiers";

const source = readFileSync(
  new URL("../CreatorSettingsSections.tsx", import.meta.url),
  "utf8",
);

describe("CreatorSettingsSections has no user-facing Ultra tier copy", () => {
  it("the dedicated 'Ultra: managed plan' billing sentence is gone", () => {
    expect(source).not.toContain("Ultra: managed plan");
    expect(source).not.toContain("Ultra:");
  });

  it("no ULTRA plan comparison survives anywhere in the component", () => {
    // Spec Q17: the functional gates the copy purge spared are gone too.
    expect(source).not.toMatch(/plan === "ULTRA"/);
    expect(source).not.toMatch(/\bULTRA\b/);
  });

  it("PRO/MAX still take the 'full access' branch (the fallback is not widened)", () => {
    // The assertion the copy purge existed for, minus the deleted third arm.
    expect(source).toMatch(
      /profile\?\.plan === "PRO" \|\| profile\?\.plan === "MAX"\s*\n\s*\? "You have full access to all features\."/,
    );
    // …and the wrong-for-full-access fallback still exists, so the match above
    // is a real branch choice rather than the only string in the file.
    expect(source).toContain("Upgrade to PRO for unlimited features.");
  });

  it("the billing button still renders for MAX (the gate was not narrowed)", () => {
    expect(source).toMatch(
      /profile\?\.plan === "PRO" \|\|\s*\n\s*profile\?\.plan === "MAX" \|\|\s*\n\s*profile\?\.plan === "ADMIN" \?/,
    );
  });

  it("a residual ULTRA row reaches this component as MAX, so it lands on 'full access'", () => {
    // THE REASON the deletion above is safe: the narrowing happens at the DB
    // boundary, not in the component. Without this the tests above would only
    // prove the string is gone, not that the account is still served correctly.
    expect(planTierFromDb("ULTRA")).toBe("MAX");
  });
});
