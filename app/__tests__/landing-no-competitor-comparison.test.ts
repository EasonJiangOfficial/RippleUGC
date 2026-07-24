/**
 * Landing page — "How we stack up" competitor comparison section removed
 * (owner-approved small-UI batch, 2026-07-24). LANDING PAGE ONLY: the
 * dynamic import + render of <CompetitorComparisonTable> come out of
 * app/page.tsx entirely. components/CompetitorComparisonTable.tsx itself is
 * NOT deleted — app/pricing/page.tsx still imports and renders it — so this
 * suite pins both halves: gone from the landing page, present on pricing.
 *
 * app/page.tsx is a heavy "use client" component (three.js Brain3D, framer-
 * motion, several ssr:false dynamic imports), so a full jsdom render is both
 * slow and fragile. This mirrors the repo's static-source guard convention
 * (app/__tests__/landing-nav-no-marketplace.test.ts, landing-no-ai-feedback.test.ts).
 */
import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";

/** Strip JSX comments {/* … *​/}, block comments, and // line comments. */
function stripComments(src: string): string {
  return src
    .replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, "") // {/* … */} JSX comments
    .replace(/\/\*[\s\S]*?\*\//g, "") // /* … */ block comments
    .replace(/(^|[^:])\/\/[^\n]*/g, "$1"); // // line comments (skip URLs' `://`)
}

const landingSource = readFileSync(new URL("../page.tsx", import.meta.url), "utf8");
const landingActive = stripComments(landingSource);

const pricingSource = readFileSync(new URL("../pricing/page.tsx", import.meta.url), "utf8");

const componentSource = readFileSync(
  new URL("../../components/CompetitorComparisonTable.tsx", import.meta.url),
  "utf8",
);

describe("landing page renders no competitor-comparison section (landing-only removal)", () => {
  it("no ACTIVE import of CompetitorComparisonTable survives on the landing page", () => {
    expect(landingActive).not.toContain("CompetitorComparisonTable");
  });

  it("no ACTIVE <CompetitorComparisonTable /> render survives on the landing page", () => {
    expect(landingActive).not.toMatch(/<CompetitorComparisonTable\b/);
  });
});

describe("components/CompetitorComparisonTable.tsx is NOT deleted (pricing still needs it)", () => {
  it("the shared component still exports CompetitorComparisonTable and its 'How we stack up' copy", () => {
    expect(componentSource).toContain("export function CompetitorComparisonTable");
    expect(componentSource).toContain("How we stack up");
  });
});

describe("pricing page usage is UNCHANGED (scoping check — this batch is landing-page-only)", () => {
  it("app/pricing/page.tsx still imports and renders CompetitorComparisonTable", () => {
    expect(pricingSource).toContain(
      'import { CompetitorComparisonTable } from "@/components/CompetitorComparisonTable"',
    );
    expect(pricingSource).toMatch(/<CompetitorComparisonTable\b/);
  });
});
