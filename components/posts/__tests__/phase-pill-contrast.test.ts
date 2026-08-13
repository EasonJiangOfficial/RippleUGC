/**
 * Phase pill label contrast — COMPUTED, not asserted from a comment.
 *
 * ═══ THE BUG ═══════════════════════════════════════════════════════════════
 * Flagged by a Codex review, 2026-08-10, and measuring it proved the claim.
 * Each pill paints its label in a token and its plate in a TINT OF THAT SAME
 * TOKEN. The tint drags the plate toward the text, so the token's documented
 * headroom against the page ("--color-success: #077453; 5.54:1 on bg") is not
 * the headroom the label actually gets. At the original 16% self-tint, POSTED
 * measured 4.42:1 against its own plate. The label is 11px `text-micro` —
 * normal-size text, so WCAG AA is 4.5:1. A real failure.
 *
 * ═══ THE BACKPORT REGRESSION (#1291) ════════════════════════════════════════
 * #1291 backported an EARLIER form of the pills that mixed with `transparent`
 * instead of `var(--surface)` — `bg-[color-mix(in_srgb,var(--link)_6%,
 * transparent)]`. That makes the plate TRANSLUCENT: whatever the row paints
 * underneath (`--surface`, `--surface-hover`, `--surface-secondary`, `--sel`)
 * bleeds through, so the ratio computed against an assumed `--surface` base
 * was never the ratio the label actually got on a hovered or selected row.
 * The fix mixes with `var(--surface)` so the plate is OPAQUE — the label's
 * background is the plate itself, a fixed colour unaffected by row state.
 * This test asserts that shape directly (`OPAQUE_BASE_TOKEN` below), not just the
 * resulting ratio, because a translucent mix can still happen to clear 4.5:1
 * against whichever single base a test composites over — that's exactly how
 * #1291 shipped: right ratio, wrong (row-dependent) base.
 *
 * ═══ WHY THIS TEST RECOMPUTES EVERYTHING ═══════════════════════════════════
 * The obvious guard — assert the class string says `12%` — passes forever
 * while someone darkens `--color-success` in globals.css and silently breaks
 * the same contrast from the other side. This repo has already shipped a
 * contrast defect that way (#1211, a 1.24:1 button). So both inputs are read
 * from source: the tint percentages out of PHASE_PILL_STYLES, the hexes out of
 * app/globals.css. Change either one badly and this fails with the real ratio.
 *
 * Both themes. The plate mixes into `--surface` literally (the second
 * `color-mix` argument), so once opaque that is the only base that matters —
 * unlike the translucent bug above, an opaque plate cannot be affected by
 * what it sits on, which is the whole point of the fix.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect } from "vitest";

import { PHASE_PILL_STYLES } from "@/components/posts/phase-pill-styles";
import { CREATIVE_PHASES } from "@/lib/planner/creative-phase";

/** 11px `text-micro` is normal-size text: AA is 4.5:1, not the 3:1 large-text bar. */
const AA_NORMAL_TEXT = 4.5;

type Rgb = readonly [number, number, number];

const hex = (value: string): Rgb => {
  const raw = value.replace("#", "").trim();
  const full =
    raw.length === 3
      ? raw
          .split("")
          .map((c) => c + c)
          .join("")
      : raw;
  return [
    parseInt(full.slice(0, 2), 16),
    parseInt(full.slice(2, 4), 16),
    parseInt(full.slice(4, 6), 16),
  ] as const;
};

const channel = (c: number) => {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};

const luminance = ([r, g, b]: Rgb) =>
  0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);

const contrast = (a: Rgb, b: Rgb) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

/**
 * `color-mix(in srgb, C N%, base)` is a weighted average of the two colours —
 * the same maths as an alpha composite of `fg` over `base`, whether `base` is
 * literally another opaque colour (the fixed post-fix shape) or the page
 * showing through a translucent `transparent` mix (the pre-fix bug this test
 * now forbids). Reused for both so a regression to `transparent` still gets a
 * real ratio computed against whatever `base` this call is given.
 */
const composite = (fg: Rgb, percent: number, base: Rgb): Rgb => {
  const a = percent / 100;
  return [
    Math.round(fg[0] * a + base[0] * (1 - a)),
    Math.round(fg[1] * a + base[1] * (1 - a)),
    Math.round(fg[2] * a + base[2] * (1 - a)),
  ] as const;
};

const CSS = readFileSync(join(process.cwd(), "app/globals.css"), "utf8");

/**
 * Pull one theme block's custom properties. Light lives in `:root,\n.light {`,
 * dark in `.dark {`. Brace-matched rather than regexed to the closing `}` so a
 * nested rule inside the block can't truncate the scan.
 */
function themeTokens(selector: RegExp): Record<string, string> {
  const start = CSS.search(selector);
  expect(start, `theme block ${selector} not found in app/globals.css`).toBeGreaterThan(-1);
  const open = CSS.indexOf("{", start);
  let depth = 0;
  let end = open;
  for (let i = open; i < CSS.length; i++) {
    if (CSS[i] === "{") depth++;
    else if (CSS[i] === "}" && --depth === 0) {
      end = i;
      break;
    }
  }
  const block = CSS.slice(open, end);
  const out: Record<string, string> = {};
  for (const m of block.matchAll(/(--[\w-]+)\s*:\s*(#[0-9a-fA-F]{3,8})\s*;/g)) {
    out[m[1]] = m[2];
  }
  return out;
}

const THEMES = {
  light: themeTokens(/^\s*:root,\s*\n\s*\.light\s*\{/m),
  dark: themeTokens(/^\s*\.dark\s*\{/m),
} as const;

/**
 * The plate must mix into `var(--surface)` — an opaque colour — never
 * `transparent`. Mixing with `transparent` is exactly the #1291 regression:
 * it makes the plate translucent, so the row underneath (which may be
 * `--surface-hover`, `--surface-secondary`, or `--sel`, not `--surface`)
 * bleeds through and the computed ratio stops describing what renders.
 */
const OPAQUE_BASE_TOKEN = "--surface";

/**
 * `bg-[color-mix(in_srgb,var(--x)_14%,var(--surface))] text-[var(--x)]`
 *
 * ⚠️ The second operand must be `var(--surface)`, NEVER `transparent`. A
 * transparent mix is a TRANSLUCENT plate: whatever the row is doing underneath
 * (`--surface-hover`, `--surface-secondary`, `--sel`, focus overlays) shows
 * through and changes the label's effective background. A second Codex review
 * caught exactly that, and recomputation showed NO tint rescues it — at 8%,
 * the lowest that still reads as a plate, light `--surface-hover` still gives
 * warning 4.42:1 and success 4.30:1. Opacity is the fix, not a smaller tint.
 */
function parsePill(className: string) {
  const plate = className.match(
    /bg-\[color-mix\(in_srgb,var\((--[\w-]+)\)_(\d+)%,var\((--[\w-]+)\)\)\]/,
  );
  const text = className.match(/text-\[var\((--[\w-]+)\)\]/);
  return plate && text
    ? {
        tintToken: plate[1],
        percent: Number(plate[2]),
        baseToken: plate[3],
        textToken: text[1],
      }
    : null;
}

describe("phase pill labels clear AA against their own tinted plate", () => {
  it("every theme block actually yielded tokens (guards the parser)", () => {
    // A regex that silently matches nothing would make every assertion below
    // vacuous. Fail loudly instead.
    for (const [name, tokens] of Object.entries(THEMES)) {
      expect(Object.keys(tokens).length, `${name} parsed no tokens`).toBeGreaterThan(10);
      expect(tokens[OPAQUE_BASE_TOKEN], `${name} is missing ${OPAQUE_BASE_TOKEN}`).toBeDefined();
    }
  });

  for (const phase of CREATIVE_PHASES) {
    it(`${phase} plate is opaque and readable in both themes`, () => {
      const parsed = parsePill(PHASE_PILL_STYLES[phase].className);
      if (!parsed) {
        // NOT_STARTED is a plain black/white wash with a `text-themed-muted`
        // label — no color-mix, no token pair, nothing for this maths to say.
        // Assert that it is that shape rather than letting an unparseable
        // className skip the check silently.
        expect(
          PHASE_PILL_STYLES[phase].className,
          `${phase} has neither a color-mix plate nor the neutral wash — this test cannot see it`,
        ).toMatch(/bg-(black|white)\/\d+/);
        return;
      }

      // The plate must be OPAQUE. This is the whole mechanism: an opaque plate
      // makes contrast a property of the pill, not of the row it happens to
      // sit on, so `--surface-hover` / `--sel` / focus overlays cannot break it.
      expect(
        parsed.baseToken,
        `${phase} mixes its plate with ${parsed.baseToken}; it must be an OPAQUE ` +
          `token so row hover/selection cannot bleed through. See the docblock.`,
      ).toBe("--surface");

      for (const [themeName, tokens] of Object.entries(THEMES)) {
        const ink = tokens[parsed.textToken];
        const tint = tokens[parsed.tintToken];
        const base = tokens[parsed.baseToken];
        expect(ink, `${themeName} defines no ${parsed.textToken}`).toBeDefined();
        expect(tint, `${themeName} defines no ${parsed.tintToken}`).toBeDefined();
        expect(base, `${themeName} defines no ${parsed.baseToken}`).toBeDefined();

        const plate = composite(hex(tint), parsed.percent, hex(base));
        const ratio = contrast(hex(ink), plate);
        expect(
          ratio,
          `${phase} in ${themeName}: label ${ink} on plate ` +
            `${parsed.tintToken}@${parsed.percent}% over ${parsed.baseToken} measures ` +
            `${ratio.toFixed(2)}:1, below the ${AA_NORMAL_TEXT}:1 AA bar for 11px text. ` +
            `Lower the tint percentage.`,
        ).toBeGreaterThanOrEqual(AA_NORMAL_TEXT);
      }
    });
  }

  it("no pill plate is translucent — `transparent` mixes are forbidden", () => {
    // Guards the mechanism directly, so a future edit cannot quietly reintroduce
    // a see-through plate and reopen the row-state contrast hole.
    const src = readFileSync(
      join(process.cwd(), "components/posts/phase-pill-styles.ts"),
      "utf8",
    ).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    expect(src).not.toMatch(/color-mix\([^)]*transparent/);
  });

  it("Filming and Editing stay distinguishable from each other", () => {
    // They deliberately share `--link` and differ only by tint strength. If a
    // contrast fix ever flattens them toward the same percentage, the phases
    // become indistinguishable — a legibility fix that costs meaning.
    const filming = parsePill(PHASE_PILL_STYLES.FILMING.className);
    const editing = parsePill(PHASE_PILL_STYLES.EDITING.className);
    expect(filming).not.toBeNull();
    expect(editing).not.toBeNull();
    expect(filming!.tintToken).toBe(editing!.tintToken);
    expect(editing!.percent - filming!.percent).toBeGreaterThanOrEqual(8);
  });
});
