/**
 * FIVE RADII, NINE NAMES — NAME THE ROLE INSTEAD.
 *
 * Owner, 2026-08-26: *"wouldn't a standard corner radius be better for the
 * design language?"*
 *
 * One radius everywhere would be worse, not better: 12px on a 20px badge is a
 * pill, 4px on a full-bleed card is a box. The language already has the right
 * answer — `docs/design/NOTION-LAYER.md` § "Radius":
 *
 *     cards 12  ·  buttons 8  ·  inputs 8  ·  badges 4  ·  pills 9999
 *
 * (That section explicitly AMENDS `docs/design/RIPPLE-LINEAR-SPEC.md:183`,
 * which still says buttons are 6px. NOTION-LAYER wins.)
 *
 * The defect was never the scale, it was the NAMING. `tailwind.config.ts`
 * clamps nine numeric aliases onto those five values, so `lg` and `md` are the
 * same 8px, and `xl`/`2xl`/`3xl` are the same 12px. Nothing in the name `lg`
 * says "control" and nothing in `xl` says "card" — so a card picked up
 * `rounded-lg` (8px) and a 40px icon box picked up `rounded-xl` (12px), and
 * both looked perfectly plausible in review. ~36 spots had drifted that way,
 * including `components/ui/Button.tsx`, whose `ghost` and `danger` variants
 * rendered the 12px CARD radius while `primary`/`secondary` took 8px from
 * `.glass-button` — one primitive, two different corners.
 *
 * So: four ROLE-named utilities, `rounded-card` / `rounded-control` /
 * `rounded-badge` / `rounded-pill`. A wrong one now reads as wrong.
 *
 * WHAT THIS TEST DELIBERATELY DOES NOT DO: it does not ban `rounded-lg` or
 * `rounded-xl` repo-wide. ~2200 call sites use them CORRECTLY, they still map
 * to the right pixels, and a test that banned them would be permanently red
 * and would get deleted rather than obeyed. This pins the vocabulary and the
 * one primitive that regressed.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { stripComments } from "./strip-comments";

const ROOT = join(__dirname, "..", "..");
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

/** The five real values. Everything else is an alias onto one of these. */
const TOKENS: ReadonlyArray<readonly [string, string, string]> = [
  ["--radius", "0.5rem", "the shadcn base radius — a CONTROL (button/input/select)"],
  ["--radius-card", "0.75rem", "cards: 12px"],
  ["--radius-control", "0.5rem", "buttons and inputs: 8px"],
  ["--radius-badge", "0.25rem", "badges: 4px"],
  ["--radius-pill", "9999px", "pills"],
];

/** role utility -> the token it must resolve to. */
const ROLES: ReadonlyArray<readonly [string, string]> = [
  ["card", "--radius-card"],
  ["control", "--radius-control"],
  ["badge", "--radius-badge"],
  ["pill", "--radius-pill"],
];

describe("the radius vocabulary is five values with role names", () => {
  it("app/globals.css still defines all five tokens at their spec'd values", () => {
    const css = read("app/globals.css");
    for (const [name, value, why] of TOKENS) {
      // `\s*:` and a value-terminating `;` so `--radius` cannot be satisfied
      // by a match inside `--radius-card`.
      const declared = new RegExp(`${name}\\s*:\\s*${value.replace(".", "\\.")}\\s*;`);
      expect(declared.test(css), `${name} must be ${value} — ${why}`).toBe(true);
    }
  });

  it("tailwind.config.ts exposes the four role names, each on the right token", () => {
    const config = stripComments(read("tailwind.config.ts"));
    for (const [role, token] of ROLES) {
      const mapped = new RegExp(`\\b${role}\\s*:\\s*'var\\(${token}\\)'`);
      expect(
        mapped.test(config),
        `borderRadius.${role} must map to var(${token}) so \`rounded-${role}\` ` +
          `is the role-named way to spell it`,
      ).toBe(true);
    }
  });

  it("the legacy numeric aliases survive — ~2200 call sites depend on them", () => {
    const config = stripComments(read("tailwind.config.ts"));
    // Deleting any of these would silently drop the utility and render those
    // call sites at radius 0. Adding role names must never be a migration.
    for (const alias of ["sm", "DEFAULT", "md", "lg", "xl", "'2xl'", "'3xl'", "full"]) {
      expect(
        // `[\\s,{]` not `\\b`: the quoted aliases start with `'`, which is not a
        // word character, so `\\b` would never match `'2xl'`.
        new RegExp(`[\\s,{]${alias}\\s*:\\s*'(var\\(--radius[a-z-]*\\)|0px)'`).test(config),
        `borderRadius.${alias} must stay mapped — removing it breaks existing \`rounded-*\` uses`,
      ).toBe(true);
    }
  });

  it("Button.tsx uses no CARD radius on any variant — buttons are 8px", () => {
    const button = stripComments(read("components/ui/Button.tsx"));
    // `rounded-xl`/`2xl`/`3xl` all resolve to --radius-card (12px). A button
    // is a control. This is the regression that was just fixed: `ghost` and
    // `danger` carried `rounded-xl` while `primary`/`secondary` took 8px from
    // `.glass-button`, so the shared primitive shipped two different corners.
    const cardRadius = button.match(/\brounded-(?:xl|2xl|3xl)\b/g) ?? [];
    expect(
      cardRadius,
      "components/ui/Button.tsx must not use a card radius — use `rounded-control` (8px), " +
        'per docs/design/NOTION-LAYER.md § "Radius"',
    ).toEqual([]);
    // ...and it must positively carry the role name, so this cannot be
    // "passed" by deleting the radius entirely.
    expect(button).toMatch(/\brounded-control\b/);
  });

  it("GUARDS THE GUARD: the card-radius detector actually fires", () => {
    // If the regex above ever stops matching, the previous test goes green on
    // a Button that has quietly gone back to 12px. Prove it still bites.
    const regressed = 'ghost: "text-themed-muted bg-themed-hover rounded-xl",';
    expect(stripComments(regressed).match(/\brounded-(?:xl|2xl|3xl)\b/g)).toEqual([
      "rounded-xl",
    ]);
    // ...and prove stripComments is not what is doing the work: a card radius
    // named only in PROSE must NOT trip it.
    const prose = "// buttons are 8px, never rounded-xl (that is the card radius)";
    expect(stripComments(prose).match(/\brounded-(?:xl|2xl|3xl)\b/g)).toBe(null);
  });
});
