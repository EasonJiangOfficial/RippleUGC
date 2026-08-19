// @vitest-environment jsdom
/**
 * app/review/harness/page.tsx — the index every other harness surface is
 * reached through.
 *
 * It is a hand-maintained list of ~60 string literals, and nothing joins a
 * literal to the route it names. Three ways it breaks, all silent:
 *
 *  1. A typo, a rename or a deleted harness page leaves a link that 404s.
 *     The reviewer clicks it, gets Next's not-found page, and has no way to
 *     tell "this surface is broken" from "this link is stale".
 *  2. `key={p.href}` — two entries with the same href collide on the React
 *     key. React keeps one and warns to a console nobody is reading during a
 *     screenshot pass, so the second surface simply is not on the page.
 *  3. It is a harness surface itself: without the production gate the whole
 *     index — including the unreleased visual language — is served to anyone
 *     who guesses the URL.
 *
 * Asserted against the REAL page module and the REAL filesystem.
 */
import React from "react";
import fs from "fs";
import path from "path";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen } from "@testing-library/react";

const NOT_FOUND = new Error("NEXT_NOT_FOUND");
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw NOT_FOUND;
  },
}));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

import HarnessIndex from "@/app/review/harness/page";

const APP = path.join(process.cwd(), "app");

/** Every <a> the index renders, in order. */
function links(): HTMLAnchorElement[] {
  render(<HarnessIndex />);
  return screen.getAllByRole("link") as HTMLAnchorElement[];
}

/**
 * Resolve an app-router pathname to the page file that serves it. A literal
 * directory wins; failing that, a single dynamic segment ([id], [...slug])
 * at that level takes the value — which is how
 * /review/harness/post-review-outcome/<anything> resolves.
 */
function pageFileFor(pathname: string): string | null {
  let dir = APP;
  for (const seg of pathname.split("/").filter(Boolean)) {
    const literal = path.join(dir, seg);
    if (fs.existsSync(literal) && fs.statSync(literal).isDirectory()) {
      dir = literal;
      continue;
    }
    const dynamic = fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && e.name.startsWith("[") && e.name.endsWith("]"));
    if (dynamic.length !== 1) return null;
    dir = path.join(dir, dynamic[0].name);
  }
  for (const ext of ["tsx", "ts", "jsx", "js"]) {
    const file = path.join(dir, `page.${ext}`);
    if (fs.existsSync(file)) return file;
  }
  return null;
}

describe("harness index — production gate", () => {
  const original = process.env.NODE_ENV;
  afterEach(() => {
    vi.unstubAllEnvs();
    expect(process.env.NODE_ENV).toBe(original);
  });

  it("404s in a production build", () => {
    vi.stubEnv("NODE_ENV", "production");
    expect(() => HarnessIndex()).toThrow(NOT_FOUND);
  });

  it("renders outside production", () => {
    expect(() => HarnessIndex()).not.toThrow();
  });
});

describe("harness index — every listed surface exists", () => {
  it("lists surfaces at all — an empty index would pass every check below vacuously", () => {
    expect(links().length).toBeGreaterThan(30);
  });

  it("points every link at a route that has a page file", () => {
    const dead = links()
      .map((a) => a.getAttribute("href") ?? "")
      .filter((href) => !pageFileFor(href.split("?")[0]));
    expect(dead).toEqual([]);
  });

  it("links the design-language page, the surface this branch adds", () => {
    // Unreachable from the index is unreachable in practice: the capture
    // pass and every hand review start here.
    const hrefs = links().map((a) => (a.getAttribute("href") ?? "").split("?")[0]);
    expect(hrefs).toContain("/review/harness/design-language");
  });

  it("uses each href once, so no two entries share a React key", () => {
    const hrefs = links().map((a) => a.getAttribute("href") ?? "");
    const dupes = hrefs.filter((h, i) => hrefs.indexOf(h) !== i);
    expect(dupes).toEqual([]);
  });

  it("labels every link — an unlabelled row is a link nobody can choose", () => {
    expect(links().filter((a) => (a.textContent ?? "").trim().length === 0)).toEqual([]);
  });
});
