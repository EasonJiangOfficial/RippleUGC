/**
 * Competitor comparison ("How we stack up") section removed from BOTH the
 * landing page and the pricing page (owner-approved, 2026-07-24). This is a
 * follow-up to the landing-only removal in #1026: the owner has now asked
 * for the same removal on /pricing. The dynamic import + render of
 * <CompetitorComparisonTable> come out of app/page.tsx AND app/pricing/page.tsx.
 * components/CompetitorComparisonTable.tsx itself is NOT deleted — it is left
 * in the tree unreferenced in case it's needed again — so this suite pins:
 * gone from the landing page, gone from the pricing page, component source
 * still intact.
 *
 * app/page.tsx is a "use client" component (framer-motion, browser-only nav
 * state), so a full jsdom render is slower and more fragile than reading the
 * source. This mirrors the repo's static-source guard convention
 * (app/__tests__/landing-nav-no-marketplace.test.ts, landing-no-ai-feedback.test.ts).
 */
import { existsSync, readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";

/** Strip JSX comments {/* … *​/}, block comments, and // line comments. */
function stripComments(src: string): string {
  return src
    .replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, "") // {/* … */} JSX comments
    .replace(/\/\*[\s\S]*?\*\//g, "") // /* … */ block comments
    .replace(/(^|[^:])\/\/[^\n]*/g, "$1"); // // line comments (skip URLs' `://`)
}

const landingSource = readFileSync(new URL("../LandingClient.tsx", import.meta.url), "utf8");
const landingActive = stripComments(landingSource);

const pricingSource = readFileSync(new URL("../pricing/page.tsx", import.meta.url), "utf8");
const pricingActive = stripComments(pricingSource);

const componentSource = readFileSync(
  new URL("../../components/CompetitorComparisonTable.tsx", import.meta.url),
  "utf8",
);

describe("landing page renders no competitor-comparison section (landing-only removal, #1026)", () => {
  it("no ACTIVE import of CompetitorComparisonTable survives on the landing page", () => {
    expect(landingActive).not.toContain("CompetitorComparisonTable");
  });

  it("no ACTIVE <CompetitorComparisonTable /> render survives on the landing page", () => {
    expect(landingActive).not.toMatch(/<CompetitorComparisonTable\b/);
  });
});

describe("components/CompetitorComparisonTable.tsx is NOT deleted (kept in tree, unreferenced)", () => {
  it("the shared component still exports CompetitorComparisonTable and its 'How we stack up' copy", () => {
    expect(componentSource).toContain("export function CompetitorComparisonTable");
    expect(componentSource).toContain("How we stack up");
  });
});

describe("pricing page renders no competitor-comparison section (follow-up removal, 2026-07-24)", () => {
  it("no ACTIVE import of CompetitorComparisonTable survives on the pricing page", () => {
    expect(pricingActive).not.toContain("CompetitorComparisonTable");
  });

  it("no ACTIVE <CompetitorComparisonTable /> render survives on the pricing page", () => {
    expect(pricingActive).not.toMatch(/<CompetitorComparisonTable\b/);
  });
});


// Owner, 2026-10-23: "remove this section from landing page" — the "VAs and schedulers vs Ripple" compare is gone.
describe("landing renders no VA / Buffer / Repurpose compare (removed 2026-10-23)", () => {
  it("no ACTIVE import or render of CompetitorCompare survives on the landing page", () => {
    expect(landingActive).not.toContain("CompetitorCompare");
    expect(landingActive).not.toMatch(/<CompetitorCompare\b/);
    expect(landingActive).not.toContain("CompetitorComparisonTable");
  });

  it("the component and its heading copy are deleted, not left unreferenced", () => {
    expect(existsSync(new URL("../../components/landing/CompetitorCompare.tsx", import.meta.url))).toBe(false);
    const en = readFileSync(new URL("../../lib/i18n/en/landing/page.ts", import.meta.url), "utf8");
    expect(en).not.toContain("VAs and schedulers vs Ripple");
    expect(en).not.toMatch(/"compare\./);
  });
});
