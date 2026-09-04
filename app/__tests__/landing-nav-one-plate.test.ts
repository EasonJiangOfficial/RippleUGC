/**
 * THE LANDING NAV IS ONE PLATE, AND IT HAS NO STATE.
 *
 * Owner, 2026-09-03: *"the nav bar should be remaining one color throughout
 * the whole scroll not change different colors"*, and on which colour:
 * *"probably white ... and then the logo should switch back to the black
 * one"*.
 *
 * ⚠️ THIS FILE EXISTS BECAUSE THE NAV HAS NOW HAD TWO SWITCHING SCHEMES, and
 * the second was written to fix the first:
 *
 *   1. `window.scrollY > 20` → `bg-white/80 backdrop-blur-xl`. Past 20px the
 *      nav became an 80% white BLUR for the rest of the page, which over
 *      International Klein Blue composites to PERIWINKLE (#8496d6) — a third
 *      ground, forbidden by DESIGN.md § Colour, across roughly half the page's
 *      scroll length, with grey links on it at 3.25:1.
 *   2. A `SECTION_GROUNDS` table plus a scroll sweep that measured each
 *      section's paint boundary and swapped the plate and the ink. It fixed
 *      both defects above, and it was still a nav that changed colour.
 *
 * Both are deleted. The value of asserting it is that "add a little scroll
 * state to the nav" is the single most reflexive edit anybody makes to a
 * marketing page, and it has now been made and reverted twice here.
 *
 * Source guards, not a render: the plate is decided entirely in CSS and the
 * component holds no nav state at all, so there is nothing a jsdom render
 * could observe that reading the two files does not say more directly. The
 * PIXELS were verified separately, with captures at four scroll positions.
 *
 * Paths resolve from `process.cwd()`, never `import.meta.url`: this repo's
 * checkout path contains spaces and a file:// URL mangles them.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect } from "vitest";

const page = readFileSync(join(process.cwd(), "app/LandingClient.tsx"), "utf8");
const css = readFileSync(join(process.cwd(), "app/globals.css"), "utf8");

/** Comments stripped — several of them QUOTE the shapes forbidden below. */
const code = page
  .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/^[ \t]*\/\/.*$/gm, "");

/** The `<nav>` element's own markup. */
const nav = code.slice(code.indexOf("<nav"), code.indexOf("</nav>"));

/**
 * ⬅️ AMENDED 2026-09-03: the owner ruled "one color throughout the whole
 * scroll" and then, seeing it over the hero, "at the top it should be
 * transparent nav bar". So the nav has exactly TWO states — transparent over
 * the hero, the white plate everywhere else — decided by an
 * IntersectionObserver on the hero writing `data-at-top` onto the element.
 * What this file still forbids is the thing that was actually wrong: a
 * scroll listener, a per-section ground table, and conditional classNames.
 */
describe("the landing nav has two states, transparent over the hero and the plate", () => {
  it("wears data-at-top and the hero is the observed element", () => {
    expect(nav).toContain('data-at-top="true"');
    expect(code).toContain('document.querySelector("[data-landing-hero]")');
    expect(code).toContain("new IntersectionObserver(");
    const css = readFileSync(join(process.cwd(), "app/globals.css"), "utf8");
    expect(css).toContain('.landing-nav[data-at-top="true"] {');
    expect(css).toMatch(/\.landing-nav\[data-at-top="true"\]\s*\{\s*background-color:\s*transparent/);
  });
});

describe("the landing nav is one plate", () => {
  it("has no scroll listener and no ground state", () => {
    // ⛔ The exact shapes of both deleted schemes.
    expect(code).not.toContain("navScrolled");
    expect(code).not.toContain("navGround");
    expect(code).not.toContain("SECTION_GROUNDS");
    expect(code).not.toContain("data-nav-ground");
    expect(code).not.toContain("data-ground");
    // ⚠️ AND NO SCROLL LISTENER AT ALL IN THIS FILE. The nav was the only
    // thing on the page that had one; every other scroll-driven effect lives
    // in its own component with its own `useScroll`.
    expect(code).not.toMatch(/addEventListener\(\s*["']scroll["']/);
  });

  it("wears one class, and NO className inside it is conditional", () => {
    expect(nav).toContain('className="landing-nav ');
    // ⚠️ SCOPED TO `className`, NOT TO THE WHOLE ELEMENT. Both switching
    // schemes were written as a template literal in a class attribute, and
    // that is the shape worth banning — the hamburger's
    // `mobileNavOpen ? <X /> : <svg />` is a legitimate ternary about which
    // ICON to draw, and a blanket "no ?" would forbid it for no reason.
    const classAttrs = nav.match(/className=\{?[`"][^`"]*[`"]\}?/g) ?? [];
    expect(classAttrs.length).toBeGreaterThan(3);
    for (const attr of classAttrs) {
      expect(attr, `conditional class in the nav: ${attr}`).not.toContain("${");
    }
    // No `className={cond ? a : b}` either, which the regex above would miss.
    expect(nav).not.toMatch(/className=\{[^}]*\?/);
  });

  it("shows the black logo on the plate and the white one only over the hero", () => {
    // ⬅️ AMENDED 2026-09-03 ("at the top it should be transparent nav bar"):
    // both marks are in the markup, unconditionally; CSS shows exactly one of
    // them per state. The swap is a `[data-at-top]` rule, never a ternary.
    expect(nav).toContain('src="/logo-black.webp"');
    expect(nav).toContain('src="/logo-white.webp"');
    expect(nav).not.toMatch(/src=\{[^}]*\?/);
    expect(css).toContain(".landing-nav-logo-light { display: none; }");
    expect(css).toContain('.landing-nav[data-at-top="true"] .landing-nav-logo-dark { display: none; }');
  });

  it("⛔ carries no border, no shadow and no blur, in CSS or in markup", () => {
    // A hairline under a bar sitting on the artwork draws a line across the
    // picture; a drop shadow is the SaaS-header default this page is not; and
    // the blur is what made the periwinkle in the first place.
    for (const banned of ["backdrop-blur", "shadow", "border-b"]) {
      expect(nav).not.toContain(banned);
    }
    const rule = css.slice(css.indexOf(".landing-nav {"));
    const body = rule.slice(0, rule.indexOf("}"));
    expect(body).toContain("background-color: #ffffff");
    expect(body).not.toContain("backdrop-filter");
    expect(body).not.toContain("border");
    expect(body).not.toContain("box-shadow");
    // The only thing that transitions is the plate's colour between its two
    // states (transparent over the hero → white); never blur, border or shadow.
    expect(body).toMatch(/transition:\s*background-color/);
  });

  it("the mobile sheet is the same plate, so the two cannot drift", () => {
    // It was `bg-white/95 backdrop-blur-xl` — the same blur, one breakpoint
    // down, letting the checkerboard show through an open menu.
    const sheet = code.slice(code.indexOf("mobileNavOpen && ("));
    expect(sheet.slice(0, 600)).toContain("landing-nav");
    expect(sheet.slice(0, 600)).not.toContain("backdrop-blur");
  });
});
