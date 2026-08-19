/**
 * Ripple V2 design-language page — next/font's class has to reach the markup.
 *
 * The mono font is a three-link chain and only two links are floored today.
 * __tests__/design/design-language-typography.test.ts joins page.tsx's
 * `Geist_Mono({ variable: "--dl-font-mono" })` to the stylesheet's
 * `var(--dl-font-mono)` — but it does that by READING BOTH FILES AS TEXT. It
 * never renders the page, so it cannot see the third link:
 *
 *     Geist_Mono(...).variable  ->  className on a real element  ->  var(...)
 *
 * next/font does not define `--dl-font-mono` globally. It defines it inside
 * the generated `.__variable_xxxx` class, and that class only exists on the
 * page if page.tsx puts it there. Delete `className={geistMono.variable}` —
 * the exact edit a "this wrapper div does nothing" cleanup makes — and:
 *
 *   - TypeScript is happy (the div is still a valid div),
 *   - the source-text test still passes (both strings are still written),
 *   - `.dl-mono`, `.dl-micro` and `.dl-num` all fall through to their
 *     `ui-monospace` fallback, so every mono numeral on the page silently
 *     renders in the system font. "Geist Mono for everything counted" is the
 *     page's stated thesis, and a reviewer cannot tell the fallback from the
 *     real thing in a screenshot.
 *
 * This asserts against the REAL page module, at the element the client is
 * actually mounted inside.
 */
import { describe, it, expect, vi } from "vitest";
import type { ReactElement } from "react";

// next/font runs a build-time loader that cannot execute under vitest. The
// stub returns what the real loader returns: the generated class name.
// (vi.mock is hoisted above every const, so the class name is inlined here.)
vi.mock("next/font/google", () => ({
  Geist_Mono: () => ({ variable: "__variable_geist_mono" }),
}));
const FONT_CLASS = "__variable_geist_mono";

vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));

import DesignLanguagePage from "@/app/review/harness/design-language/page";
import { DesignLanguageClient } from "@/app/review/harness/design-language/DesignLanguageClient";

async function tree(theme?: string) {
  return (await DesignLanguagePage({
    searchParams: Promise.resolve({ theme }),
  })) as ReactElement<{ className?: string; children?: ReactElement<{ initialTheme: string }> }>;
}

describe("design-language page — the mono font class reaches the markup", () => {
  it.each([undefined, "dark"])("wears next/font's generated class (?theme=%s)", async (theme) => {
    const el = await tree(theme);
    expect((el.props.className ?? "").split(/\s+/)).toContain(FONT_CLASS);
  });

  it("puts that class on an ANCESTOR of the client, not on a sibling", async () => {
    // A class on an element the page does not contain declares the variable
    // out of scope: the custom property is inherited, so `.dl-root` never
    // sees it and every mono rule falls to its fallback.
    const el = await tree();
    expect(el.props.children?.type).toBe(DesignLanguageClient);
  });
});
