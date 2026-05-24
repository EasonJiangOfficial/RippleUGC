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
    //
    // Scope: search AFTER the Step 2.5 plan section (which also names
    // "Example UGC" as a content section) so we hit the section-table row
    // and the dedicated eyebrow-constraint block.
    const afterStep25Idx = skill.search(/### Step 3 — Select and order sections/);
    expect(afterStep25Idx, "Step 3 heading must exist").toBeGreaterThanOrEqual(0);
    const afterStep25 = skill.slice(afterStep25Idx);
    const match = afterStep25.match(/Example UGC[\s\S]{0,400}eyebrow[\s\S]{0,600}/i);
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

  it("the loop-back is sequential (no fan-out)", () => {
    // After a failed final-gate /critique, the corrective loop must be
    // sequential — not a re-fan-out — so voice/style consistency is
    // preserved. The skill that owns the corrective pass is now routed
    // by finding type (see the P2.5 finding-type test below); both
    // /design-taste-frontend and /ui-ux-pro-max are valid targets.
    expect(step7.toLowerCase()).toMatch(
      /no fan-?out on the corrective pass|\/ui-ux-pro-max sequentially|\/design-taste-frontend\b[\s\S]{0,200}sequentially|sequentially[\s\S]{0,200}(per the routing|finding-type)/,
    );
  });
});

// ─── Codex audit P2.5: loop-back routes by FINDING TYPE ─────────────────────

describe("SKILL.md — Step 7d loop-back routes by FINDING TYPE (codex P2.5)", () => {
  const step7Match = skill.match(/### Step 7[\s\S]*?(?=\n### Step 8|\n## )/);
  const step7 = step7Match ? step7Match[0] : "";

  it("routes grid / typography / spacing / accessibility vetoes to /design-taste-frontend", () => {
    // The architect owns the technical-guardrail failure class — those
    // findings must route to /design-taste-frontend, not /ui-ux-pro-max.
    // This is the P2.5 fix: previously the loop-back ALWAYS went to
    // /ui-ux-pro-max even though grid/typography vetoes are firmly the
    // architect's territory per the priority order.
    expect(step7.toLowerCase()).toMatch(/finding[- ]?type/);
    // The grid / typography / spacing / accessibility class must be
    // explicitly listed and routed to /design-taste-frontend.
    expect(step7).toMatch(
      /grid[\s\S]{0,80}typography[\s\S]{0,160}\/design-taste-frontend|\/design-taste-frontend[\s\S]{0,160}(grid|typography|spacing|accessibility)/i,
    );
  });

  it("routes composition / visual-hierarchy / vibe vetoes to /ui-ux-pro-max", () => {
    // The designer owns concrete vibe translation + composition — those
    // findings stay with /ui-ux-pro-max.
    expect(step7).toMatch(
      /composition[\s\S]{0,160}\/ui-ux-pro-max|\/ui-ux-pro-max[\s\S]{0,160}(composition|visual[- ]?hierarchy|vibe)/i,
    );
  });

  it("documents a sensible default when the finding class is ambiguous", () => {
    // Without a default, an unclassifiable veto would stall the run.
    expect(step7.toLowerCase()).toMatch(
      /if unsure[\s\S]{0,80}default[\s\S]{0,80}\/ui-ux-pro-max|default[\s\S]{0,80}to[\s\S]{0,80}\/ui-ux-pro-max/,
    );
  });
});

// ─── Codex audit P1.2: disallowedTools enforces READ-ONLY ──────────────────

describe("SKILL.md — Step 7a Task disallowedTools (codex P1.2)", () => {
  const step7Match = skill.match(/### Step 7[\s\S]*?(?=\n### Step 8|\n## )/);
  const step7 = step7Match ? step7Match[0] : "";

  it("requires disallowedTools on every Step 7a Task invocation", () => {
    // The prose-only READ-ONLY rule is not enforceable because the worker
    // spawns the CLI with --permission-mode acceptEdits. The fix: pass
    // disallowedTools explicitly on every Task so the runtime hard-refuses
    // any write attempt.
    expect(step7).toMatch(/disallowedTools/);
  });

  it("disallowedTools lists Write + Edit + NotebookEdit + Bash", () => {
    // The exact toolset that subagents must NOT be able to call. Drop
    // any one and the corresponding write primitive becomes available
    // again. Bash is included so shell-side write primitives (`sed -i`,
    // `> file`, `rm`, `mv`, `tee`, `cat >`) cannot be used as an escape
    // hatch — codex audit HIGH finding.
    expect(step7).toMatch(
      /disallowedTools[\s\S]{0,80}\[[\s\S]{0,200}"Write"[\s\S]{0,200}"Edit"[\s\S]{0,200}"NotebookEdit"[\s\S]{0,200}"Bash"/,
    );
  });

  it("explains why Bash is on the disallowedTools list (closing the shell-write escape hatch)", () => {
    // Without the rationale, a future skill edit could "simplify" by
    // dropping Bash and re-opening the escape hatch.
    expect(step7).toMatch(/sed -i|shell redirect|escape hatch/i);
  });

  it("explains WHY disallowedTools is required (worker uses acceptEdits)", () => {
    // The rationale must accompany the rule so a future skill edit can
    // see why the flag is non-optional — without context a future
    // refactor could "simplify" by dropping it.
    expect(step7.toLowerCase()).toMatch(/acceptEdits|accept[- ]?edits|permission[- ]?mode/i);
  });

  it("includes a concrete Task invocation example with disallowedTools", () => {
    // A concrete copy-paste-able example reduces the chance of Claude
    // forgetting the flag on one of the parallel Tasks. The example must
    // include both subagent_type AND disallowedTools so it's a complete
    // template.
    expect(step7).toMatch(
      /Task\(\{[\s\S]{0,400}?subagent_type[\s\S]{0,200}?disallowedTools/,
    );
  });
});

// ─── Codex audit P1.3: failure-path contract for parallel subagents ─────────

describe("SKILL.md — Step 7b failure-path contract (codex P1.3)", () => {
  const step7Match = skill.match(/### Step 7[\s\S]*?(?=\n### Step 8|\n## )/);
  const step7 = step7Match ? step7Match[0] : "";

  it("Step 7b documents a failure-path contract for timeouts / errors / malformed reports", () => {
    // Before this fix the synthesis step said "after all applicable
    // subagents return" with no rule for any non-success path. A timed-out
    // or malformed subagent could be silently dropped.
    expect(step7.toLowerCase()).toMatch(/failure[- ]?path contract|failure-path/);
  });

  it("contract names every failure mode: timeout, error, malformed report", () => {
    // The three failure modes must be named so Claude does not have to
    // guess which paths count.
    expect(step7.toLowerCase()).toMatch(/time(s|d)?[- ]?out|≥\s*5\s*min/);
    expect(step7.toLowerCase()).toMatch(/error/);
    expect(step7.toLowerCase()).toMatch(/malformed/);
  });

  it("contract requires ONE retry per failed subagent (not unbounded)", () => {
    // Unbounded retry would amplify a transient failure into a long
    // wall-time stall. Exactly one retry per subagent.
    expect(step7.toLowerCase()).toMatch(/retry[\s\S]{0,80}once|retry it once/i);
  });

  it("contract requires a [skill:WARN] log line on each dropped skill", () => {
    // The audit trail is the only way the operator sees that a reviewer
    // was skipped. Without the WARN line the failure would be invisible
    // in the live log.
    expect(step7).toMatch(/\[skill:WARN\]/);
    expect(step7.toLowerCase()).toMatch(/failed to return/);
  });

  it("contract forbids silently dropping a failed skill", () => {
    // Belt-and-braces: the contract must explicitly forbid the silent
    // drop so a future "simplification" can't remove the WARN line and
    // claim it's still compliant.
    expect(step7.toLowerCase()).toMatch(/do not silently drop|never silently drop/);
  });

  it("contract requires the malformed-report check to verify the standard output fields", () => {
    // A malformed report is one missing any of the three required output
    // fields. Without naming the fields, "malformed" is too vague to act
    // on.
    expect(step7).toMatch(/criticalFindings\[\]/);
    expect(step7).toMatch(/recommendedChanges\[\]/);
    expect(step7).toMatch(/layoutViolations\[\]/);
  });
});

// ─── Step 2.5: Design plan phase (plan.md is a hard prerequisite) ────────────

describe("SKILL.md — Step 2.5 design plan phase", () => {
  // Scope every assertion to the Step 2.5 section so an incidental mention
  // of "plan" elsewhere in the file can't accidentally satisfy these checks.
  // NOTE: Step 2.5 contains a fenced markdown code block whose contents
  // include `## 1. ...` headings — we must NOT terminate on those. Only
  // terminate on the next `### Step` heading.
  const step25Match = skill.match(/### Step 2\.5[\s\S]*?(?=\n### Step \d)/);
  const step25 = step25Match ? step25Match[0] : "";

  it("Step 2.5 exists with the mandatory-design-plan title", () => {
    expect(step25).not.toBe("");
    expect(skill).toMatch(/### Step 2\.5[^\n]*plan[^\n]*MANDATORY/i);
  });

  it("Step 2.5 mandates writing <workdir>/out/_meta/plan.md BEFORE writing any code", () => {
    expect(step25.toLowerCase()).toContain("plan.md");
    expect(step25.toLowerCase()).toMatch(/mandatory|must/);
    // Order constraint: plan.md must be written BEFORE Steps 3-6.
    // The clause may wrap across a line break — collapse whitespace.
    const collapsed = step25.toLowerCase().replace(/\s+/g, " ");
    expect(collapsed).toMatch(
      /before (writing )?any code|before (step|steps) 3|before composition/,
    );
  });

  it("Step 2.5 targets the canonical path ./out/_meta/plan.md (NOT the workdir root)", () => {
    // The plan.md location is load-bearing: the workdir-root cleanup
    // strips files at <workdir>/plan.md before the build, so a plan
    // written there is LOST. The canonical path
    // <workdir>/out/_meta/plan.md lives inside the preserved ./out/
    // tree (survives cleanup), rides into the S3 skill-output cache
    // tarball (retrievable post-hoc), and is not served as a public
    // route (Astro only routes src/pages/*.astro). All three properties
    // matter — the SKILL.md text must spell out the canonical path
    // verbatim so Claude can't drift back to the workdir-root miswrite.
    expect(step25).toContain("<workdir>/out/_meta/plan.md");
    // Also assert that the worker's downstream pickup is documented —
    // without this, a future Claude could believe plan.md is a dead
    // artifact and stop writing it.
    expect(step25.toLowerCase()).toMatch(/live log|s3|cache/);
  });

  it("Step 2.5 explains WHY the canonical path is preferred (survives cleanup + in cache + not served)", () => {
    // The three rationales are what stop a future SKILL.md edit from
    // "simplifying" the path back to <workdir>/plan.md. Each rationale
    // must be present so the load-bearing properties are documented.
    const lower = step25.toLowerCase();
    expect(lower).toMatch(/survives|cleanup|strip/);
    expect(lower).toMatch(/cache|tarball|s3/);
    expect(lower).toMatch(/not (served|a public route)|public route/);
  });

  it("Step 2.5 explicitly forbids writing plan.md to the workdir root", () => {
    // A "DO NOT write plan.md at <workdir>/plan.md" sentence guards
    // against drift — without it, Claude could "helpfully" put plan.md
    // at the workdir root because that's where the brief.json lives.
    expect(step25).toMatch(/NOT at `?<workdir>\/plan\.md`?|NOT[\s\S]{0,30}workdir root/i);
  });

  it("Step 2.5 declares 'finishing without plan.md is a task failure' (same MUST-language as Step 7)", () => {
    // Mirrors the Step 7 design-review chain's failure language so a future
    // reader knows the plan is as load-bearing as the review chain.
    expect(step25.toLowerCase()).toMatch(/task failure|run is incomplete|incomplete[\s\S]{0,80}run/);
  });

  it("Step 2.5 mentions all 8 mandatory plan sections verbatim", () => {
    // The 8 plan sections are the design contract — if any goes missing
    // from SKILL.md, Claude has no instruction to produce it. Pin all 8
    // headings as literal strings so they cannot drift.
    expect(step25).toContain("Creator narrative & brand position");
    expect(step25).toContain("Design direction");
    expect(step25).toContain("Sections plan");
    expect(step25).toContain("Motion philosophy");
    expect(step25).toContain("Skills to invoke");
    expect(step25).toContain("Effects & accent moments");
    expect(step25).toContain("Anti-goals");
    expect(step25).toContain("Build verification checklist");
  });

  it("Step 2.5 documents the 60fps GPU-only motion rule", () => {
    // The motion-philosophy plan section must call out the GPU-acceleration
    // rule so Claude can't write "we'll animate width/height" into the plan.
    expect(step25).toMatch(/60fps/);
    expect(step25.toLowerCase()).toMatch(/transform.{0,40}opacity|gpu/);
  });

  it("Step 2.5 documents reduced-motion handling in the plan", () => {
    expect(step25.toLowerCase()).toMatch(/reduced[- ]?motion|prefers-reduced-motion/);
  });

  it("Step 2.5 mandates per-section coverage in the Sections plan", () => {
    // The Sections plan must explicitly name the 9 content sections so
    // Claude can't skip writing per-section design moves. Use canonical
    // section names (matching the section table) so /critique's
    // plan-vs-execution check doesn't false-positive on naming drift.
    expect(step25).toMatch(/Hero/);
    expect(step25).toMatch(/Niches|NicheTags/);
    expect(step25).toMatch(/MetricsBand|Metrics/);
    expect(step25).toMatch(/ExampleUGC|Example UGC/);
    expect(step25).toMatch(/BrandBreakdown|Brand breakdown/);
    expect(step25).toMatch(/BrandsMarquee|Brands marquee|Trusted by/);
    expect(step25).toMatch(/Testimonials/);
    expect(step25).toMatch(/About/);
    expect(step25).toMatch(/ContactCTA|Contact/);
  });

  it("Step 2.5 excludes the structural shell from the plan", () => {
    // TrialCountdownBanner / SiteNav / Footer are part of the scaffold
    // contract — they must NOT be part of the per-creator plan, and the
    // skill must say so explicitly so /critique doesn't false-positive
    // on their omission.
    expect(step25).toContain("TrialCountdownBanner");
    expect(step25).toContain("SiteNav");
    expect(step25).toContain("Footer");
    expect(step25.toLowerCase()).toMatch(/structural shell|scaffold contract/);
    expect(step25.toLowerCase()).toMatch(/does not belong|not subject to plan-vs-execution|do not belong/);
  });

  it("Step 2.5 documents that the plan is consumed by Step 7a subagents", () => {
    // The plan is read by the parallel review subagents — without this
    // link, the plan would be a dead artifact.
    expect(step25.toLowerCase()).toMatch(/step 7a/);
    expect(step25.toLowerCase()).toMatch(/subagent[s]?[\s\S]{0,200}plan\.md|plan\.md[\s\S]{0,200}subagent/);
  });

  it("Step 2.5 documents that /critique checks execution-vs-plan alignment", () => {
    expect(step25.toLowerCase()).toMatch(/\/critique[\s\S]{0,200}plan/);
    expect(step25.toLowerCase()).toMatch(
      /execution match[\s\S]{0,40}plan|divergence|did[\s\S]{0,40}execution[\s\S]{0,40}match/i,
    );
  });

  it("Step 2.5 documents the divergence-tracking contract (append to plan.md)", () => {
    // If Claude diverges from the plan during composition, it must
    // document the divergence — silent drift is the failure mode this
    // prevents.
    expect(step25.toLowerCase()).toMatch(/divergence|diverge/);
    expect(step25.toLowerCase()).toMatch(/append|bottom of/);
  });
});

describe("SKILL.md — Step 2.5 plan.md downstream-consumer references", () => {
  // These checks live OUTSIDE the Step 2.5 section because they pin the
  // completion checklist + critique checklist references to the canonical
  // path. The completion checklist sits much later in the file but it
  // is the LAST line of defense — if the checklist still says "workdir
  // root", Claude will follow that even if Step 2.5 was correctly
  // updated.
  it("the completion checklist names ./out/_meta/plan.md as the required path", () => {
    expect(skill).toMatch(/`plan\.md` written to `<workdir>\/out\/_meta\/plan\.md`/);
  });

  it("the completion checklist warns against the workdir-root miswrite", () => {
    // The checklist line must explicitly note that <workdir>/plan.md
    // is WRONG so a future regression where Claude defaults to the
    // workdir-root path is caught by the checklist self-check.
    const checklistTail = skill.slice(skill.indexOf("Design plan confirmation"));
    expect(checklistTail).toMatch(/<workdir>\/plan\.md.{0,200}WRONG|strip/i);
  });
});

// ─── /overdrive vibe-conditional panel + priority order ──────────────────────

describe("SKILL.md — /overdrive vibe-conditional review subagent", () => {
  const step7Match = skill.match(/### Step 7[\s\S]*?(?=\n### Step 8|\n## )/);
  const step7 = step7Match ? step7Match[0] : "";

  it("invokes /overdrive in Step 7a", () => {
    expect(step7).toMatch(/`\/overdrive`/);
  });

  it("Step 7a vibe table includes /overdrive on BOLD_EDITORIAL / VIBRANT / PLAYFUL rows", () => {
    // Each vibe row must list /overdrive so Claude knows when to spawn it.
    const boldRow = step7.split("\n").find((line) => /\| `BOLD_EDITORIAL`/.test(line));
    expect(boldRow, "BOLD_EDITORIAL row missing from vibe table").toBeTruthy();
    if (boldRow) expect(boldRow).toContain("/overdrive");
    const vibrantRow = step7.split("\n").find((line) => /\| `VIBRANT`/.test(line));
    expect(vibrantRow, "VIBRANT row missing from vibe table").toBeTruthy();
    if (vibrantRow) expect(vibrantRow).toContain("/overdrive");
    const playfulRow = step7.split("\n").find((line) => /\| `PLAYFUL`/.test(line));
    expect(playfulRow, "PLAYFUL row missing from vibe table").toBeTruthy();
    if (playfulRow) expect(playfulRow).toContain("/overdrive");
  });

  it("Step 7a vibe table does NOT list /overdrive on MINIMAL / LUXURY / DARK_MODE", () => {
    // /overdrive's moves contradict restrained vibes — it must be skipped.
    const minimalRow = step7.split("\n").find((line) => /\| `MINIMAL`/.test(line));
    expect(minimalRow, "MINIMAL row missing from vibe table").toBeTruthy();
    if (minimalRow) expect(minimalRow).not.toContain("/overdrive");
    const luxuryRow = step7.split("\n").find((line) => /\| `LUXURY`/.test(line));
    expect(luxuryRow, "LUXURY row missing from vibe table").toBeTruthy();
    if (luxuryRow) expect(luxuryRow).not.toContain("/overdrive");
    const darkModeRow = step7.split("\n").find((line) => /\| `DARK_MODE`/.test(line));
    expect(darkModeRow, "DARK_MODE row missing from vibe table").toBeTruthy();
    if (darkModeRow) expect(darkModeRow).not.toContain("/overdrive");
  });

  it("Step 7a documents the 5-subagent panel size for non-restrained vibes", () => {
    // Panel size grew from 4 to 5 with the addition of /overdrive — must
    // be reflected in the prose.
    expect(step7).toMatch(/5 subagents|3 or 5|three or five/i);
  });

  it("/overdrive is explicitly skip-eligible (vibe-conditional) — no spawn-then-ignore middle ground", () => {
    expect(step7.toLowerCase()).toMatch(/\/overdrive[\s\S]{0,200}skip|skip[\s\S]{0,200}\/overdrive/);
    expect(step7).toMatch(/\/overdrive skipped|skipped — vibe|skipped because the vibe/);
  });

  it("contradiction-resolution priority order places /overdrive last (lowest)", () => {
    expect(step7).toContain(
      "`/critique` > `/design-taste-frontend` > `/ui-ux-pro-max` > `/bolder` > `/overdrive`",
    );
  });
});

// ─── /overdrive SKILL.md (the new skill) ────────────────────────────────────

describe("/overdrive SKILL.md", () => {
  const OVERDRIVE_PATH = path.resolve(
    process.cwd(),
    ".claude/skills/overdrive/SKILL.md",
  );
  const overdrive = readFileSync(OVERDRIVE_PATH, "utf-8");

  it("declares the overdrive frontmatter with name + description + user-invocable", () => {
    expect(overdrive).toMatch(/^---/);
    expect(overdrive).toMatch(/name:\s*overdrive/);
    // Description must mention the key positioning vs /bolder.
    expect(overdrive.toLowerCase()).toMatch(/maximalist|past conventional limits|statement/);
    expect(overdrive).toContain("/bolder");
    expect(overdrive).toMatch(/user-invocable:\s*true/);
  });

  it("documents the maximalist typography recipe (display sizes 8rem+)", () => {
    // The clamp recipe is the most-loadbearing concrete move — pin it
    // verbatim so a future "simplification" can't drop it.
    expect(overdrive).toMatch(/clamp\(3rem,\s*12vw,\s*14rem\)/);
    expect(overdrive).toMatch(/font-weight:\s*900/);
    expect(overdrive).toMatch(/letter-spacing:\s*-0\.02em/);
    expect(overdrive).toMatch(/line-height:\s*0\.85/);
  });

  it("documents extreme contrast with single-accent + black/white moments", () => {
    expect(overdrive.toLowerCase()).toMatch(/extreme contrast|stark|contrast/);
    expect(overdrive.toLowerCase()).toMatch(/single[- ]accent|one statement color/);
  });

  it("documents asymmetric off-grid layout moves (rule-breaking)", () => {
    expect(overdrive.toLowerCase()).toMatch(/asymmetric|off[- ]grid/);
    expect(overdrive.toLowerCase()).toMatch(/large numerals|numeral/);
    expect(overdrive.toLowerCase()).toMatch(/vertical[- ]text|writing-mode|sideways/);
  });

  it("documents layered scroll-driven motion (parallax + stagger groups + reveal distances)", () => {
    expect(overdrive.toLowerCase()).toMatch(/parallax/);
    expect(overdrive.toLowerCase()).toMatch(/stagger/);
    expect(overdrive).toMatch(/60[\s-]?80px|60–80px/);
    expect(overdrive).toMatch(/28px/); // baseline distance referenced
  });

  it("honors prefers-reduced-motion (every motion move collapses to instant)", () => {
    expect(overdrive).toMatch(/prefers-reduced-motion/);
    expect(overdrive.toLowerCase()).toMatch(/collapse[s]? to instant|transition: none|reduce/);
  });

  it("documents the effects palette (gradient masks, blur layers, scroll scale/rotate, color cycling, numeral overlays)", () => {
    expect(overdrive.toLowerCase()).toMatch(/gradient mask|mask-image/);
    expect(overdrive.toLowerCase()).toMatch(/blur layer|blur\(/);
    expect(overdrive.toLowerCase()).toMatch(/scale|rotate/);
    expect(overdrive.toLowerCase()).toMatch(/color cycling|color[\s-]?cycle|hover/);
    expect(overdrive.toLowerCase()).toMatch(/large[- ]numeral/);
  });

  it("documents anti-patterns: never break a11y, scaffold contracts, brief personality", () => {
    expect(overdrive.toLowerCase()).toMatch(/anti[- ]patterns?/);
    // a11y floor
    expect(overdrive).toMatch(/WCAG|AA|contrast/);
    expect(overdrive.toLowerCase()).toMatch(/focus ring/);
    expect(overdrive.toLowerCase()).toMatch(/semantic html/);
    // scaffold contracts
    expect(overdrive).toContain("src/components/**");
    expect(overdrive).toContain("tokens.css");
    expect(overdrive).toContain("tailwind.config.ts");
    expect(overdrive).toContain("index.astro");
    // personality mismatch on restrained vibes
    expect(overdrive).toMatch(/MINIMAL|LUXURY|DARK_MODE/);
  });

  it("defers scaffold-contract authority to the parent ugc-portfolio-maker SKILL.md", () => {
    // The parent skill owns the authoritative list of allowed touchpoints
    // (Base.astro font links, public/assets/ copies, etc.) so /overdrive
    // must not contradict it — it must defer.
    expect(overdrive).toMatch(/ugc-portfolio-maker SKILL\.md|parent[\s\S]{0,60}skill/i);
    expect(overdrive.toLowerCase()).toMatch(/defer|authoritative/);
  });

  it("includes concrete code reference patterns (CSS recipes)", () => {
    // At least one CSS code block should appear — the recipes are why this
    // skill is concrete enough to act on.
    expect(overdrive).toMatch(/```css/);
  });

  it("documents the 60fps frame rate target with GPU-only animated properties", () => {
    expect(overdrive).toMatch(/60fps/);
    expect(overdrive).toMatch(/transform/);
    expect(overdrive).toMatch(/opacity/);
    // Layout-triggering props called out as forbidden in transitions.
    expect(overdrive.toLowerCase()).toMatch(/never animate[\s\S]{0,200}(top|width|height|padding|margin)/);
  });

  it("includes a verification checklist", () => {
    expect(overdrive.toLowerCase()).toContain("verify");
    expect(overdrive).toMatch(/\[ \]/); // checkbox-style
  });
});
