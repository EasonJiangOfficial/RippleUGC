/**
 * app/review/harness/design-language/page.tsx — the route gate and the one
 * piece of USER INPUT this branch added.
 *
 * Two things live in that file and nothing floors either of them:
 *
 *  1. `if (process.env.NODE_ENV === "production") notFound();`
 *     Every other harness surface has this line and the index's copy is
 *     tested (__tests__/design/harness-index.test.tsx). This page's copy is
 *     not. It is a 940-line unreleased visual language on an UNAUTHENTICATED
 *     route — losing the gate publishes the whole V2 direction to anyone who
 *     guesses the URL, and no test, no type and no lint would say a word.
 *
 *  2. `theme === "dark" ? "dark" : "light"` — the only value on this page
 *     that comes from outside. __tests__/design/design-language-font-binding
 *     .test.tsx calls the page with `?theme=dark`, but only ever reads the
 *     wrapper's className; it never looks at what `initialTheme` resolved to.
 *     Invert that ternary, or compare loosely, and every existing test stays
 *     green while the page opens on the wrong theme.
 *
 *     The comparison is deliberately strict and deliberately case-sensitive:
 *     anything that is not exactly "dark" falls back to Day. That includes
 *     the shape TypeScript does not model — Next hands back `string[]`, not
 *     `string`, when a query key is repeated (`?theme=dark&theme=light`), and
 *     `["dark","light"] === "dark"` is false, so a repeated param falls back
 *     rather than throwing. This pins the fallback in both directions.
 *
 * Asserted against the REAL page module.
 */
import type { ReactElement } from "react";
import { describe, it, expect, vi, afterEach } from "vitest";

// next/font runs a build-time loader that cannot execute under vitest.
vi.mock("next/font/google", () => ({
  Geist_Mono: () => ({ variable: "__variable_geist_mono" }),
}));

const NOT_FOUND = new Error("NEXT_NOT_FOUND");
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw NOT_FOUND;
  },
}));

import DesignLanguagePage from "@/app/review/harness/design-language/page";
import { DesignLanguageClient } from "@/app/review/harness/design-language/DesignLanguageClient";

type Wrapper = ReactElement<{
  className?: string;
  children?: ReactElement<{ initialTheme: string }>;
}>;

/** Call the page the way the router does: searchParams is a promise. */
const open = (theme?: unknown) =>
  DesignLanguagePage({
    searchParams: Promise.resolve({ theme } as { theme?: string }),
  }) as Promise<Wrapper>;

const themeOf = async (theme?: unknown) =>
  (await open(theme)).props.children?.props.initialTheme;

describe("design-language page — production gate", () => {
  const original = process.env.NODE_ENV;
  afterEach(() => {
    vi.unstubAllEnvs();
    expect(process.env.NODE_ENV).toBe(original);
  });

  it("404s in a production build, so the unreleased language is not served", async () => {
    vi.stubEnv("NODE_ENV", "production");
    await expect(open("dark")).rejects.toThrow(NOT_FOUND);
  });

  it("renders outside production — otherwise the gate check above is vacuous", async () => {
    const el = await open();
    expect(el.props.children?.type).toBe(DesignLanguageClient);
  });
});

describe("design-language page — ?theme= resolves to a seeded theme", () => {
  it("opens on Night for exactly ?theme=dark", async () => {
    await expect(themeOf("dark")).resolves.toBe("dark");
  });

  // Everything that is not exactly "dark" is Day. Listed one by one because
  // a single `expect(...).not.toBe("dark")` would pass on `undefined` too.
  it.each([
    ["no ?theme= at all", undefined],
    ["an empty value", ""],
    ["the explicit light value", "light"],
    ["a shouted value — the compare is case-sensitive", "DARK"],
    ["a capitalised value", "Dark"],
    ["a padded value — nothing is trimmed", " dark"],
    ["a trailing-space value", "dark "],
    ["an unknown value", "midnight"],
    ["a repeated query key, which Next hands back as string[]", ["dark", "light"]],
    ["a repeated key whose only value is dark", ["dark"]],
  ])("falls back to Day for %s", async (_label, value) => {
    await expect(themeOf(value)).resolves.toBe("light");
  });

  it("never lets the query value reach the wrapper's className", async () => {
    // The wrapper wears next/font's generated class and nothing else. If the
    // theme were ever interpolated into it, an attacker-chosen ?theme= would
    // be writing a class name onto a server-rendered element.
    const hostile = '"><script>alert(1)</script>';
    const el = await open(hostile);
    expect(el.props.className ?? "").not.toContain("script");
    expect(el.props.className ?? "").not.toContain(hostile);
    expect((el.props.className ?? "").split(/\s+/).filter(Boolean)).toEqual([
      "__variable_geist_mono",
    ]);
  });
});
