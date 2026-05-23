/**
 * Integration regression net for the portfolio worker phase ordering.
 *
 * `worker/portfolio.ts` is the orchestrator for AI portfolio generation. It
 * emits `logger.phase(...)` lines that the admin / status UI rely on to
 * show "what step is this job on". This test pins the exact ORDERED set of
 * phase strings the worker emits in a happy-path generation, so any future
 * refactor that drops, renames, or reorders a phase fails loudly here
 * instead of going unnoticed until an admin notices a missing row in the
 * live log.
 *
 * It deliberately does NOT boot BullMQ or call the real generation
 * pipeline — that would require a Redis + Vercel + Claude CLI integration
 * harness. Instead it greps the worker source for `logger.phase(`
 * occurrences and asserts the set + relative ordering of literal phase
 * strings present at module load time. Cheap, hermetic, and load-bearing
 * the moment anyone reorders the file.
 *
 * Added in the consolidated codex review (see also: PortfolioJobSkip in
 * worker/portfolio.ts) to ensure the structured-failure phase tagging the
 * admin UI surfaces stays aligned with the actual code path.
 */
import { readFileSync } from "fs";
import path from "path";
import { describe, it, expect } from "vitest";

const WORKER_PATH = path.resolve(__dirname, "../../worker/portfolio.ts");

/**
 * Extract the literal-string argument of every `logger.phase("...")` call in
 * the worker source. Skips template literals (e.g. ``logger.phase(`job ${id}
 * started…`)``) so we only pin the stable, hard-coded phases — a template
 * literal's variable parts would make the test flaky.
 */
function extractLiteralPhases(source: string): string[] {
  // Match logger.phase("…") or logger.phase('…') where the arg is a single
  // quoted string with no embedded interpolation.
  const re = /logger\.phase\(\s*"([^"\\]*(?:\\.[^"\\]*)*)"\s*[,)]/g;
  const out: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(source)) !== null) {
    out.push(m[1]);
  }
  return out;
}

describe("worker/portfolio.ts — phase ordering invariants", () => {
  const source = readFileSync(WORKER_PATH, "utf8");
  const phases = extractLiteralPhases(source);

  it("emits at least the core pre-CLI / CLI / post-CLI phase set", () => {
    // Each of these must appear at least once. Order is checked separately
    // — this catches accidental deletions even if order has churn.
    const required = [
      "preparing workdir",
      "resolving admin brand library",
      "writing brief + signing assets",
      "seeding workdir with skill + scaffold",
      "claude CLI exited cleanly — checking ./out",
      "npm install (generated site)",
      "npm run build (generated site)",
      "deploying to Vercel",
      "deploy complete",
    ];
    for (const r of required) {
      expect(phases, `phase string missing: ${r}`).toContain(r);
    }
  });

  it("orders the pipeline phases pre-CLI → CLI → build → deploy", () => {
    // Index of each phase's FIRST occurrence — used to verify the
    // pipeline's left-to-right invariant. A refactor that moves "deploy
    // complete" above "npm install" would fail this test loudly.
    const indexOf = (s: string): number => phases.indexOf(s);
    const order: [string, string][] = [
      // pre-CLI setup
      ["preparing workdir", "resolving admin brand library"],
      ["resolving admin brand library", "writing brief + signing assets"],
      ["writing brief + signing assets", "seeding workdir with skill + scaffold"],
      // CLI section — the spawning phase uses a template literal so it's not
      // in the literal set; pin via the "exited cleanly" marker which IS a
      // literal.
      ["seeding workdir with skill + scaffold", "claude CLI exited cleanly — checking ./out"],
      // build + deploy
      ["claude CLI exited cleanly — checking ./out", "npm install (generated site)"],
      ["npm install (generated site)", "npm run build (generated site)"],
      ["npm run build (generated site)", "deploying to Vercel"],
      ["deploying to Vercel", "deploy complete"],
    ];
    for (const [a, b] of order) {
      const ia = indexOf(a);
      const ib = indexOf(b);
      expect(ia, `phase string missing: ${a}`).toBeGreaterThanOrEqual(0);
      expect(ib, `phase string missing: ${b}`).toBeGreaterThanOrEqual(0);
      expect(ia, `phase out of order — "${a}" must come before "${b}"`).toBeLessThan(
        ib,
      );
    }
  });
});

describe("worker/portfolio.ts — structured-failure phase set parity", () => {
  // Pin the failure-phase strings the worker actually throws via
  // GenerationError. If a phase tag is introduced in the worker without
  // adding it to GenerationErrorPhase (and friendlyPhaseSummary), the admin
  // UI shows the unsanitized fallback. This test surfaces the mismatch.
  const source = readFileSync(WORKER_PATH, "utf8");

  function extractPhaseTags(): Set<string> {
    // Match either `new GenerationError("PHASE", …)` or the shorthand
    // `throw new GenerationError(e.phase, …)`. The latter forwards an
    // already-tagged phase, so we just collect literal tags here.
    const re = /new\s+GenerationError\(\s*"([A-Z_]+)"/g;
    const out = new Set<string>();
    let m: RegExpExecArray | null;
    while ((m = re.exec(source)) !== null) {
      out.add(m[1]);
    }
    return out;
  }

  it("every literal GenerationError phase tag exists in GenerationErrorPhase", async () => {
    const tags = extractPhaseTags();
    // Load the lib at runtime so a phase rename in lib/portfolio/generation-error.ts
    // surfaces here in the same test run.
    const lib = await import("@/lib/portfolio/generation-error");
    // Use friendlyPhaseSummary as the surface — it switches on every
    // phase and falls back to "Generation hit a snag" for UNKNOWN.
    for (const tag of tags) {
      const summary = lib.friendlyPhaseSummary(
        tag as Parameters<typeof lib.friendlyPhaseSummary>[0],
      );
      // The "UNKNOWN" fallback title is a deliberate catch-all for tags
      // the UI doesn't recognise. A worker emitting an unrecognised tag
      // must NOT silently map to the catch-all — so any worker tag that
      // lands on the fallback title fails the test (unless the tag IS
      // "UNKNOWN").
      const fallbackTitle = lib.friendlyPhaseSummary("UNKNOWN").title;
      if (tag !== "UNKNOWN") {
        expect(
          summary.title,
          `worker emits GenerationError("${tag}") but friendlyPhaseSummary falls through to the UNKNOWN catch-all — add a case to lib/portfolio/generation-error.ts`,
        ).not.toBe(fallbackTitle);
      }
    }
  });
});
