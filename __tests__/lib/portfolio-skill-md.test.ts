/**
 * Smoke test for the `ugc-portfolio-maker` SKILL.md.
 *
 * The skill was deliberately simplified (owner request: "let it go crazy in
 * terms of designing") — the old rigid design-review chain (/critique,
 * /bolder, the mandatory plan.md, the per-section grid recipes, the magic-MCP
 * table) was REMOVED on purpose, so the previous content-contract test no
 * longer applies. This replacement guards only the invariants that still
 * matter: the headless generator must keep the BUILD-correctness rules and the
 * section/asset vocabulary, and the file must stay well-formed. Design choices
 * are intentionally NOT asserted — they're the generator's to own now.
 *
 * Grep-based on purpose: SKILL.md is human-authored prose, not structured data.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "fs";
import path from "path";

const SKILL_PATH = path.resolve(
  __dirname,
  "../..",
  ".claude/skills/ugc-portfolio-maker/SKILL.md",
);
const skill = readFileSync(SKILL_PATH, "utf-8");

describe("SKILL.md — frontmatter + framing", () => {
  it("keeps the ugc-portfolio-maker name + headless framing", () => {
    expect(skill).toMatch(/name:\s*ugc-portfolio-maker/);
    expect(skill.toLowerCase()).toContain("headless");
  });

  it("hands design ownership to the generator (creative-freedom directive)", () => {
    // The simplification's whole point — a bold/bespoke directive, not a recipe.
    expect(skill.toLowerCase()).toMatch(/bold|exceptional|go crazy|bespoke/);
  });
});

describe("SKILL.md — non-negotiable build rules (still enforced)", () => {
  it("requires a static Astro build into ./out", () => {
    expect(skill).toMatch(/\.\/out/);
    expect(skill.toLowerCase()).toMatch(/static/);
    expect(skill.toLowerCase()).toContain("npm run build");
  });

  it("keeps the self-hosted <video> rule (no social embed iframes)", () => {
    expect(skill.toLowerCase()).toMatch(/self-hosted/);
    expect(skill.toLowerCase()).toContain("iframe");
  });

  it("keeps the token-driven theme rule (tokens.css, no hardcoded hex/font)", () => {
    expect(skill).toContain("tokens.css");
  });

  it("keeps the no-broken-references / use-only-present-assets rule", () => {
    expect(skill.toLowerCase()).toMatch(/no broken|resolve|present/);
    expect(skill).toContain("public/assets/");
  });

  it("keeps the fixed component-contract boundary (no editing src/components)", () => {
    expect(skill).toMatch(/src\/components/);
  });
});

describe("SKILL.md — section + asset vocabulary", () => {
  it("describes the content sections the scaffold ships", () => {
    for (const section of ["Hero", "ExampleUGC", "About", "MetricsBand"]) {
      expect(skill).toContain(section);
    }
  });

  it("references the brief.json input + the asset pool", () => {
    expect(skill).toContain("brief.json");
    expect(skill.toLowerCase()).toMatch(/asset/);
  });

  it("preserves the live-examples (connected-account) wiring contract", () => {
    expect(skill).toMatch(/liveExamples|LIVE_EXAMPLE/);
    expect(skill).toContain("deriveBrandBreakdown");
  });
});
