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
// ─── Step 7 parallelization contract (parallel fan-out + synthesis) ───────────

describe("SKILL.md — Step 7 parallel design-review chain", () => {
  // Scope every assertion to the Step 7 section so an unrelated mention of
  // "Task" elsewhere in the file can't accidentally satisfy these checks.
  const step7Match = skill.match(/### Step 7[\s\S]*?(?=\n### Step 8|\n## )/);
  const step7 = step7Match ? step7Match[0] : "";

  it("Step 7 exists and uses the parallel-fan-out title", () => {
    expect(step7).not.toBe("");
    // The Step 7 heading itself must signal the new structure so a casual
    // scroll-through reader can't miss it.
    expect(skill).toMatch(/### Step 7[^\n]*PARALLEL FAN-OUT/);
  });

  it("Step 7a mandates spawning the applicable review subagents (3 or 4) via the Task tool", () => {
    // Must explicitly name the Task tool (not generic "subagent" prose) so
    // Claude knows the exact mechanism to use, and the four review skills
    // by name so the parallel scope is unambiguous. The panel size is 3 or
    // 4 (vibe-dependent) — /bolder is the conditional one.
    expect(step7).toMatch(/Step 7a/);
    expect(step7).toMatch(/`Task` tool|Task tool/);
    expect(step7).toContain("/design-taste-frontend");
    expect(step7).toContain("/ui-ux-pro-max");
    expect(step7).toContain("/bolder");
    expect(step7).toContain("/critique");
  });

  it("does NOT contain unqualified 'skipping any skill' wording (codex round 2)", () => {
    // Codex round-2 finding: an unqualified "Skipping any skill ... is task
    // failure" sentence conflicts with the 3-subagent path where /bolder
    // MUST be skipped on MINIMAL/LUXURY/DARK_MODE. The rule must be
    // qualified with "applicable" so the contract is internally consistent.
    expect(step7).not.toMatch(/Skipping any skill,/);
    // The qualified form must be present.
    expect(step7).toMatch(/Skipping any APPLICABLE skill|skip-eligible/);
  });

  it("Step 7a requires all 4 subagents in a single message (concurrent)", () => {
    // Sequential subagent spawning is the failure mode this rewrite
    // prevents — must require co-spawning in one message.
    expect(step7.toLowerCase()).toMatch(/single message|one message/);
    expect(step7.toLowerCase()).toMatch(/concurrent|in parallel|parallel/);
  });

  it("Subagent contract is READ-ONLY (no file writes)", () => {
    // The read-only contract is the safety property that makes the
    // parallelization sound. Drop this and subagents can step on each
    // other and on main Claude's writes.
    expect(step7.toLowerCase()).toContain("read-only");
    expect(step7.toLowerCase()).toMatch(/do not (edit|write)/);
    // Subagent-contracts subsection must exist by that explicit heading
    // so a future skim-reader sees the contract called out.
    expect(step7).toMatch(/Subagent contracts/i);
  });

  it("Contradiction-resolution priority order is documented verbatim", () => {
    // Verbatim priority order — Claude must apply it the same way every
    // run, so the exact string is asserted as-is.
    expect(step7).toContain(
      "`/critique` > `/design-taste-frontend` > `/ui-ux-pro-max` > `/bolder`",
    );
  });

  it("Synthesis is sequential and single-author", () => {
    // The synthesis step must explicitly forbid fanning out the
    // reconciliation — that's where voice/style consistency would diverge.
    expect(step7).toMatch(/Step 7b/);
    expect(step7.toLowerCase()).toMatch(
      /sequential[^.]{0,80}(single[- ]author|single mind)|single[- ]author[^.]{0,80}sequential/,
    );
  });

  it("Fix-application is a single sequential pass (no fan-out)", () => {
    expect(step7).toMatch(/Step 7c/);
    expect(step7.toLowerCase()).toMatch(/one sequential pass|single sequential pass/);
    expect(step7.toLowerCase()).toMatch(/do not fan out|don't fan out/);
  });

  it("Final-gate /critique is sequential, mandatory, with veto + one loop-back", () => {
    expect(step7).toMatch(/Step 7d/);
    // The final gate is non-negotiable.
    expect(step7.toLowerCase()).toContain("mandatory");
    expect(step7.toLowerCase()).toMatch(/veto/);
    // One-loop-back contract preserved.
    expect(step7.toLowerCase()).toMatch(/loop[- ]?back/);
    const m = step7.match(/loop[- ]?back[\s\S]{0,200}?(once|one(-| )time|single)/i);
    expect(m, "expected an 'ONCE' qualifier near the loop-back phrase").not.toBeNull();
    // Final-gate /critique must NOT be a Task subagent — main Claude owns
    // the veto + loop-back trigger directly.
    expect(step7.toLowerCase()).toMatch(/not a `?task`? subagent|sequential[^.]{0,80}final gate/);
  });
});

// ─── Step 5 forbids section-content fan-out ─────────────────────────────────

describe("SKILL.md — Step 5 single-author composition rule", () => {
  // Step 5 must explicitly forbid fanning out section content writing so a
  // future edit can't mistakenly add a "fan out per-section copy" optimization
  // (which was rejected for quality reasons — voice/style divergence).
  const step5Match = skill.match(/### Step 5[\s\S]*?(?=\n### Step 6|\n## )/);
  const step5 = step5Match ? step5Match[0] : "";

  it("Step 5 exists", () => {
    expect(step5).not.toBe("");
  });

  it("Step 5 explicitly forbids fanning out section content writing", () => {
    expect(step5.toLowerCase()).toMatch(
      /do not fan out section content|don't fan out section content/,
    );
  });

  it("Step 5 cites voice + stylistic consistency as the reason", () => {
    // The rationale must accompany the rule so a future Claude can see the
    // tradeoff, not just the prohibition.
    expect(step5.toLowerCase()).toMatch(/voice/);
    expect(step5.toLowerCase()).toMatch(/stylistic consistency|consistency/);
    expect(step5.toLowerCase()).toMatch(/single author|one mind|single mind/);
  });

  it("Step 5 marks composition itself as sequential", () => {
    expect(step5.toLowerCase()).toContain("composition is sequential");
  });
});
// ─── Codex review additions: vibe-panel + final-gate separation ─────────────

describe("SKILL.md — Step 7a vibe-conditional panel size (codex round 1)", () => {
  const step7Match = skill.match(/### Step 7[\s\S]*?(?=\n### Step 8|\n## )/);
  const step7 = step7Match ? step7Match[0] : "";

  it("reconciles 'all four' vs '/bolder skip' via an 'applicable' rule", () => {
    // Codex flagged the contradiction: "all four" + conditional /bolder
    // skip = impossible contract on MINIMAL/LUXURY/DARK_MODE. The skill
    // must use language that explicitly admits the 3-subagent variant.
    expect(step7.toLowerCase()).toMatch(/all applicable|3 or 4|three or four/);
  });

  it("documents the per-vibe panel size (3 vs 4 subagents)", () => {
    // The fix must concretely tell Claude how many Tasks to spawn for
    // which vibe — not a vague "applicable" hand-wave.
    expect(step7).toMatch(/BOLD_EDITORIAL[^|]*VIBRANT[^|]*PLAYFUL/);
    expect(step7).toMatch(/MINIMAL[^|]*LUXURY[^|]*DARK_MODE/);
    expect(step7).toMatch(/skip[\s\S]{0,80}\/bolder|\/bolder[\s\S]{0,80}skip/i);
  });

  it("forbids the 'spawn-then-ignore /bolder' middle ground", () => {
    // Codex round 1 finding 3: the previous wording let Claude hesitate
    // between "include /bolder Task and ignore its report" vs "skip
    // /bolder entirely". The fix must be unambiguous.
    expect(step7.toLowerCase()).toMatch(
      /do not spawn|do not include|do not spawn this subagent|no .{0,20}bolder.{0,30}task|do not include a .{0,20}bolder.{0,20}task/,
    );
  });
});

describe("SKILL.md — Step 7 Task-tool invocation mechanics (codex gap 5)", () => {
  const step7Match = skill.match(/### Step 7[\s\S]*?(?=\n### Step 8|\n## )/);
  const step7 = step7Match ? step7Match[0] : "";

  it("requires subagent_type: general-purpose on every Task", () => {
    // The mechanic must be explicit so Claude doesn't pick a wrong
    // subagent type (which would silently fail to apply the named
    // review skill).
    expect(step7).toContain("subagent_type");
    expect(step7).toContain("general-purpose");
  });

  it("requires each Task prompt to name the review skill it applies", () => {
    // The standard prompt shape is what guarantees each subagent stays
    // focused on a single skill's lens — without this, Claude could
    // collapse multiple skills into one prompt and lose the parallelism
    // benefit.
    expect(step7.toLowerCase()).toMatch(/names? the single review skill|name the .{0,20}review skill/);
  });

  it("requires a standard output shape from each subagent", () => {
    // A consistent output shape lets synthesis (Step 7b) merge reports
    // mechanically instead of guessing.
    expect(step7).toMatch(/criticalFindings\[\]/);
    expect(step7).toMatch(/recommendedChanges\[\]/);
    expect(step7).toMatch(/layoutViolations\[\]/);
  });
});

describe("SKILL.md — /critique first pass + final gate separation (codex gap 6)", () => {
  const step7Match = skill.match(/### Step 7[\s\S]*?(?=\n### Step 8|\n## )/);
  const step7 = step7Match ? step7Match[0] : "";

  it("/critique appears as both a first-pass subagent and a final gate", () => {
    // The first-pass invocation runs in parallel via Task; the final
    // gate runs sequentially after the fix pass. Both must be required
    // — dropping either breaks the contract.
    expect(step7).toMatch(/Inspector \(first pass\)|first pass.{0,40}\/critique|\/critique.{0,40}first pass/i);
    expect(step7.toLowerCase()).toContain("final gate");
  });

  it("final-gate /critique is explicitly sequential (NOT a Task subagent)", () => {
    // The reason main Claude owns the veto + loop-back trigger directly
    // is that the parallel Task fan-out hides return values behind an
    // additional layer of indirection. The skill must make this
    // distinction crisp.
    // The phrase wraps across a line break in the source, so allow
    // whitespace including newlines between "Task" and "subagent".
    expect(step7.toLowerCase()).toMatch(/not a `?task`?\s+subagent/);
    expect(step7).toMatch(/Step 7d/);
  });

  it("the loop-back uses /ui-ux-pro-max sequentially (no fan-out)", () => {
    // After a failed final-gate /critique, the corrective loop must be
    // sequential — not a re-fan-out — so voice/style consistency is
    // preserved.
    expect(step7.toLowerCase()).toMatch(/loop[- ]?back uses \/ui-ux-pro-max sequentially|\/ui-ux-pro-max sequentially|no fan-?out on the corrective pass/);
  });
});
