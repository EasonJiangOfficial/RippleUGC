/**
 * Every phase pill's classes must live somewhere Tailwind actually scans.
 *
 * ═══ THE BUG ═══════════════════════════════════════════════════════════════
 * `PHASE_PILL_STYLES` lived in `lib/planner/creative-phase.ts`.
 * `tailwind.config.ts` scans `./app/**` and `./components/**` and nothing else,
 * so those class literals were only emitted when the identical string happened
 * to appear in a scanned file too. Measured 2026-08-10:
 *
 *   bg-blue-500/15    -> 2 scanned files -> emitted -> Filming had a pill
 *   bg-amber-500/15   -> 1              -> emitted -> Feedback had a pill
 *   bg-purple-500/15  -> 0              -> PURGED  -> Editing rendered bare
 *   bg-red-500/15     -> 0              -> PURGED  -> Publish error bare
 *   bg-emerald-500/15 -> 0              -> PURGED  -> Posted bare
 *
 * Three pills had never rendered. The three that worked did so by coincidence.
 *
 * This guard is deliberately about LOCATION, not about the colours: the colours
 * were never the problem. If someone moves the map back under `lib/` — or adds
 * a second phase-styling map there — this fails.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect } from "vitest";

import { PHASE_PILL_STYLES } from "@/components/posts/phase-pill-styles";
import { CREATIVE_PHASES } from "@/lib/planner/creative-phase";

const STYLES_PATH = "components/posts/phase-pill-styles.ts";

function walk(dir: string, out: string[] = []): string[] {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of entries) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === "node_modules" || name === ".next") continue;
      walk(full, out);
    } else if (name.endsWith(".ts") || name.endsWith(".tsx")) {
      out.push(full);
    }
  }
  return out;
}

const stripComments = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

describe("phase pill classes are emitted, not purged", () => {
  it("the style map lives under a Tailwind-scanned path", () => {
    const src = readFileSync(join(process.cwd(), STYLES_PATH), "utf8");
    expect(src).toContain("PHASE_PILL_STYLES");
    // `components/` is in tailwind.config.ts's content globs. If this file is
    // ever moved, this read throws and the failure names the reason.
  });

  it("no phase styling map has crept back into lib/ or worker/", () => {
    const offenders = [
      ...walk(join(process.cwd(), "lib")),
      ...walk(join(process.cwd(), "worker")),
    ]
      .filter((f) => !f.includes("__tests__"))
      .filter((f) => stripComments(readFileSync(f, "utf8")).includes("PHASE_PILL_STYLES"))
      .map((f) => f.replace(process.cwd() + "/", ""));

    // Comments are stripped first: `creative-phase.ts` and `grouping.ts` both
    // legitimately NAME the constant while explaining where it went.
    expect(offenders).toEqual([]);
  });

  it("every phase has a background class, so none can render bare", () => {
    // The user-visible symptom was a pill with text and no plate. A phase whose
    // className carries no `bg-` cannot look like a pill at all.
    for (const phase of CREATIVE_PHASES) {
      const style = PHASE_PILL_STYLES[phase];
      expect(style, `${phase} has no style entry`).toBeDefined();
      expect(style.className, `${phase} has no background`).toMatch(/\bbg-/);
      expect(style.label.length).toBeGreaterThan(0);
    }
  });

  it("styling is token-based, not raw palette numbers", () => {
    // The V2.1 language is token-driven; a raw `bg-purple-500/15` is both
    // off-language and (historically) the thing that got purged.
    for (const phase of CREATIVE_PHASES) {
      const cn = PHASE_PILL_STYLES[phase].className;
      expect(cn, `${phase} still uses a raw palette colour`).not.toMatch(
        /\b(bg|text)-(red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3}\b/,
      );
    }
  });
});
