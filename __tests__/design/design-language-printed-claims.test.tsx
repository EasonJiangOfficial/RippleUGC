// @vitest-environment jsdom
/**
 * Ripple V2 design-language page — the claims it prints in words are true.
 *
 * Most of this page is measured: the swatch ratios are re-derived, the type
 * scale is read back off the sheet, every token reference is resolved. But
 * three claims are plain COPY, hand-typed beside the thing they describe, and
 * nothing joins the copy to the thing:
 *
 *  1. HEXES PRINTED AS TEXT. The masthead's IKB block paints a literal
 *     `#002FA7` and prints the string "#002FA7" beside it; the footer signs
 *     off "Signal · Grid · Klein #002FA7". Neither is derived from
 *     `--dl-accent` — they are two more copies of the pigment. Re-point the
 *     accent (the Klein-vs-#2B2BE8 argument in section 01 is exactly the
 *     conversation that would) and the page keeps advertising the old number
 *     in two places, one of them a 120px block of the NEW colour. A design
 *     page that misprints its own pigment is worse than no page: a reviewer
 *     copies the hex out of it.
 *
 *  2. THE PALETTE PANEL AS DOCUMENTATION. Section 01 is the page's answer to
 *     "what colours are in this system", and the planner in section 06 paints
 *     five statuses out of five tokens. Nothing checks that the panel for a
 *     theme documents the pigments that theme actually spends. It did not:
 *     Night paints REVIEW in `--dl-warn: #E2C14B` and the Night panel listed
 *     nine swatches with no warn among them — a pigment on the page that the
 *     palette never admits to. design-language-tokens.test.ts binds swatch to
 *     token, but only through a HAND-WRITTEN list, which is blind in exactly
 *     this direction: a token nobody wrote a binding for has no binding to
 *     fail. This walks it the other way — from the paint the page spends to
 *     the panel that is supposed to name it.
 *
 *  3. THE SPEC POINTER. The footer tells a reviewer the written spec is at
 *     `docs/design/ripple-v2-visual-spec.md`. Rename or move that file and
 *     the footer sends them nowhere, silently.
 *
 * Everything below walks the REAL rendered page and the REAL stylesheet.
 */
import React from "react";
import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";
import { existsSync } from "node:fs";
import { join } from "node:path";

import { DesignLanguageClient } from "@/app/review/harness/design-language/DesignLanguageClient";
import { TOKENS, parseHex, parseRgba, type RGB, type Theme } from "./dl-colour";

const REPO = join(__dirname, "..", "..");
const THEMES: Theme[] = ["light", "dark"];

const mount = (theme: Theme) => render(<DesignLanguageClient initialTheme={theme} />).container;

/** jsdom hands an inline `background: #002FA7` back as `rgb(0, 47, 167)`. */
function rgbOf(value: string): RGB | null {
  return parseHex(value) ?? parseRgba(value)?.rgb ?? null;
}

const same = (a: RGB | null, b: RGB | null) =>
  !!a && !!b && a[0] === b[0] && a[1] === b[1] && a[2] === b[2];

/**
 * Every readable text node on the page, with the element that carries it.
 * Sweeping NODES rather than `container.textContent` matters: textContent
 * butts adjacent spans together ("…spec.md" + "WCAG AA" -> "…spec.mdWCAG"),
 * which silently breaks any word-boundary match against it.
 */
function textNodes(container: HTMLElement): Array<{ text: string; el: HTMLElement }> {
  const walker = container.ownerDocument.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  const out: Array<{ text: string; el: HTMLElement }> = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    // The scoped stylesheet ships inside a <style> as text; it is the paint
    // itself, not a claim about the paint.
    const el = n.parentElement;
    if (!el || el.tagName === "STYLE") continue;
    out.push({ text: n.textContent ?? "", el });
  }
  return out;
}

/**
 * Hexes printed in the MONO voice — swatch chips, the masthead IKB label, the
 * footer sign-off. The page's own type rule is "Inter for everything spoken;
 * Geist Mono for everything counted", and a hex set in mono is a specimen: a
 * number the reviewer is meant to copy. Prose (`.dl-sm`, `.dl-body`) is where
 * the page names colours it deliberately does NOT paint — #2B2BE8, the
 * brighter blue section 01 argues against, and the killed teal #4AE8C8 — so
 * prose is out of scope for this law by design, not by convenience.
 */
function printedSpecimenHexes(container: HTMLElement): Array<{ hex: string; where: string }> {
  return textNodes(container)
    .filter(({ el }) => el.closest(".dl-micro"))
    .flatMap(({ text, el }) =>
      [...text.matchAll(/#[0-9A-Fa-f]{6}\b/g)].map((m) => ({
        hex: m[0].toUpperCase(),
        where: `${el.className || el.tagName.toLowerCase()}`,
      })),
    );
}

/** Every hex value any --dl-* token holds, in either theme. */
const TOKEN_HEXES = new Set(
  THEMES.flatMap((t) => Object.values(TOKENS[t]))
    .map((v) => parseHex(v))
    .filter((rgb): rgb is RGB => rgb !== null)
    .map((rgb) => `#${rgb.map((c) => c.toString(16).padStart(2, "0")).join("")}`.toUpperCase()),
);

describe("design-language — every hex it prints is a colour it really paints", () => {
  it("prints hexes at all — a page with none would pass the check below vacuously", () => {
    // 19 swatch chips print their own hex; the masthead and the footer print
    // Klein by hand. Well over the floor, and the floor is what matters.
    expect(printedSpecimenHexes(mount("light")).length).toBeGreaterThanOrEqual(15);
    expect(TOKEN_HEXES.size).toBeGreaterThanOrEqual(15);
  });

  it("names no hex the palette does not hold — a misprinted pigment is a lie a reviewer copies", () => {
    const orphans = printedSpecimenHexes(mount("light"))
      .filter((p) => !TOKEN_HEXES.has(p.hex))
      .map((p) => `${p.hex} printed in "${p.where}" is no --dl-* token's value`);
    expect([...new Set(orphans)]).toEqual([]);
  });
});

describe("design-language — the masthead IKB block paints the pigment it prints", () => {
  /**
   * The block is the page's single loudest statement of the accent: a 120px
   * square of literal #002FA7 with the hex printed on it in white. Both the
   * paint and the label are hand-written literals, so they can drift from
   * `--dl-accent` and from each other independently.
   */
  const block = () => {
    const container = mount("light");
    const label = Array.from(container.querySelectorAll<HTMLElement>("span")).find((s) =>
      (s.textContent ?? "").includes("IKB"),
    );
    expect(label, "the masthead IKB block is gone").toBeTruthy();
    const painted = label!.closest<HTMLElement>("[style*='background']");
    expect(painted, "the IKB label sits on nothing painted").toBeTruthy();
    return { label: label!, painted: painted! };
  };

  it("prints the hex of its own fill, not a hex from some other draft", () => {
    const { label, painted } = block();
    const printed = (label.textContent ?? "").match(/#[0-9A-Fa-f]{6}/)?.[0];
    expect(printed, "the IKB block stopped printing a hex").toBeTruthy();
    expect(same(rgbOf(printed!), rgbOf(painted.style.background || painted.style.backgroundColor))).toBe(
      true,
    );
  });

  it.each(THEMES)("%s: that fill IS --dl-accent — the pigment does not change in the dark", (theme) => {
    const { painted } = block();
    expect(
      same(rgbOf(painted.style.background || painted.style.backgroundColor), parseHex(TOKENS[theme]["--dl-accent"])),
    ).toBe(true);
  });
});

describe("design-language — the palette panel documents every pigment the planner spends", () => {
  /** caption -> the hexes that panel's chips print. */
  function panels(): Map<string, Set<string>> {
    const out = new Map<string, Set<string>>();
    for (const panel of Array.from(mount("light").querySelectorAll<HTMLElement>(".dl-theme-panel"))) {
      const caption = (panel.querySelector<HTMLElement>(".dl-micro")?.textContent ?? "").trim();
      out.set(
        caption,
        new Set(
          Array.from(panel.querySelectorAll<HTMLElement>(".dl-swatch-chip")).flatMap((chip) =>
            (chip.textContent ?? "").match(/#[0-9A-Fa-f]{6}/g)?.map((h) => h.toUpperCase()) ?? [],
          ),
        ),
      );
    }
    return out;
  }

  /** The tokens the status pills paint from, read off the rendered pills. */
  function statusTokens(): Array<{ kind: string; token: string }> {
    const container = mount("light");
    return Array.from(container.querySelectorAll<HTMLElement>(".dl-status")).map((el) => ({
      kind: (el.textContent ?? "").trim(),
      token: /var\(\s*(--[a-z0-9-]+)/i.exec(el.style.color)?.[1] ?? "",
    }));
  }

  it("finds both panels and the status pills at all — an empty sweep would pass vacuously", () => {
    const p = panels();
    expect(p.size).toBe(2);
    for (const hexes of p.values()) expect(hexes.size).toBeGreaterThanOrEqual(8);

    const s = statusTokens();
    expect(new Set(s.map((x) => x.kind)).size).toBeGreaterThanOrEqual(5);
    expect(s.every((x) => x.token.startsWith("--dl-"))).toBe(true);
  });

  it.each([
    ["light", "Day"],
    ["dark", "Night"],
  ] as const)("%s: every status pigment appears in the %s panel", (theme, prefix) => {
    const panel = [...panels().entries()].find(([caption]) => caption.startsWith(prefix));
    expect(panel, `no palette panel captioned "${prefix} …"`).toBeTruthy();
    const documented = panel![1];

    const undocumented = [...new Map(statusTokens().map((s) => [s.token, s])).values()]
      .map((s) => ({ ...s, hex: (TOKENS[theme as Theme][s.token] ?? "").toUpperCase() }))
      .filter((s) => /^#[0-9A-F]{6}$/.test(s.hex) && !documented.has(s.hex))
      .map((s) => `${s.kind} paints ${s.token} = ${s.hex}, which the ${prefix} panel never shows`);
    expect(undocumented).toEqual([]);
  });
});

describe("design-language — the spec pointer in the footer goes somewhere", () => {
  it("points at a file that is really on disk", () => {
    const printed = [
      ...new Set(
        textNodes(mount("light")).flatMap(({ text }) =>
          [...text.matchAll(/\bdocs\/[\w./-]+\.md\b/g)].map((m) => m[0]),
        ),
      ),
    ];
    // Fail closed: no pointer at all is its own defect — the page says the
    // written spec exists, so it has to say where.
    expect(printed.length).toBeGreaterThan(0);
    expect(printed.filter((p) => !existsSync(join(REPO, p)))).toEqual([]);
  });
});
