// @vitest-environment jsdom
/**
 * Ripple V2 design-language page — section 01 shows BOTH palettes at once.
 *
 * To do that, each `.dl-theme-panel` PINS the opposite theme's surface
 * literally (`background: "#FFFFFF"` for Day, `"#07090F"` for Night) so a
 * reviewer sees Day and Night side by side whichever theme the page is in.
 * Its ink, though, is not all pinned: every swatch's role caption wears
 * `.dl-sm .dl-faint-t`, and that class reads `var(--dl-faint)` — a token the
 * PAGE owns, not the panel. So the caption's colour flips with the page while
 * the ground underneath it stays fixed.
 *
 * This is the same mistake `.dl-scope` is already floored for by
 * design-language-inline-tokens.test.tsx ("the loud surfaces read their own
 * tokens, not the page's") — a token reference that resolves perfectly and
 * still paints an illegible pair. Nothing catches it here:
 *
 *  - the token floor only asks whether `--dl-faint` is DECLARED (it is);
 *  - the `.dl-scope` floor only walks `.dl-scope` subtrees;
 *  - the literal-pair floor in DesignLanguageClient.component.test.tsx needs
 *    one element to set BOTH its ink and its ground, and these captions set
 *    neither — they inherit the ground and take the ink from a class;
 *  - the printed-ratio floor in design-language-tokens.test.ts checks the
 *    figure written ON each swatch, not the caption printed under it.
 *
 * The page's own copy claims "Every ratio printed below is measured (WCAG
 * 2.x)". This walks the REAL rendered panels in BOTH themes and re-derives
 * the ratio for every text leaf against the ground actually beneath it.
 */
import React from "react";
import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";

import { DesignLanguageClient } from "@/app/review/harness/design-language/DesignLanguageClient";

const AA = 4.5;

const lum = (hex: string) => {
  const c = [1, 3, 5]
    .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const contrast = (a: string, b: string) => {
  const [x, y] = [lum(a), lum(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};

/** jsdom serialises an inline `background: #002FA7` back as `rgb(0, 47, 167)`. */
const hex = (v: string | undefined): string | null => {
  const raw = (v ?? "").trim();
  if (/^#[0-9a-f]{6}$/i.test(raw)) return raw.toUpperCase();
  const m = /^rgb\((\d+),\s*(\d+),\s*(\d+)\)$/.exec(raw);
  if (!m) return null;
  return (
    "#" + [m[1], m[2], m[3]].map((n) => Number(n).toString(16).padStart(2, "0")).join("")
  ).toUpperCase();
};

/** The page's own sheet — RippleLoader injects a separate `rl-` one. */
function sheet(container: HTMLElement): string {
  const own = Array.from(container.querySelectorAll("style"))
    .map((s) => s.textContent ?? "")
    .filter((t) => t.includes(".dl-root {"));
  expect(own).toHaveLength(1);
  return own[0].replace(/\/\*[\s\S]*?\*\//g, "");
}

/**
 * `--dl-*` values as the PAGE resolves them: the base `.dl-root` block, with
 * the `.dl-root.dark` block layered over it in the dark theme. Reading these
 * per-page (rather than per-panel) is exactly the drift under test.
 */
function pageTokens(css: string, theme: "light" | "dark"): Map<string, string> {
  const cut = css.indexOf(".dl-root.dark {");
  const blocks = [css.slice(css.indexOf(".dl-root {"), cut)];
  if (theme === "dark") blocks.push(css.slice(cut, css.indexOf("}", cut)));
  const out = new Map<string, string>();
  for (const b of blocks) {
    for (const m of b.matchAll(/(--dl-[A-Za-z0-9_-]+)\s*:\s*([^;]+);/g)) {
      out.set(m[1], m[2].trim());
    }
  }
  return out;
}

/**
 * Single-class rules that set an ink from a token — `.dl-faint-t`,
 * `.dl-muted-t`, `.dl-label`, ... Derived from the sheet rather than
 * hand-listed, so an ink class added later is covered without an edit here.
 */
function inkClasses(css: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of css.matchAll(/(^|\})\s*\.(dl-[A-Za-z0-9_-]+)\s*\{([^}]*)\}/g)) {
    const colour = /(?:^|;)\s*color:\s*var\((--dl-[A-Za-z0-9_-]+)\)/.exec(m[3]);
    if (colour) out.set(m[2], colour[1]);
  }
  return out;
}

type Leaf = { where: string; fg: string; bg: string };

/** Every text leaf inside a palette panel, with the ink and ground really on it. */
function leaves(theme: "light" | "dark"): { panels: number; leaves: Leaf[] } {
  const { container } = render(<DesignLanguageClient initialTheme={theme} />);
  const css = sheet(container);
  const tokens = pageTokens(css, theme);
  const inks = inkClasses(css);

  const panels = Array.from(container.querySelectorAll<HTMLElement>(".dl-theme-panel"));
  const out: Leaf[] = [];

  for (const panel of panels) {
    // The panel pins its own ground; a swatch chip pins one of its own.
    const groundOf = (el: HTMLElement): string | null => {
      for (let n: HTMLElement | null = el; n; n = n.parentElement) {
        const g = hex(n.style.background || n.style.backgroundColor);
        if (g) return g;
        if (n === panel) break;
      }
      return null;
    };
    // Custom properties INHERIT: a `--dl-faint` pinned on an ancestor beats
    // the page-level one. Resolving this way is what makes the panel's own
    // pin (or its absence) the thing under test.
    const tokenAt = (el: HTMLElement, tok: string): string | null => {
      for (let n: HTMLElement | null = el; n; n = n.parentElement) {
        const m = new RegExp(`(?:^|;)\\s*${tok}\\s*:\\s*([^;]+)`).exec(
          n.getAttribute("style") ?? "",
        );
        if (m) return m[1].trim();
        if (n === panel) break;
      }
      return tokens.get(tok) ?? null;
    };
    // Ink cascades: nearest inline colour, else nearest ink class, else the
    // colour the panel itself pins.
    const inkOf = (el: HTMLElement): string | null => {
      for (let n: HTMLElement | null = el; n; n = n.parentElement) {
        const inline = hex(n.style.color);
        if (inline) return inline;
        for (const c of Array.from(n.classList)) {
          const tok = inks.get(c);
          if (tok) return hex(tokenAt(n, tok) ?? undefined);
        }
        if (n === panel) break;
      }
      return null;
    };

    for (const el of Array.from(panel.querySelectorAll<HTMLElement>("*"))) {
      if (el.children.length > 0) continue;
      const text = (el.textContent ?? "").trim();
      if (!text) continue;
      const fg = inkOf(el);
      const bg = groundOf(el);
      if (!fg || !bg) continue;
      out.push({
        where: `${el.tagName.toLowerCase()}.${el.className || "-"}:${text.slice(0, 24)}`,
        fg,
        bg,
      });
    }
  }
  return { panels: panels.length, leaves: out };
}

describe.each(["light", "dark"] as const)(
  "design-language (%s) — the palette panels pin the ground, so they must pin the ink too",
  (theme) => {
    it("finds both panels and their captions at all — an empty sweep would pass vacuously", () => {
      const { panels, leaves: found } = leaves(theme);
      // Day + Night, side by side, in either page theme.
      expect(panels).toBe(2);
      // 20 swatches, each printing a name and a role caption, plus 2 headings.
      expect(found.length).toBeGreaterThanOrEqual(40);
      // The role captions are the leaves whose ink comes from a class, and
      // they are the whole point of the sweep.
      expect(found.filter((l) => l.where.includes("dl-faint-t")).length).toBe(20);
    });

    it("every text leaf in a palette panel clears AA on the ground really under it", () => {
      const failures = leaves(theme)
        .leaves.map((l) => ({ ...l, ratio: contrast(l.fg, l.bg) }))
        .filter((l) => l.ratio < AA)
        .map((l) => `${l.where} — ${l.fg} on ${l.bg} = ${l.ratio.toFixed(2)}:1`);
      expect(failures).toEqual([]);
    });
  },
);
