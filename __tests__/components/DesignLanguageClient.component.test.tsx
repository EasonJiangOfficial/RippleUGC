// @vitest-environment jsdom
/**
 * Ripple V2 living design-language page — client behaviour.
 *
 * Two things in app/review/harness/design-language/DesignLanguageClient.tsx
 * are computed rather than written down, and both fail silently:
 *
 *  1. `initialTheme` seeds useState. If the seed is dropped, ?theme=dark
 *     still renders the light page and nobody notices, because the in-page
 *     Day/Night toggle still works — the reviewer just never sees the dark
 *     theme they asked for.
 *  2. `wavePoints()` plots the signal motif from an exponentially decaying
 *     cosine. It divides by `tau` and by `lambda`, so a zero for either
 *     emits literal "NaN" into the polyline `points` attribute; the browser
 *     then drops the trace and the masthead renders empty. An amplitude
 *     larger than half the viewBox height clips the same trace instead.
 *     Both are invisible in code review and invisible in a passing type
 *     check. This asserts the invariant over EVERY call site on the page at
 *     once, so a new <SignalWave> with bad geometry is caught too.
 */
import React from "react";
import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { DesignLanguageClient } from "@/app/review/harness/design-language/DesignLanguageClient";

const root = (c: HTMLElement) => c.querySelector<HTMLElement>(".dl-root")!;

describe("DesignLanguageClient — theme seed", () => {
  it("opens on the light theme when the route resolved ?theme= to light", () => {
    const { container } = render(<DesignLanguageClient initialTheme="light" />);
    expect(root(container).className).toBe("dl-root");
  });

  it("opens on the dark theme when the route resolved ?theme=dark", () => {
    const { container } = render(<DesignLanguageClient initialTheme="dark" />);
    expect(root(container).className).toBe("dl-root dark");
  });

  it("the Day/Night toggle switches the theme in both directions", async () => {
    const user = userEvent.setup();
    const { container } = render(<DesignLanguageClient initialTheme="light" />);

    await user.click(screen.getByRole("button", { name: "Night" }));
    expect(root(container).className).toBe("dl-root dark");

    await user.click(screen.getByRole("button", { name: "Day" }));
    expect(root(container).className).toBe("dl-root");
  });

  it("re-clicking the active theme is idempotent, not a toggle", async () => {
    const user = userEvent.setup();
    const { container } = render(<DesignLanguageClient initialTheme="dark" />);

    await user.click(screen.getByRole("button", { name: "Night" }));
    expect(root(container).className).toBe("dl-root dark");
  });

  it("the sample switch reports its state to assistive tech and flips on click", async () => {
    const user = userEvent.setup();
    render(<DesignLanguageClient initialTheme="light" />);

    const sw = screen.getByRole("switch", { name: "Auto-post" });
    expect(sw).toHaveAttribute("aria-checked", "true");
    await user.click(sw);
    expect(sw).toHaveAttribute("aria-checked", "false");
    await user.click(sw);
    expect(sw).toHaveAttribute("aria-checked", "true");
  });
});

describe("DesignLanguageClient — the scoped stylesheet", () => {
  /**
   * Every visual claim on this page rests on one inline <style> block,
   * injected with dangerouslySetInnerHTML from a template literal. Losing it
   * — or losing the `.dl-root.dark` half of it — type-checks, renders, and
   * silently ships an unstyled, or permanently light, page.
   */
  const css = (c: HTMLElement) =>
    Array.from(c.querySelectorAll("style"))
      .map((s) => s.textContent ?? "")
      .join("\n");

  it("injects the scoped stylesheet", () => {
    const { container } = render(<DesignLanguageClient initialTheme="light" />);
    const sheet = css(container);
    expect(sheet).toContain(".dl-root {");
    expect(sheet.length).toBeGreaterThan(2000);
  });

  it("ships the dark half of the stylesheet, not just the light one", () => {
    const { container } = render(<DesignLanguageClient initialTheme="dark" />);
    expect(css(container)).toContain(".dl-root.dark {");
  });

  it("declares every --dl- token the markup reads back at it", () => {
    // Inline styles on the page reference tokens by name; a renamed or
    // deleted token resolves to nothing and the element paints transparent.
    // Read the BASE `.dl-root` block only: `.dl-root.dark` merely overrides,
    // so a token declared solely in the dark half is missing on the light
    // page — scanning the whole sheet would hide exactly that regression.
    const { container } = render(<DesignLanguageClient initialTheme="light" />);
    const sheet = css(container);
    const base = sheet.slice(sheet.indexOf(".dl-root {"), sheet.indexOf(".dl-root.dark {"));
    expect(base.length).toBeGreaterThan(500);
    const declared = new Set(
      Array.from(base.matchAll(/(--dl-[A-Za-z0-9_-]+)\s*:/g)).map((m) => m[1]),
    );
    // Only inline style attributes on the markup — the stylesheet's own
    // internal references (and next/font's --dl-font-mono, declared on the
    // wrapper in page.tsx) are not this test's business.
    const used = new Set(
      Array.from(container.querySelectorAll<HTMLElement>("[style]")).flatMap((el) =>
        Array.from(
          (el.getAttribute("style") ?? "").matchAll(/var\((--dl-[A-Za-z0-9_-]+)/g),
        ).map((m) => m[1]),
      ),
    );
    expect(used.size).toBeGreaterThan(5);
    expect([...used].filter((t) => !declared.has(t))).toEqual([]);
  });
});

describe("DesignLanguageClient — the signal motif is a drawable trace", () => {
  /** Every <polyline> on the page, paired with its own viewBox dimensions. */
  function traces(container: HTMLElement) {
    const out: Array<{ pts: Array<[number, number]>; w: number; h: number }> = [];
    for (const poly of Array.from(container.querySelectorAll("polyline"))) {
      const svg = poly.closest("svg");
      const vb = (svg?.getAttribute("viewBox") ?? "").split(/\s+/).map(Number);
      const raw = poly.getAttribute("points") ?? "";
      const pts = raw
        .trim()
        .split(/\s+/)
        .map((p) => p.split(",").map(Number) as [number, number]);
      out.push({ pts, w: vb[2], h: vb[3] });
    }
    return out;
  }

  it("plots a trace for every SignalWave on the page", () => {
    const { container } = render(<DesignLanguageClient initialTheme="light" />);
    const found = traces(container);
    // Masthead figure, empty-state readout band, motif specimen. Fail-closed:
    // zero traces would make every assertion below vacuous.
    expect(found.length).toBeGreaterThanOrEqual(3);
    for (const t of found) expect(t.pts.length).toBeGreaterThan(10);
  });

  it("emits no NaN or Infinity — a divide-by-zero tau/lambda blanks the motif", () => {
    const { container } = render(<DesignLanguageClient initialTheme="light" />);
    for (const poly of Array.from(container.querySelectorAll("polyline"))) {
      const raw = poly.getAttribute("points") ?? "";
      expect(raw).not.toMatch(/NaN|Infinity|undefined/);
      for (const [x, y] of raw
        .trim()
        .split(/\s+/)
        .map((p) => p.split(",").map(Number))) {
        expect(Number.isFinite(x)).toBe(true);
        expect(Number.isFinite(y)).toBe(true);
      }
    }
  });

  it("stays inside its own viewBox — the trace is never clipped", () => {
    const { container } = render(<DesignLanguageClient initialTheme="light" />);
    for (const { pts, w, h } of traces(container)) {
      for (const [x, y] of pts) {
        expect(x).toBeGreaterThanOrEqual(0);
        expect(x).toBeLessThanOrEqual(w);
        expect(y).toBeGreaterThanOrEqual(0);
        expect(y).toBeLessThanOrEqual(h);
      }
    }
  });

  it("reaches both edges of the viewBox (an odd width would stop the trace short)", () => {
    const { container } = render(<DesignLanguageClient initialTheme="light" />);
    for (const { pts, w } of traces(container)) {
      expect(pts[0][0]).toBe(0);
      expect(pts[pts.length - 1][0]).toBe(w);
    }
  });

  it("peaks at the impulse and decays outward, symmetrically", () => {
    const { container } = render(<DesignLanguageClient initialTheme="light" />);
    for (const { pts, w, h } of traces(container)) {
      const at = (x: number) => pts.find((p) => p[0] === x)?.[1];
      // The impulse sits at the centre and is the highest point of the trace
      // (smallest y in SVG coordinates).
      const centre = at(w / 2);
      expect(centre).toBeDefined();
      expect(centre).toBe(Math.min(...pts.map((p) => p[1])));
      // Mirror symmetry about the centre: cos() is even, decay is |d|.
      for (const d of [2, 10, 50]) {
        if (w / 2 - d < 0) continue;
        expect(at(w / 2 - d)).toBeCloseTo(at(w / 2 + d)!, 5);
      }
      // The tails have decayed back toward the baseline: whatever is left at
      // the edge is a small fraction of the impulse, not a wave running off
      // the panel at full amplitude.
      const impulse = Math.abs(centre! - h / 2);
      expect(Math.abs(pts[0][1] - h / 2)).toBeLessThan(impulse * 0.2);
      expect(Math.abs(pts[pts.length - 1][1] - h / 2)).toBeLessThan(impulse * 0.2);
    }
  });

  it("the motif is decorative and hidden from assistive tech", () => {
    const { container } = render(<DesignLanguageClient initialTheme="light" />);
    for (const poly of Array.from(container.querySelectorAll("polyline"))) {
      expect(poly.closest("svg")).toHaveAttribute("aria-hidden", "true");
    }
  });
});

describe("DesignLanguageClient — the stylesheet does not leak", () => {
  /**
   * The page's own header comment promises "fonts and CSS live on `.dl-root`
   * only, nothing leaks into the product". Nothing enforced it, and this page
   * renders a REAL product component (RippleLoader) inside that root — so a
   * single unprefixed rule (`button { border-radius: 0 }`, `.card { ... }`)
   * restyles shipped components from a dev-only harness surface, which is
   * exactly the failure the comment claims is impossible.
   *
   * The guard is the `dl-` namespace: every selector must be anchored on a
   * `.dl-` class, and every @keyframes name must be `dl-` prefixed (keyframe
   * names are global — `@keyframes spin` would silently hijack any product
   * animation of the same name).
   */
  /**
   * ONLY this page's stylesheet. RippleLoader — a real product component,
   * rendered here on purpose — injects its own `rl-` sheet into the same
   * root, and auditing that one would be auditing the wrong file.
   */
  const sheet = () => {
    const { container } = render(<DesignLanguageClient initialTheme="light" />);
    const own = Array.from(container.querySelectorAll("style"))
      .map((s) => s.textContent ?? "")
      .filter((t) => t.includes(".dl-root {"));
    expect(own).toHaveLength(1);
    return own[0].replace(/\/\*[\s\S]*?\*\//g, "");
  };

  /** Split a selector list on top-level commas — `:is(a, button)` is ONE. */
  function splitList(prelude: string): string[] {
    const out: string[] = [];
    let depth = 0;
    let buf = "";
    for (const ch of prelude) {
      if (ch === "(" || ch === "[") depth++;
      else if (ch === ")" || ch === "]") depth--;
      if (ch === "," && depth === 0) {
        out.push(buf.trim());
        buf = "";
      } else buf += ch;
    }
    out.push(buf.trim());
    return out.filter(Boolean);
  }

  /** Selectors at rule level, descending through @media / @supports. */
  function selectors(css: string): string[] {
    const out: string[] = [];
    const keyframes: string[] = [];
    const walk = (s: string) => {
      let i = 0;
      for (;;) {
        const open = s.indexOf("{", i);
        if (open < 0) return;
        const prelude = s.slice(i, open).trim();
        let depth = 1;
        let j = open + 1;
        while (j < s.length && depth > 0) {
          if (s[j] === "{") depth++;
          else if (s[j] === "}") depth--;
          j++;
        }
        const body = s.slice(open + 1, j - 1);
        if (prelude.startsWith("@keyframes")) keyframes.push(prelude.slice("@keyframes".length).trim());
        else if (prelude.startsWith("@media") || prelude.startsWith("@supports")) walk(body);
        else if (!prelude.startsWith("@")) out.push(...splitList(prelude));
        i = j;
      }
    };
    walk(css);
    return [...out, ...keyframes.map((k) => `@keyframes ${k}`)];
  }

  it("anchors every rule on the dl- namespace", () => {
    const found = selectors(sheet());
    // Fail-closed: a parser that stopped matching would vacuously pass.
    expect(found.length).toBeGreaterThan(30);
    expect(found.filter((s) => !s.startsWith(".dl-") && !s.startsWith("@keyframes dl-"))).toEqual([]);
  });

  it("declares no animation that never stops", () => {
    // "Motion is an event, never an ambience" — the page says so in section 09
    // and prints 0ms for reduced motion. An `infinite` in this stylesheet is a
    // permanent repaint behind 147 rows of planner. (The RippleLoader's own
    // looping animation is its own stylesheet, not this one.)
    expect(sheet()).not.toMatch(/\binfinite\b/);
  });

  it("keeps grain retired", () => {
    // The predecessor language used a film-grain overlay; V2.1 replaced it
    // with the graticule. Re-introducing a noise tile is the regression the
    // dev-server auditor watches for — this catches the static half of it
    // without needing a browser.
    const { container } = render(<DesignLanguageClient initialTheme="light" />);
    expect(sheet()).not.toMatch(/dl-grain|feTurbulence/);
    expect(container.querySelector("feTurbulence")).toBeNull();
    expect(container.querySelector("[class*='grain']")).toBeNull();
  });

  it("stops every decorative transition under prefers-reduced-motion", () => {
    const block = /@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\n\}/.exec(sheet());
    if (!block) throw new Error("the reduced-motion block is gone");
    expect(block[1]).toMatch(/animation:\s*none/);
    expect(block[1]).toMatch(/transition:\s*none/);
  });
});

describe("DesignLanguageClient — accessibility wiring", () => {
  /**
   * The page is the reference other surfaces get built from, so its ARIA
   * wiring is copied. A dangling aria-describedby / aria-labelledby, or a
   * label pointing at an id that got renamed, type-checks, renders, looks
   * correct in a screenshot, and reads as nothing at all in a screen reader.
   */
  it("every htmlFor label resolves to the control it names", () => {
    const { container } = render(<DesignLanguageClient initialTheme="light" />);
    const labels = Array.from(container.querySelectorAll("label[for]"));
    expect(labels.length).toBeGreaterThanOrEqual(3);
    for (const l of labels) {
      const id = l.getAttribute("for")!;
      const target = container.querySelector(`#${CSS.escape(id)}`);
      expect(`${id} -> ${target?.tagName ?? "MISSING"}`).toMatch(/-> (INPUT|SELECT|TEXTAREA)$/);
    }
  });

  it("every aria-describedby / aria-labelledby points at an element that exists", () => {
    const { container } = render(<DesignLanguageClient initialTheme="light" />);
    const refs = Array.from(container.querySelectorAll("[aria-describedby], [aria-labelledby]")).flatMap((el) =>
      ["aria-describedby", "aria-labelledby"].flatMap((a) => (el.getAttribute(a) ?? "").split(/\s+/).filter(Boolean)),
    );
    expect(refs.length).toBeGreaterThanOrEqual(2);
    expect(refs.filter((id) => !container.querySelector(`#${CSS.escape(id)}`))).toEqual([]);
  });

  it("uses no id twice", () => {
    // Two elements sharing an id silently re-point every label and aria-*
    // reference above at whichever one the browser found first.
    const { container } = render(<DesignLanguageClient initialTheme="light" />);
    const ids = Array.from(container.querySelectorAll("[id]")).map((e) => e.id);
    expect(ids.length).toBeGreaterThan(0);
    expect(ids).toHaveLength(new Set(ids).size);
  });

  it("marks the errored field invalid and describes why", () => {
    const { container } = render(<DesignLanguageClient initialTheme="light" />);
    const bad = container.querySelector<HTMLInputElement>("input[aria-invalid='true']");
    expect(bad).not.toBeNull();
    const described = container.querySelector(`#${CSS.escape(bad!.getAttribute("aria-describedby")!)}`);
    expect((described?.textContent ?? "").trim().length).toBeGreaterThan(0);
  });

  it("labels the modal with its own heading", () => {
    const { container } = render(<DesignLanguageClient initialTheme="light" />);
    const dialog = container.querySelector("[role='dialog']")!;
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    const title = container.querySelector(`#${CSS.escape(dialog.getAttribute("aria-labelledby")!)}`);
    expect((title?.textContent ?? "").trim().length).toBeGreaterThan(0);
  });
});

describe("DesignLanguageClient — status and selection actually paint", () => {
  /**
   * `Status` looks its colour up in STATUS_COLOR by key. A key that is absent
   * (a renamed status, a new one added to a row but not the map) yields
   * `undefined`, and React then omits the style entirely: the label falls back
   * to body ink and the 7px dot paints transparent — an invisible status on a
   * page whose thesis is "status is information, not decoration".
   */
  it("gives every status swatch both a label and a coloured dot", () => {
    const { container } = render(<DesignLanguageClient initialTheme="light" />);
    const statuses = Array.from(container.querySelectorAll<HTMLElement>(".dl-status"));
    expect(statuses.length).toBeGreaterThanOrEqual(5);
    for (const s of statuses) {
      expect((s.textContent ?? "").trim()).toMatch(/^[A-Z]+$/);
      expect(s.style.color).not.toBe("");
      const dot = s.querySelector<HTMLElement>("i");
      expect(dot).not.toBeNull();
      // The dot is the label's colour — one value, two places.
      expect(dot!.style.background).toBe(s.style.color);
    }
  });

  it("shows all five statuses in the specimen row", () => {
    const { container } = render(<DesignLanguageClient initialTheme="light" />);
    const seen = new Set(
      Array.from(container.querySelectorAll(".dl-status")).map((s) => (s.textContent ?? "").trim()),
    );
    for (const k of ["POSTED", "SCHEDULED", "REVIEW", "DRAFT", "FAILED"]) expect(seen).toContain(k);
  });

  it("selects exactly one planner row — the demonstration the copy describes", () => {
    // Section 06's caption states a row IS selected and that the Klein edge is
    // "the only color spent on 147 rows". Zero selected rows makes the caption
    // wrong; more than one makes the point it is proving.
    const { container } = render(<DesignLanguageClient initialTheme="light" />);
    const rows = Array.from(container.querySelectorAll("tbody tr"));
    expect(rows.length).toBeGreaterThanOrEqual(8);
    expect(rows.filter((r) => r.className.includes("dl-row-sel"))).toHaveLength(1);
  });
});

/**
 * The page paints two kinds of colour. Tokens (`var(--dl-*)`) are floored by
 * __tests__/design/design-language-tokens.test.ts. The rest are LITERAL hexes
 * written straight into inline styles, and those are floored by nothing:
 *
 *  - every palette swatch chip prints its own hex string in `s.fg` on `s.hex`,
 *    and the four ground/surface swatches carry no printed `ratio` at all, so
 *    the ratio-derivation test skips them entirely (`if (!s.ratio) continue`);
 *  - section 01 shows BOTH palettes at once, so each `.dl-theme-panel` and its
 *    caption hard-code the opposite theme's colours rather than reading tokens;
 *  - the masthead IKB block prints #FFFFFF on a literal #002FA7.
 *
 * A nudged hex in any of those is invisible to the token floor and invisible
 * to type-checking, on a page whose own copy claims "every colour pairing
 * below is WCAG-measured". This walks the REAL rendered markup and re-derives
 * the ratio for every element that sets both colours itself.
 */
describe("DesignLanguageClient — hard-coded colour pairs clear AA", () => {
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
  const hex = (v: string): string | null => {
    const m = /^#[0-9a-f]{6}$/i.test(v.trim())
      ? v.trim()
      : /^rgb\((\d+),\s*(\d+),\s*(\d+)\)$/.exec(v.trim());
    if (typeof m === "string") return m.toUpperCase();
    if (!m) return null;
    return (
      "#" +
      [m[1], m[2], m[3]].map((n) => Number(n).toString(16).padStart(2, "0")).join("")
    ).toUpperCase();
  };

  /** Every element that sets BOTH its own ink and its own ground literally. */
  const pairs = () => {
    const { container } = render(<DesignLanguageClient initialTheme="light" />);
    const out: Array<{ where: string; fg: string; bg: string }> = [];
    for (const el of Array.from(container.querySelectorAll<HTMLElement>("[style]"))) {
      const fg = hex(el.style.color);
      const bg = hex(el.style.background || el.style.backgroundColor);
      if (!fg || !bg) continue;
      out.push({
        where: `${el.tagName.toLowerCase()}.${el.className || "-"}:${(el.textContent ?? "").trim().slice(0, 28)}`,
        fg,
        bg,
      });
    }
    return out;
  };

  it("finds the literal pairs at all — an empty sweep would pass vacuously", () => {
    // 19 swatch chips + the two theme panels + the IKB block.
    expect(pairs().length).toBeGreaterThanOrEqual(20);
  });

  it("every literally-painted element clears AA (4.5:1)", () => {
    const failures = pairs()
      .map((p) => ({ ...p, ratio: contrast(p.fg, p.bg) }))
      .filter((p) => p.ratio < 4.5)
      .map((p) => `${p.where} — ${p.fg} on ${p.bg} = ${p.ratio.toFixed(2)}:1`);
    expect(failures).toEqual([]);
  });

  it("covers the four swatch chips that print no ratio, which nothing else checks", () => {
    // ground / surface / night / night-raised carry no `ratio` string, so the
    // derivation test skips them. Their chips still print a hex label.
    const seen = new Set(pairs().map((p) => `${p.fg}|${p.bg}`));
    for (const [fg, bg] of [
      ["#1B2A4A", "#F4F5F7"], // ground
      ["#1B2A4A", "#FFFFFF"], // surface
      ["#E6E8EC", "#07090F"], // night
      ["#E6E8EC", "#0D1220"], // night-raised
    ]) {
      expect(seen).toContain(`${fg}|${bg}`);
      expect(contrast(fg, bg)).toBeGreaterThanOrEqual(4.5);
    }
  });
});

/**
 * The markup and the stylesheet are two hand-maintained lists that only agree
 * by convention. Nothing joins a `className="dl-foo"` to the `.dl-foo` rule,
 * and nothing joins a `var(--dl-bar)` INSIDE the stylesheet to the `--dl-bar`
 * declaration — the existing token test deliberately scopes itself to inline
 * style attributes, which is 5 of the 25 references on the page.
 *
 * Either half drifting is invisible: a renamed CSS class leaves the element
 * rendering at browser defaults (the whole type-scale specimen silently
 * collapses to 16px body copy, while still printing "clamp 56–104" beside
 * itself), and an undeclared token resolves to nothing, painting the element
 * transparent. Both type-check, both render, both pass every test above.
 */
describe("DesignLanguageClient — the markup and the stylesheet agree", () => {
  /** This page's own sheet only — RippleLoader injects a separate `rl-` one. */
  const own = (c: HTMLElement) => {
    const sheets = Array.from(c.querySelectorAll("style"))
      .map((s) => s.textContent ?? "")
      .filter((t) => t.includes(".dl-root {"));
    expect(sheets).toHaveLength(1);
    return sheets[0].replace(/\/\*[\s\S]*?\*\//g, "");
  };

  it("declares a rule for every dl- class the markup wears", () => {
    const { container } = render(<DesignLanguageClient initialTheme="light" />);
    const declared = new Set(
      Array.from(own(container).matchAll(/\.(dl-[A-Za-z0-9_-]+)/g)).map((m) => m[1]),
    );
    const used = new Set<string>();
    for (const el of Array.from(container.querySelectorAll<HTMLElement>("[class]"))) {
      for (const c of el.className.split(/\s+/)) if (c.startsWith("dl-")) used.add(c);
    }
    // Fail-closed: an empty sweep of either side would pass vacuously.
    expect(used.size).toBeGreaterThan(40);
    expect(declared.size).toBeGreaterThan(40);
    expect([...used].filter((c) => !declared.has(c)).sort()).toEqual([]);
  });

  it("resolves every token the stylesheet reads back at itself", () => {
    // Read the BASE `.dl-root` block for declarations: `.dl-root.dark` only
    // overrides, so a token declared solely in the dark half is missing on the
    // light page — scanning the whole sheet would hide exactly that.
    const { container } = render(<DesignLanguageClient initialTheme="light" />);
    const css = own(container);
    const base = css.slice(css.indexOf(".dl-root {"), css.indexOf(".dl-root.dark {"));
    const declared = new Set(
      Array.from(base.matchAll(/(--dl-[A-Za-z0-9_-]+)\s*:/g)).map((m) => m[1]),
    );
    const used = new Set(
      Array.from(css.matchAll(/var\((--dl-[A-Za-z0-9_-]+)/g)).map((m) => m[1]),
    );
    expect(used.size).toBeGreaterThan(15);

    const unresolved = [...used].filter((t) => {
      if (declared.has(t)) return false;
      // `--dl-font-mono` is next/font's, declared on the wrapper in page.tsx.
      if (t === "--dl-font-mono") return false;
      // A reference that carries its own fallback still paints.
      return !new RegExp(`var\\(${t},`).test(css);
    });
    expect(unresolved.sort()).toEqual([]);
  });
});

describe("DesignLanguageClient — the section numbering", () => {
  /**
   * Ten `<SectionHead idx="NN">` literals, hand-typed, and the page's own copy
   * cross-references them ("section 09"). A duplicated or skipped number is a
   * reference document quietly pointing at the wrong section, and it is the
   * kind of edit — insert a section in the middle — that no type check sees.
   */
  it("numbers the sections 01..N once each, in order", () => {
    const { container } = render(<DesignLanguageClient initialTheme="light" />);
    const idx = Array.from(container.querySelectorAll(".dl-idx")).map((e) =>
      (e.textContent ?? "").trim(),
    );
    expect(idx.length).toBeGreaterThanOrEqual(10);
    expect(idx).toEqual(idx.map((_, i) => String(i + 1).padStart(2, "0")));
  });
});

describe("DesignLanguageClient — sub-display text never sits bare on the graticule", () => {
  /**
   * This is the branch's OWN rule A, brought in-suite.
   *
   * The graticule replaced washi grain, and the failure mode moved with it:
   * small mono/body text laid straight onto a ruled surface has gridlines
   * running through the letterforms. The branch fixed it twice by hand
   * ("plate the last two sub-display texts on grain"), which is exactly the
   * shape of defect that comes back — the next person adds one readout to a
   * .dl-grid panel and it looks fine on their monitor at 150%.
   *
   * e2e/visual/design-language-audit.mjs already enforces this, but it drives
   * a real browser against a running dev server, so it never runs in the
   * suite and nothing catches a regression before review. The DOM carries
   * enough to check it statically: walk the text leaves inside each .dl-grid
   * and require each one to be plated by something opaque between it and the
   * grid — a .dl-shield, or its own solid fill.
   *
   * Display type is exempt for the same reason as in the browser auditor:
   * at 34px+ the gridlines read as texture behind a headline, not as noise
   * through body copy. That is the rule, not a carve-out for a failure.
   */

  /** Classes that paint their own opaque fill, so they plate their content. */
  const SOLID_FILL = ["dl-shield", "dl-btn-primary", "dl-btn-danger"];
  /** Display type — big enough to sit on the grid unplated, by the rule. */
  const DISPLAY = ["dl-display", "dl-d1", "dl-d2"];

  const hasOwnText = (el: Element) =>
    Array.from(el.childNodes).some(
      (n) => n.nodeType === 3 && (n.textContent ?? "").trim().length > 0,
    );

  /** Walk el -> (exclusive) grid, looking for something opaque. */
  function plated(el: Element, grid: Element): boolean {
    for (let n: Element | null = el; n && n !== grid; n = n.parentElement) {
      if (SOLID_FILL.some((c) => n!.classList.contains(c))) return true;
      if (/(^|;)\s*background/.test(n.getAttribute("style") ?? "")) return true;
    }
    return false;
  }

  for (const theme of ["light", "dark"] as const) {
    it(`${theme}: every sub-display text leaf on a .dl-grid surface is plated`, () => {
      const { container } = render(<DesignLanguageClient initialTheme={theme} />);
      const grids = Array.from(container.querySelectorAll(".dl-grid"));

      // Fail closed: a renamed .dl-grid class would make this vacuous, and
      // "zero bare text found" would read as a pass.
      expect(grids.length).toBeGreaterThanOrEqual(2);

      let examined = 0;
      const bare: string[] = [];
      for (const grid of grids) {
        for (const el of Array.from(grid.querySelectorAll("*"))) {
          if (!hasOwnText(el)) continue;
          if (DISPLAY.some((c) => el.classList.contains(c))) continue;
          examined++;
          if (!plated(el, grid)) {
            bare.push(`<${el.tagName.toLowerCase()} class="${el.className}">${(el.textContent ?? "").trim().slice(0, 40)}`);
          }
        }
      }

      expect(examined).toBeGreaterThan(0);
      expect(bare).toEqual([]);
    });
  }
});

describe("DesignLanguageClient — the theme toggle announces which theme is on", () => {
  /**
   * The Day/Night pair lives in a `role="group" aria-label="Theme"`, and the
   * active one is painted with the Klein fill. Paint is the ONLY signal:
   * to a screen reader both read as plain buttons named "Day" and "Night",
   * so the current theme is unannounceable — and in forced-colors mode the
   * fill is overridden away, so it is invisible to a sighted keyboard user
   * too. `aria-pressed` is what makes the selected state exist outside the
   * pixels, and it has to TRACK the state, not be a static attribute.
   */
  const toggle = (c: HTMLElement, name: "Day" | "Night") =>
    Array.from(c.querySelectorAll<HTMLButtonElement>('[aria-label="Theme"] button')).find(
      (b) => (b.textContent ?? "").trim() === name,
    )!;

  it("exposes both toggles inside the labelled group", () => {
    // Fail-closed: an empty group would make the pressed-state checks vacuous.
    const { container } = render(<DesignLanguageClient initialTheme="light" />);
    expect(toggle(container, "Day")).toBeDefined();
    expect(toggle(container, "Night")).toBeDefined();
  });

  it.each(["light", "dark"] as const)("marks the seeded theme (%s) pressed on first paint", (seed) => {
    const { container } = render(<DesignLanguageClient initialTheme={seed} />);
    expect(toggle(container, "Day")).toHaveAttribute("aria-pressed", String(seed === "light"));
    expect(toggle(container, "Night")).toHaveAttribute("aria-pressed", String(seed === "dark"));
  });

  it("moves the pressed state with the theme, in both directions", async () => {
    const user = userEvent.setup();
    const { container } = render(<DesignLanguageClient initialTheme="light" />);

    await user.click(toggle(container, "Night"));
    expect(root(container)).toHaveClass("dark");
    expect(toggle(container, "Night")).toHaveAttribute("aria-pressed", "true");
    expect(toggle(container, "Day")).toHaveAttribute("aria-pressed", "false");

    await user.click(toggle(container, "Day"));
    expect(root(container)).not.toHaveClass("dark");
    expect(toggle(container, "Day")).toHaveAttribute("aria-pressed", "true");
    expect(toggle(container, "Night")).toHaveAttribute("aria-pressed", "false");
  });

  it("never marks both themes pressed at once", async () => {
    const user = userEvent.setup();
    const { container } = render(<DesignLanguageClient initialTheme="dark" />);
    for (const name of ["Day", "Night", "Night", "Day"] as const) {
      await user.click(toggle(container, name));
      const pressed = Array.from(
        container.querySelectorAll('[aria-label="Theme"] button[aria-pressed="true"]'),
      );
      expect(pressed).toHaveLength(1);
    }
  });
});
