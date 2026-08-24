/**
 * Guard: `DEFAULT_RUNGS` in lib/brand-theme.ts IS the app's own surface ladder.
 *
 * WHY THIS EXISTS. `DEFAULT_RUNGS` is never painted. It is the CLAMP SURFACE
 * for org primary-colour contrast maths — the ladder a brand's stored colour is
 * measured against to clear its 3:1 fill floor (`ACTION_CONTRAST_FLOOR`) and its
 * 4.5:1 ink floor (`PRIMARY_TEXT_CONTRAST_FLOOR`). Because nothing renders it,
 * a wrong value is invisible: no screenshot, no visual review, and no other test
 * catches it. It drifted for exactly that reason — the light rungs still read
 * `#f4f2ef → #faf9f7`, the retired tan, after app/globals.css moved to
 * `#f7f7f5 → #fbfbfa`. A few points of luminance, but a brand colour sitting on
 * the 3:1 boundary gets clamped to the wrong side of it.
 *
 * The module cannot import the tokens: it runs on the server to emit a <style>
 * block and app/globals.css is Tailwind source, not data. So the values are
 * mirrored there and pinned here.
 *
 * This is an EQUALITY test on purpose, not a floor. The whole failure mode is
 * "close, but not the app's canvas", which any tolerance would wave through.
 *
 * Parses globals.css the same way __tests__/design/palette-contrast.test.ts
 * does. Paths resolve from `import.meta.url`, never `process.cwd()`, so a
 * cross-worktree run audits the tree it lives in.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { DEFAULT_RUNGS } from "@/lib/brand-theme";

const CSS = readFileSync(
  fileURLToPath(new URL("../../app/globals.css", import.meta.url)),
  "utf8",
);

const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "");

function block(startMarker: string): Record<string, string> {
  const i = CSS.indexOf(startMarker);
  if (i < 0) throw new Error(`globals.css: cannot find block ${startMarker}`);
  const end = CSS.indexOf("\n  }", i);
  const body = stripComments(CSS.slice(i, end));
  const out: Record<string, string> = {};
  for (const m of body.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g))
    out[m[1]] = m[2].trim();
  return out;
}

/** rung 0 (page canvas) → rung 1 (cards) → rung 2 (elevated panels). */
const LADDER_TOKENS = [
  "--background",
  "--surface",
  "--surface-secondary",
] as const;

const THEMES = [
  ["light", "  :root,\n  .light {"],
  ["dark", "  .dark {"],
] as const;

function ladderFromCss(marker: string, label: string): string[] {
  const tokens = block(marker);
  return LADDER_TOKENS.map((t) => {
    const raw = tokens[t];
    if (raw === undefined)
      throw new Error(`${label}: ${t} missing from globals.css`);
    if (!/^#[0-9a-f]{6}$/i.test(raw))
      throw new Error(`${label}: ${t} is not a plain hex value (${raw})`);
    return raw.toLowerCase();
  });
}

describe("DEFAULT_RUNGS mirrors the app's surface ladder", () => {
  it("finds both theme blocks in globals.css", () => {
    // Without this, a renamed selector would make every assertion below throw
    // for the wrong reason — or, with a looser parser, pass vacuously.
    for (const [, marker] of THEMES)
      expect(CSS.includes(marker), `missing block: ${marker}`).toBe(true);
  });

  for (const [mode, marker] of THEMES) {
    it(`${mode}: DEFAULT_RUNGS equals --background / --surface / --surface-secondary`, () => {
      const fromCss = ladderFromCss(marker, mode);
      expect(
        DEFAULT_RUNGS[mode].map((h) => h.toLowerCase()),
        `lib/brand-theme.ts DEFAULT_RUNGS.${mode} must restate the ${mode} ` +
          `ladder in app/globals.css. Nothing paints DEFAULT_RUNGS — it is the ` +
          `clamp surface every org primary-colour contrast ratio is measured ` +
          `against, so a stale value is silently wrong maths, not a visual bug. ` +
          `Update lib/brand-theme.ts to [${fromCss.join(", ")}].`,
      ).toEqual(fromCss);
    });
  }
});
