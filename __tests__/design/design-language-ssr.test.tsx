/**
 * Ripple V2 living design-language page — it has to survive the SERVER.
 *
 * This file deliberately carries NO jsdom environment docblock (and must
 * never gain one). Every other test for this
 * component renders under Testing Library, where `window`, `document` and
 * `matchMedia` all exist — so they cannot see the one failure that takes the
 * route down. app/review/harness/design-language/page.tsx is a server
 * component; Next renders `DesignLanguageClient` on the server first and
 * ships the HTML. The reflex change on a page with a Day/Night toggle is to
 * read `window.matchMedia("(prefers-color-scheme: dark)")` (or
 * `localStorage`) during render — that type-checks, passes every jsdom test
 * in this repo, and 500s the real route on first request.
 *
 * This renders the component with no DOM at all, which is what the server
 * has.
 *
 * It also guards the injection idiom. The stylesheet is pushed through
 * `dangerouslySetInnerHTML`, which React does not escape: a single `</style`
 * anywhere in that template literal closes the element early and dumps the
 * rest of the sheet onto the page as visible text, unstyled.
 */
import React from "react";
import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { DesignLanguageClient } from "@/app/review/harness/design-language/DesignLanguageClient";

const ssr = (theme: "light" | "dark") =>
  renderToStaticMarkup(<DesignLanguageClient initialTheme={theme} />);

/** The page's own <style> body, as the server actually emits it. */
function sheet(html: string): string {
  const blocks = Array.from(html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)).map((m) => m[1]);
  const own = blocks.filter((b) => b.includes(".dl-root {"));
  expect(own).toHaveLength(1);
  return own[0];
}

describe("design-language — renders on the server, with no DOM", () => {
  it.each(["light", "dark"] as const)("server-renders the %s theme without touching a browser global", (theme) => {
    // Fail-closed: a DOM leaking in from another test file would make this
    // pass vacuously, since the point is that there ISN'T one.
    expect(typeof globalThis.window).toBe("undefined");
    expect(typeof globalThis.document).toBe("undefined");

    const html = ssr(theme);
    expect(html).toContain("dl-root");
    // Not an empty shell — the whole page came through.
    expect(html.length).toBeGreaterThan(10_000);
  });

  it("seeds the dark class in the SERVER markup, so ?theme=dark has no light flash", () => {
    // If the theme were resolved in an effect instead of from the prop, the
    // server HTML would be light and the page would flash on hydration.
    // Compare the root's opening tag only — asserting on the whole document
    // dumps 60k of HTML into the failure report and buries the diff.
    const rootTag = (theme: "light" | "dark") => /^<div class="[^"]*"/.exec(ssr(theme))?.[0];
    expect(rootTag("dark")).toBe('<div class="dl-root dark"');
    expect(rootTag("light")).toBe('<div class="dl-root"');
  });

  it("ships the scoped stylesheet in the first byte of HTML, not after hydration", () => {
    expect(sheet(ssr("light"))).toContain(".dl-root.dark {");
  });
});

describe("design-language — the raw-injected stylesheet cannot break out of its <style>", () => {
  /**
   * `<` is the only character that can end the element early. Two checks,
   * because either alone has a blind spot: the SOURCE check reads the CSS
   * template literal itself (a `</style` in a comment halfway down would
   * truncate the sheet at exactly that point, and an extractor that stops at
   * the first closing tag would happily report a well-formed prefix), and the
   * RENDERED check counts tags on the whole document, so an unbalanced
   * closer is caught wherever it lands.
   */
  const SRC = readFileSync(
    join(__dirname, "..", "..", "app", "review", "harness", "design-language", "DesignLanguageClient.tsx"),
    "utf8",
  );

  it("the CSS template literal in the source carries no markup-significant character", () => {
    const open = SRC.indexOf("const CSS = `");
    expect(open).toBeGreaterThan(-1);
    const css = SRC.slice(open + "const CSS = `".length, SRC.indexOf("`;", open));
    // Fail-closed: a mis-parse would hand back a short string that trivially
    // contains no "<".
    expect(css.length).toBeGreaterThan(2000);
    expect(css).not.toContain("<");
  });

  it("emits balanced style tags in the server HTML", () => {
    for (const theme of ["light", "dark"] as const) {
      const html = ssr(theme);
      const opens = html.match(/<style[\s>]/g)?.length ?? 0;
      const closes = html.match(/<\/style>/g)?.length ?? 0;
      expect(opens).toBeGreaterThan(0);
      expect(closes).toBe(opens);
    }
  });

  it("ships the whole sheet, first rule to last, in one element", () => {
    // A break-out truncates the element at the offending character, so the
    // tail of the stylesheet silently stops shipping while the head still
    // looks right.
    const css = sheet(ssr("light"));
    expect(css).toContain(".dl-root {");
    expect(css).toContain(".dl-root.dark {");
    expect(css).toContain("prefers-reduced-motion");
    expect(css.split("{").length).toBe(css.split("}").length);
  });
});
