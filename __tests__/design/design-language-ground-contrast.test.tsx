// @vitest-environment jsdom
/**
 * Ripple V2 design-language page — every paint read against the ground that
 * is REALLY under it, resolved from the rendered tree rather than assumed.
 *
 * The suite already measures three narrow slices of this: the palette panels
 * (their own inline grounds), the status pills (the table surface), and the
 * `.dl-scope` subtree (which the loud-surface guard covers by forbidding the
 * Day ink family outright). What none of them do is walk the page and ask,
 * for an arbitrary element, "what colour is actually behind this?" — which is
 * the only question that catches the three defects below.
 *
 *  1. THE FOCUS RING ON THE DISPLAY PANEL. `--dl-focus` is Klein #002FA7 in
 *     Day, and the section-08 empty state puts the page's single most
 *     important CTA on a near-black panel (--dl-loud #0C1428). The ring is
 *     1.71:1 there — invisible. It is the same ground problem the loud-surface
 *     guard already found for the button's BORDER, and the border was fixed
 *     (inline `borderColor`) while the ring beside it was not: `outline-offset:
 *     2px` puts the ring outside the button entirely, on the panel, so the
 *     button's own fix cannot help it. Keyboard users on the Day theme lose
 *     the focus indicator on the one control the panel exists for.
 *
 *  2. CLASS-DRIVEN INK. Every existing contrast guard reads INLINE paints
 *     (`style.color`, hard-coded pairs) or a hand-listed pairing. The ink
 *     that arrives through a stylesheet class — `.dl-muted-t` on a card,
 *     `.dl-label` on the page ground, `.dl-error-msg` beside the invalid
 *     input, `.dl-table th`, `.dl-btn-ghost` inside the dark modal (where the
 *     surface is --dl-elevated, not --dl-raised) — is measured by nothing.
 *     Darken --dl-faint by two steps and the whole caption voice drops under
 *     AA with every test still green.
 *
 *  3. SELECTED TEXT. `::selection` repaints the ground under any text a
 *     reviewer drags across, at 0.85 / 0.35 alpha. It is the one pairing on
 *     the page that no element wears, so no DOM sweep can ever reach it.
 *
 * Grounds are composited, not guessed: `.dl-row-sel` is --dl-sel at 8%/14%
 * over the table surface, `.dl-switch` is a hairline over the page — a paint
 * with alpha is layered onto whatever the walk finds beneath it.
 */
import React from "react";
import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";

import { DesignLanguageClient } from "@/app/review/harness/design-language/DesignLanguageClient";
import {
  AA,
  AT_REST,
  NON_TEXT,
  RULES,
  SRC,
  STATEFUL,
  TOKENS,
  contrast,
  describeEl,
  groundOf,
  inkOf,
  over,
  resolve,
  stripComments,
} from "./dl-colour";

type RGB = readonly [number, number, number];

/* ------------------------------------------------------------------ */

describe("design-language — the parse behind every sweep below", () => {
  it("read the sheet's rules, so a broken parse cannot pass everything vacuously", () => {
    expect(AT_REST.length).toBeGreaterThan(20);
    // Spot-check both halves of what the sweeps depend on.
    expect(AT_REST.some((r) => r.selector === ".dl-muted-t" && r.color?.includes("--dl-muted"))).toBe(true);
    expect(AT_REST.some((r) => r.selector === ".dl-card" && r.background?.includes("--dl-raised"))).toBe(true);
    expect(AT_REST.some((r) => r.selector === ".dl-scope" && r.background?.includes("--dl-loud"))).toBe(true);
  });

  it("never mistakes a hover or checked rule for a rule that applies at rest", () => {
    // `.dl-btn-ghost:hover` repaints to --dl-text on --dl-hover-row; scoring
    // it as the resting paint would measure a state nobody is in.
    expect(RULES.some((r) => STATEFUL.test(r.selector))).toBe(true);
    expect(AT_REST.some((r) => STATEFUL.test(r.selector))).toBe(false);
  });

  it("resolves a var chain, an alpha paint and a fallback the way a browser would", () => {
    expect(resolve("var(--dl-accent)", "light")).toEqual({ rgb: [0, 47, 167], a: 1 });
    expect(resolve("var(--dl-accent)", "dark")).toEqual({ rgb: [0, 47, 167], a: 1 });
    expect(resolve("var(--dl-link)", "dark")).toEqual({ rgb: [124, 150, 255], a: 1 });
    // --dl-danger-fill is declared nowhere; .dl-btn-danger leans on the
    // fallback arm, so a broken fallback would silently unpaint the button.
    expect(TOKENS.light["--dl-danger-fill"]).toBeUndefined();
    expect(resolve("var(--dl-danger-fill, var(--dl-danger))", "light")).toEqual({ rgb: [190, 18, 60], a: 1 });
    expect(resolve("transparent", "light")).toBeNull();
  });
});

describe.each(["light", "dark"] as const)(
  "design-language (%s) — the focus ring is visible on every ground it lands on",
  (theme) => {
    // Rendered per test: testing-library unmounts between tests, so a
    // describe-level container is empty by the time the second one runs.
    const mount = () => render(<DesignLanguageClient initialTheme={theme} />).container;

    // `.dl-root :is(a, button, input, select, [tabindex]):focus-visible` —
    // read the ring's own paint back off the sheet rather than assuming it.
    const RING = (() => {
      const src = stripComments(SRC);
      const m = /:focus-visible\s*\{([^}]*)\}/.exec(src);
      const outline = m ? /outline\s*:\s*[^;]*?(var\([^)]*\)|#[0-9a-f]{3,8})/i.exec(m[1]) : null;
      return outline ? outline[1] : null;
    })();

    const focusablesIn = (root: Element) =>
      Array.from(
        root.querySelectorAll<HTMLElement>(".dl-root :is(a, button, input, select, [tabindex])"),
      ).filter((el) => !el.hasAttribute("disabled"));

    it("found the ring rule and something to focus — an empty sweep would pass vacuously", () => {
      const container = mount();
      expect(RING).not.toBeNull();
      expect(resolve(RING!, theme, container.querySelector(".dl-root"))).not.toBeNull();
      expect(focusablesIn(container).length).toBeGreaterThan(5);
      // The specimen that makes this guard worth having: a focusable sitting
      // on the near-black display panel, whose ground is NOT the page ground.
      expect(container.querySelectorAll(".dl-scope :is(a, button, input, select)").length).toBeGreaterThan(0);
    });

    it("clears the 3:1 non-text floor against the surface behind each control", () => {
      const failures: string[] = [];
      for (const el of focusablesIn(mount())) {
        // Resolved AT the control: a surface may re-point --dl-focus for its
        // own ground, which is the whole remedy for the display panel.
        const ring = resolve(RING!, theme, el)!;
        // `outline-offset: 2px` draws the ring OUTSIDE the control, so it is
        // read against the parent's ground — the control's own fill, and any
        // inline border fix on it, cannot rescue it.
        const ground = groundOf(el.parentElement, theme);
        const painted = ring.a >= 1 ? ring.rgb : over(ring.rgb, ring.a, ground);
        const ratio = contrast(painted, ground);
        if (ratio < NON_TEXT) failures.push(`${describeEl(el)} — ring ${ratio.toFixed(2)}:1`);
      }
      expect(failures).toEqual([]);
    });
  },
);

describe.each(["light", "dark"] as const)(
  "design-language (%s) — ink that arrives through a class clears AA",
  (theme) => {
    const mount = () => render(<DesignLanguageClient initialTheme={theme} />).container;

    // Leaf text only: an element whose own text nodes are what a reader sees.
    // Inline-painted ink is deliberately out of scope — the palette-panel,
    // status and hard-coded-pair guards already own it, and re-measuring it
    // here would just duplicate them.
    const leavesIn = (root: Element) =>
      Array.from(root.querySelectorAll<HTMLElement>(".dl-root *")).filter(
        (el) =>
          Array.from(el.childNodes).some((n) => n.nodeType === 3 && (n.textContent ?? "").trim().length > 0) &&
          inkOf(el, theme)?.inline === false,
      );

    it("found class-painted text at all — an empty sweep would pass vacuously", () => {
      expect(leavesIn(mount()).length).toBeGreaterThan(20);
    });

    it("reads every one of them against the surface really beneath it", () => {
      const failures: string[] = [];
      for (const el of leavesIn(mount())) {
        const ink = inkOf(el, theme)!;
        const ground = groundOf(el, theme);
        const painted = ink.paint.a >= 1 ? ink.paint.rgb : over(ink.paint.rgb, ink.paint.a, ground);
        const ratio = contrast(painted, ground);
        if (ratio < AA) {
          failures.push(`${describeEl(el)} "${(el.textContent ?? "").trim().slice(0, 40)}" — ${ratio.toFixed(2)}:1`);
        }
      }
      expect(failures).toEqual([]);
    });

    it("measures the modal on the surface it actually sits on, not the page's", () => {
      // In Night the modal is --dl-elevated (#1B2A4A), a THIRD surface: ink
      // measured against --dl-raised there would be measuring the wrong wall.
      const modal = mount().querySelector(".dl-modal");
      expect(modal).not.toBeNull();
      const expected = theme === "dark" ? TOKENS.dark["--dl-elevated"] : TOKENS.light["--dl-raised"];
      expect(groundOf(modal, theme)).toEqual(resolve(expected, theme)!.rgb);
    });
  },
);

describe.each(["light", "dark"] as const)(
  "design-language (%s) — selected text survives being selected",
  (theme) => {
    const mount = () => render(<DesignLanguageClient initialTheme={theme} />).container;

    const selection = (() => {
      const src = stripComments(SRC);
      const sel = theme === "dark" ? ".dl-root.dark ::selection" : ".dl-root ::selection";
      const m = new RegExp(`${sel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{([^}]*)\\}`).exec(src);
      if (!m) return null;
      const bg = /background\s*:\s*([^;]+)/.exec(m[1])?.[1]?.trim();
      const fg = /color\s*:\s*([^;]+)/.exec(m[1])?.[1]?.trim();
      return bg && fg ? { bg: resolve(bg, theme), fg: resolve(fg, theme) } : null;
    })();

    it("declares both halves of the selection paint — one missing is the defect", () => {
      expect(selection?.bg).not.toBeNull();
      expect(selection?.fg).not.toBeNull();
      expect(selection!.fg!.a).toBe(1);
    });

    it("clears AA on every opaque ground the page paints text on", () => {
      // ::selection repaints the ground under the dragged text, so the pair
      // that matters is the selection's own colour on the selection's own
      // background composited over whatever surface the text was sitting on.
      // No element wears this rule, so no DOM sweep can ever reach it.
      // The page's own SURFACES only. The palette specimens paint literal
      // hexes (a white chip, a #077453 chip) to show what the colours look
      // like; text dragged across one of those is reading a specimen, not a
      // surface the language ever ships. Taking the surface set from the
      // declared tokens but INTERSECTING it with what the DOM really paints
      // keeps the sweep honest — drop the modal and the count falls.
      const surfaceTokens = ["--dl-bg", "--dl-raised", "--dl-loud", "--dl-elevated"] as const;
      const surfaces = new Set(
        surfaceTokens.map((t) => resolve(TOKENS[theme][t], theme)!.rgb.join(",")),
      );
      const grounds = new Map<string, RGB>();
      for (const el of Array.from(mount().querySelectorAll<HTMLElement>(".dl-root *"))) {
        const hasText = Array.from(el.childNodes).some(
          (n) => n.nodeType === 3 && (n.textContent ?? "").trim().length > 0,
        );
        if (!hasText) continue;
        const g = groundOf(el, theme);
        if (surfaces.has(g.join(","))) grounds.set(g.join(","), g);
      }
      expect(grounds.size).toBeGreaterThan(2);

      const failures: string[] = [];
      for (const g of grounds.values()) {
        const bg = selection!.bg!;
        const painted = bg.a >= 1 ? bg.rgb : over(bg.rgb, bg.a, g);
        const ratio = contrast(selection!.fg!.rgb, painted);
        if (ratio < AA) failures.push(`selection over rgb(${g.join(",")}) — ${ratio.toFixed(2)}:1`);
      }
      expect(failures).toEqual([]);
    });
  },
);
