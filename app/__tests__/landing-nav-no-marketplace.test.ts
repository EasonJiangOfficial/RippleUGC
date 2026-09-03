/**
 * Landing nav — Marketplace link removed (owner directive 2026-07-17).
 *
 * The /marketplace route has been taken down, so the landing page (app/page.tsx)
 * must not render ANY link to it — the desktop nav, the mobile nav sheet, and
 * the footer "Product" list all previously carried one. This test pins the
 * disabled state by asserting no ACTIVE (uncommented) `/marketplace` link
 * survives in the page source. If someone restores a nav link (the mutation-
 * smoke target), this suite goes RED.
 *
 * app/page.tsx is a "use client" component (framer-motion, browser-only nav
 * state), so a full jsdom render is slower and more fragile than reading the
 * source. This mirrors the repo's static-source guard convention
 * (see app/__tests__/auth-surface-noindex.test.ts) and is a STRONGER guard: it
 * catches any of the three links being un-commented, not just one code path.
 */
import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";

/** Strip JSX comments {/* … *​/}, block comments, and // line comments. */
function stripComments(src: string): string {
  return src
    .replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, "") // {/* … */} JSX comments
    .replace(/\/\*[\s\S]*?\*\//g, "") // /* … */ block comments
    .replace(/(^|[^:])\/\/[^\n]*/g, "$1"); // // line comments (skip URLs' `://`)
}

const source = readFileSync(
  new URL("../LandingClient.tsx", import.meta.url),
  "utf8",
);
const active = stripComments(source);

describe("landing page renders no Marketplace link (route disabled)", () => {
  it("the raw source still contains the commented-out links (preserved for restore)", () => {
    // Sanity: prove the links weren't deleted — they must remain, commented, so
    // this test is meaningful and the removal is restorable.
    //
    // RIPPLE x LINEAR redesign: the three commented <Link> tags became one
    // line in the RESTORE NOTE block at the top of app/page.tsx, which names
    // the route, the label and all three sites that carried it.
    expect(source).toContain('href="/marketplace"');
  });

  it("no ACTIVE (uncommented) /marketplace link survives in the landing source", () => {
    expect(active).not.toContain('href="/marketplace"');
    expect(active).not.toContain("/marketplace");
  });

  it("no ACTIVE link label text 'Marketplace' survives (nav + footer entries removed)", () => {
    // The desktop nav and footer both rendered the literal text "Marketplace"
    // inside the link; the mobile entry did too. None may remain active.
    expect(active).not.toMatch(/>\s*Marketplace\s*</);
  });
});
