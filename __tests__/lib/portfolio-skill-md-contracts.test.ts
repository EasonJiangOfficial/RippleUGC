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

// ─── Example UGC eyebrow guidance (Bug 2 — stale "Featured Work" label) ──────

describe("SKILL.md — Example UGC eyebrow constraint", () => {
  it("instructs the eyebrow to signal 'Example UGC' / 'Portfolio Highlights' / 'Top Performers'", () => {
    // Allowlist examples — at least one must be present so Claude has
    // concrete on-brand labels to reach for.
    expect(skill).toMatch(/"Example UGC"|"Portfolio Highlights"|"Top Performers"/);
  });

  it("explicitly forbids 'Featured Work' as an eyebrow label", () => {
    // The exact stale label observed in the user's deployed site. The
    // forbidding clause MUST name it verbatim so Claude can't default to it.
    expect(skill).toMatch(/DO NOT use [^.]*"Featured Work"/i);
  });

  it("explicitly forbids 'Brand Campaigns' as an eyebrow label", () => {
    // Second stale label from a removed section — same blast-radius.
    expect(skill).toMatch(/"Brand Campaigns"/);
  });

  it("scopes the eyebrow constraint to ExampleUGC (not a generic instruction)", () => {
    // The constraint must be attached to ExampleUGC specifically so Claude
    // applies it when writing the brief's ExampleUGC copy, not buried in a
    // generic "section copy" guideline that's easy to skim past.
    const match = skill.match(/Example UGC[\s\S]{0,400}eyebrow[\s\S]{0,600}/i);
    expect(match, "expected an ExampleUGC-scoped eyebrow guidance block").not.toBeNull();
    if (match) {
      expect(match[0]).toMatch(/"Featured Work"|"Brand Campaigns"/);
    }
  });
});

// ─── ExampleUGC layout — always-capped (Bug 1) ───────────────────────────────

describe("SKILL.md — Example UGC layout recipe", () => {
  it("documents the always-capped 320px grid variant for ExampleUGC", () => {
    // The section table row for ExampleUGC must reference the capped recipe
    // so Claude's mental model of the section matches what the component
    // actually emits — no more `1fr` stretch variant for this section.
    const sectionTableLine = skill
      .split("\n")
      .find((line) => /\| Example UGC \|/.test(line));
    expect(sectionTableLine, "Example UGC row missing from section table").toBeTruthy();
    if (sectionTableLine) {
      expect(sectionTableLine).toContain(
        "repeat(auto-fit, minmax(min(100%, 240px), 320px))",
      );
      expect(sectionTableLine).not.toContain(
        "minmax(min(100%, 240px), 1fr)",
      );
    }
  });

  it("pins the BentoGrid Magic-MCP swap to the same cap + eyebrow contract", () => {
    // The Magic `BentoGrid` alternative is invoked at N >= 4 viral
    // screenshots — exactly the bug-triggering count. Without this
    // explicit constraint Claude would swap to BentoGrid for Bug 1's
    // exact scenario (the user's 5 screenshots) and the capped-layout +
    // eyebrow fixes would be bypassed entirely. The BentoGrid row of the
    // Magic USE table must name BOTH constraints AND require the per-tile
    // cap — a container-only `max-width: min(100%, calc(320px * N))`
    // collapses to 100% on 375px and lets a single-column wrap stretch
    // the tile to viewport width again.
    const bentoGridLine = skill
      .split("\n")
      .find((line) => /\| `BentoGrid` \|/.test(line));
    expect(bentoGridLine, "BentoGrid row missing from Magic USE table").toBeTruthy();
    if (bentoGridLine) {
      // (a1) The same capped grid recipe must be required verbatim — not a
      // looser "320px" mention that a container max-width recipe would
      // also satisfy.
      expect(bentoGridLine).toContain(
        "repeat(auto-fit, minmax(min(100%, 240px), 320px))",
      );
      // (a2) Per-tile max-width is mandated so a single-column wrap can't
      // stretch a tile past 320px on 375px.
      expect(bentoGridLine).toMatch(/max-width:\s*320px/);
      // (b) eyebrow forbid-list is reiterated on this path.
      expect(bentoGridLine).toContain('"Featured Work"');
      expect(bentoGridLine).toContain('"Brand Campaigns"');
      // (c) explicit fallback to the scaffold when constraints can't be
      // met — no half-measure BentoGrid implementation is acceptable.
      expect(bentoGridLine.toLowerCase()).toMatch(/fall ?back|fallback/);
    }
  });
});
