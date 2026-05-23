/**
 * Grep-style tests against the `ugc-portfolio-maker` SKILL.md.
 *
 * Why this exists: SKILL.md is read by the headless Claude CLI at portfolio
 * generation time. If a future edit accidentally drops the mandatory chain
 * (`/design-taste-frontend → /ui-ux-pro-max → /bolder → /critique`), the
 * Example UGC rename, the view-count requirement, or the layout contract, the
 * portfolio would silently regress to the old layout-violation behaviour.
 * These tests fail the build if any of those contract clauses go missing.
 *
 * Grep-based on purpose — the SKILL.md is human-authored prose, not data we
 * want to parse semantically. Each assertion checks for a literal string the
 * skill author cannot accidentally drop without noticing.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "fs";
import path from "path";

const SKILL_PATH = path.resolve(
  process.cwd(),
  ".claude/skills/ugc-portfolio-maker/SKILL.md",
);

const skill = readFileSync(SKILL_PATH, "utf-8");

// ─── Mandatory design-review chain (Step 7) ──────────────────────────────────

describe("SKILL.md — design-review chain", () => {
  it("invokes /design-taste-frontend", () => {
    expect(skill).toMatch(/`\/design-taste-frontend`/);
  });

  it("invokes /ui-ux-pro-max", () => {
    expect(skill).toMatch(/`\/ui-ux-pro-max`/);
  });

  it("invokes /bolder (conditional)", () => {
    expect(skill).toMatch(/`\/bolder`/);
  });

  it("invokes /critique as the mandatory final gate", () => {
    expect(skill).toMatch(/`\/critique`/);
    // Scope: the design-review-chain section must explicitly mark /critique
    // as mandatory + non-skippable + a gate. Searching anywhere in the file
    // would pass on incidental usage; scope to the design-review-chain
    // section (Step 7).
    const step7 = skill.match(/### Step 7[\s\S]*?(?=\n### Step 8|\n## )/);
    expect(step7).not.toBeNull();
    if (step7) {
      expect(step7[0].toLowerCase()).toContain("mandatory");
      expect(step7[0].toLowerCase()).toMatch(/gate|veto/);
    }
  });

  it("documents the loop-back contract (exactly one loop-back allowed)", () => {
    // Scope: the loop-back semantics must live inside Step 7, with an
    // explicit "ONCE" / "one" qualifier next to the loop-back phrase.
    const step7 = skill.match(/### Step 7[\s\S]*?(?=\n### Step 8|\n## )/);
    expect(step7).not.toBeNull();
    if (step7) {
      expect(step7[0].toLowerCase()).toMatch(/loop[- ]?back/);
      // The "once" qualifier must appear NEAR the loop-back phrase
      // (within ~200 chars), not just somewhere in the section.
      const m = step7[0].match(/loop[- ]?back[\s\S]{0,200}?(once|one(-| )time|single)/i);
      expect(m, "expected an 'ONCE' / 'one' qualifier near the loop-back phrase").not.toBeNull();
    }
  });
});

// ─── Section table changes (Example UGC, no Featured Work) ───────────────────

describe("SKILL.md — section table", () => {
  it("renames Viral moments → Example UGC", () => {
    expect(skill).toContain("ExampleUGC.astro");
    expect(skill).toContain("Example UGC");
  });

  it("documents the per-image view-count caption requirement", () => {
    expect(skill.toLowerCase()).toContain("view-count");
  });

  it("removes the Featured work / VideoGrid section", () => {
    // The section table must NOT list VideoGrid as an active component at
    // all — re-introducing it with different copy or spacing would still
    // bring back the iframe embeds we just removed.
    expect(skill).not.toMatch(/`VideoGrid\.astro`/);
    // Explicit removal callout must remain so a future skill edit can't
    // accidentally re-add the section without noticing.
    expect(skill.toLowerCase()).toContain("removed sections");
    // The callout block must explicitly mention VideoGrid by name so the
    // forbidden component is unambiguously named — not just a hand-wave at
    // "videos".
    const removalBlock = skill.match(/\*\*REMOVED sections\*\*[\s\S]{0,800}/);
    expect(removalBlock, "REMOVED sections block missing or too short").not.toBeNull();
    if (removalBlock) {
      expect(removalBlock[0].toLowerCase()).toContain("videogrid");
    }
  });

  it("forbids social-media embed iframes", () => {
    // Scope: must appear in the REMOVED-sections block AND name iframe
    // explicitly so a future change can't "soften" the prohibition.
    const removalBlock = skill.match(/\*\*REMOVED sections\*\*[\s\S]{0,800}/);
    expect(removalBlock).not.toBeNull();
    if (removalBlock) {
      expect(removalBlock[0].toLowerCase()).toContain("iframe");
    }
  });
});

// ─── Layout contract (content-count-aware grids + 375px mobile) ──────────────

describe("SKILL.md — layout contract", () => {
  it("documents the section layout contract section", () => {
    expect(skill).toMatch(/section layout contract/i);
  });

  it("mandates content-count-aware grids", () => {
    expect(skill.toLowerCase()).toContain("content-count-aware");
  });

  it("calls out the auto-fit minmax grid recipe", () => {
    expect(skill.toLowerCase()).toContain("auto-fit");
    expect(skill).toContain("minmax");
  });

  it("mandates a 375px-wide viewport pass", () => {
    expect(skill).toContain("375px");
  });

  it("forbids dead horizontal space in grid sections", () => {
    expect(skill.toLowerCase()).toMatch(/dead (horizontal )?space|empty (grid )?cells/);
  });
});

// ─── Design references + magic MCP sub-sections ──────────────────────────────

describe("SKILL.md — design references", () => {
  it("documents the design-refs vendoring + selector", () => {
    expect(skill.toLowerCase()).toContain("design references");
    expect(skill).toContain("design-refs");
    expect(skill).toContain("pickDesignRefsForVibe");
  });
});

describe("SKILL.md — 21st.dev magic MCP", () => {
  it("documents the magic MCP selective-usage policy", () => {
    expect(skill).toContain("magic");
    expect(skill.toLowerCase()).toContain("mcp");
    expect(skill.toLowerCase()).toContain("twentyfirst_api_key");
  });

  it("documents the USE / DO NOT USE component split", () => {
    expect(skill).toContain("USE");
    expect(skill.toLowerCase()).toContain("do not use");
  });
});
