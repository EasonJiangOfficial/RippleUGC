/**
 * lib/va/__tests__/va-admission-entitlement-guard.test.ts
 *
 * ═══ THE BUG ════════════════════════════════════════════════════════════════
 * The four VA ADMISSION sites (invite, invite-lookup, invite-accept, admin
 * assign) each inlined `isProTierPlan(effectivePlan(user))` — a PLAN-NAME
 * check. `effectivePlan` resolves an active, undecided trial to `"MAX"`, so
 * that check waves every FREE-TRIAL user straight through to a human VA. See
 * `isProTierFeatureEligible` (lib/plan-entitlement.ts), which does the
 * `isTrialFunded` early-return the admission sites were missing.
 *
 * ═══ WHY A SOURCE SCAN, NOT JUST BEHAVIOURAL TESTS ═════════════════════════
 * Each site also has its own per-route regression test (see the sibling
 * route `__tests__` directories) — but those only prove the FOUR KNOWN sites
 * are fixed. This file is the exhaustiveness backstop: it reads every
 * `route.ts` under the two VA admission trees from disk and fails if ANY of
 * them inlines the raw `isProTierPlan(effectivePlan(...))` pattern instead of
 * routing through `isProTierFeatureEligible`. A FIFTH admission site added
 * later — with the same copy-pasted bug — trips this test even before anyone
 * writes a dedicated regression for it.
 *
 * `lib/va/managed-creator.ts:251` (`hasManagedFulfilmentEntitlement`, the
 * FULFILMENT gate) legitimately keeps the raw pattern — it is a MEMBERSHIP
 * question for an already-rostered creator, not an admission surface, and
 * flipping it would stop the worker from holding footage for a lapsed trial
 * (see that file's docblock). It lives outside both scanned trees, so this
 * guard does not touch it.
 */
import fs from "node:fs";
import path from "node:path";

import { describe, it, expect } from "vitest";

const ROOT = process.cwd();

/**
 * The VA admission tree.
 *
 * ⬅️ REPOINTED 2026-08-26. This scanned `app/api/ultra/va-invites` and
 * `app/api/admin/ultra/va-assignments` — both gone with the tier (owner: "ultra
 * tier shouldn't exist anywhere"), which left the walker returning [] and every
 * per-file assertion below passing vacuously. VA admission is org-side now, so
 * the guard follows it there rather than being deleted with the routes it used
 * to watch: the RULE it enforces (an admission gate reads entitlement, never a
 * raw plan name, because a trial resolves to MAX) is unchanged and still the
 * one that matters.
 */
const VA_ADMISSION_ROOTS = [
  path.join(ROOT, "app/api/brand/team/va-assignments"),
];

/** Recursively collect every `route.ts` under `dir`, skipping test dirs. */
function walkRouteFiles(dir: string, out: string[] = []): string[] {
  let entries: string[];
  try {
    entries = fs.readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of entries) {
    const full = path.join(dir, name);
    if (fs.statSync(full).isDirectory()) {
      if (name === "__tests__") continue;
      walkRouteFiles(full, out);
    } else if (name === "route.ts") {
      out.push(full);
    }
  }
  return out;
}

/** The raw plan-name check — the bug shape, wherever it appears in CODE. */
const RAW_PLAN_CHECK_RE = /isProTierPlan\s*\(\s*effectivePlan/;

/**
 * Strip comments before scanning (matches __tests__/architecture-invariants
 * .test.ts's convention). Without this, a fix's own explanatory comment
 * naming the old pattern (exactly what this file's docblocks now do) would
 * trip the guard it is documenting.
 */
const stripComments = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const ROUTE_FILES = VA_ADMISSION_ROOTS.flatMap((d) => walkRouteFiles(d));

describe("EXHAUSTIVENESS — every VA admission route.ts uses isProTierFeatureEligible, never a raw plan-name check", () => {
  // Vacuity canary: if this drops to 0, every it.each below passes vacuously
  // and the guard proves nothing. ⬅️ Was 4, for the four ULTRA admission routes
  // that no longer exist; it is now the org-side tree's own count. Raise it, do
  // not lower it, when a route is added.
  it("found the known admission route files (canary)", () => {
    expect(ROUTE_FILES.length).toBeGreaterThanOrEqual(1);
  });

  it.each(ROUTE_FILES.map((f) => [path.relative(ROOT, f), f] as const))(
    "%s",
    (_rel, file) => {
      const src = stripComments(fs.readFileSync(file, "utf8"));
      const gatesOnEntitlement = /effectivePlan|isProTierFeatureEligible/.test(src);
      if (!gatesOnEntitlement) {
        // A route in these trees that never touches plan entitlement at all
        // (e.g. a pure roster read) has nothing for this guard to check.
        return;
      }
      expect(
        RAW_PLAN_CHECK_RE.test(src),
        `${path.relative(ROOT, file)} inlines the raw isProTierPlan(effectivePlan(...)) ` +
          `check — a trial resolves to MAX and would be admitted. Use isProTierFeatureEligible instead.`,
      ).toBe(false);
      expect(
        /isProTierFeatureEligible/.test(src),
        `${path.relative(ROOT, file)} gates on entitlement but never imports isProTierFeatureEligible.`,
      ).toBe(true);
    },
  );
});
