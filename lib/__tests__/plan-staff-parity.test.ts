/**
 * Staff org parity — Editor/VA workspaces must never be gated by creator ULTRA plan.
 *
 * Cluster D (#179): org team seats (BrandTeamMember EDITOR/VA) are independent of
 * self-serve creator tiers. These tests pin that invariant in auth modules and routes.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, it, expect } from "vitest";

const REPO_ROOT = resolve(__dirname, "../..");

function readRepo(relativePath: string): string {
  return readFileSync(join(REPO_ROOT, relativePath), "utf8");
}

function listTsFiles(dir: string): string[] {
  const abs = join(REPO_ROOT, dir);
  const out: string[] = [];
  for (const entry of readdirSync(abs)) {
    const full = join(abs, entry);
    if (statSync(full).isDirectory()) out.push(...listTsFiles(join(dir, entry)));
    else if (entry.endsWith(".ts") || entry.endsWith(".tsx")) out.push(join(dir, entry));
  }
  return out;
}

const PLAN_GATE_PATTERNS = [
  /requireMaxUser/,
  /requireProUser/,
  // ⬅️ ADDED 2026-08-15 alongside `requireProUser`. A new route guard that this
  // sweep did not know about would let a plan gate onto the staff auth path
  // without going red — the exact hole the list exists to close.
  /requireSoftwareFeatureUser/,
  /requirePlanAccess/,
  /User\.plan\s*===\s*["']ULTRA["']/,
  /plan\s*===\s*["']ULTRA["']/,
  /effectivePlan\(/,
];

describe("Staff org parity — editor/VA auth is not plan-gated", () => {
  it("requireEditor resolves BrandTeamMember EDITOR role only", () => {
    const src = readRepo("lib/editor/auth.ts");
    expect(src).toContain("EDITOR_STAFF_ROLES");
    expect(src).not.toMatch(/ULTRA/);
    for (const pattern of PLAN_GATE_PATTERNS) {
      expect(src).not.toMatch(pattern);
    }
  });

  it("requireVa resolves BrandTeamMember VA role only", () => {
    const src = readRepo("lib/va/auth.ts");
    expect(src).toContain('role: VA_ROLE');
    expect(src).not.toMatch(/ULTRA/);
    for (const pattern of PLAN_GATE_PATTERNS) {
      expect(src).not.toMatch(pattern);
    }
  });

  it("editor and VA API routes do not import plan gates", () => {
    const routeFiles = [
      ...listTsFiles("app/api/editor"),
      ...listTsFiles("app/api/va"),
    ];
    expect(routeFiles.length).toBeGreaterThan(0);

    for (const file of routeFiles) {
      const src = readRepo(file);
      expect(src, `${file} must not gate on creator plan`).not.toMatch(/from "@\/lib\/plan"/);
      for (const pattern of PLAN_GATE_PATTERNS) {
        expect(src, `${file} must not use ${pattern}`).not.toMatch(pattern);
      }
    }
  });

  it("pricing decide page has no user-facing Ultra tier content at all (2026-07-23 purge)", () => {
    // The former "Ultra managed" callout ("Not included — Ultra managed" +
    // "Editor & VA team seats are org features…") and the whole "Ripple
    // Ultra — managed / done-for-you" apply band were removed entirely
    // (owner directive: no user-facing Ultra tier mentions), not merely
    // reworded to separate them from org staff seats. A STRONGER form of
    // this file's invariant now holds trivially: there is no Ultra copy
    // left on this page to ever conflate with Editor/VA org seats.
    const src = readRepo("app/pricing/decide/page.tsx");
    expect(src).not.toMatch(/ultra/i);
    expect(src).not.toContain("Auto editing");
    expect(src).not.toContain("Auto scripting");
    expect(src).not.toMatch(/Auto warm-up[\s\S]*Ultra only/);
  });

  it("lib/plan.ts documents org-staff parity invariant", () => {
    const src = readRepo("lib/plan.ts");
    expect(src).toContain("ORG-STAFF PARITY");
    expect(src).toContain("BrandTeamMember");
  });
});
