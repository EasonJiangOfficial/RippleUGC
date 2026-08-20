// @vitest-environment jsdom
/**
 * Harness index — every listed surface actually exists.
 *
 * app/review/harness/page.tsx is a hand-maintained list of hrefs. Nothing
 * connects an entry to the route it names, so a typo, a renamed folder or a
 * deleted harness page leaves a link that renders fine and 404s on click —
 * and the harness index is exactly the surface a reviewer trusts to find the
 * thing they were asked to look at.
 *
 * This walks the REAL component's rendered anchors and resolves each one
 * against the filesystem. It also pins the five surfaces this branch added,
 * so dropping one from the index (while leaving the page on disk) is caught
 * as well — an unlisted harness page is an unfindable one.
 */
import React from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render } from "@testing-library/react";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

const NOT_FOUND = new Error("NEXT_NOT_FOUND");
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw NOT_FOUND;
  },
}));

import HarnessIndex from "@/app/review/harness/page";

const APP = join(__dirname, "..", "app");

/**
 * Walk a URL path down app/, the way the Next router does: an exact folder
 * wins, otherwise a dynamic `[segment]` folder matches. Returns null if the
 * path runs out of directories.
 */
function resolveRoute(route: string): string | null {
  let dir = APP;
  for (const seg of route.split("/").filter(Boolean)) {
    if (existsSync(join(dir, seg))) {
      dir = join(dir, seg);
      continue;
    }
    const dynamic = readdirSync(dir, { withFileTypes: true }).find(
      (e) => e.isDirectory() && e.name.startsWith("[") && e.name.endsWith("]"),
    );
    if (!dynamic) return null;
    dir = join(dir, dynamic.name);
  }
  return dir;
}

function hrefs(): string[] {
  const { container } = render(<HarnessIndex />);
  return Array.from(container.querySelectorAll("a")).map((a) => a.getAttribute("href") ?? "");
}

describe("harness index", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("404s in a production build", () => {
    vi.stubEnv("NODE_ENV", "production");
    expect(() => HarnessIndex()).toThrow(NOT_FOUND);
  });

  it("lists the harness surfaces", () => {
    // Fail-closed: an empty render would make the checks below vacuous.
    expect(hrefs().length).toBeGreaterThanOrEqual(20);
  });

  it("every listed href resolves to a real page on disk", () => {
    const missing = hrefs().filter((href) => {
      expect(href.startsWith("/review/harness/")).toBe(true);
      // Several entries deep-link into a fixture state (?case=, ?tab=, …);
      // the route is the part before the query.
      const route = href.split(/[?#]/)[0];
      const dir = resolveRoute(route);
      return dir === null || (!existsSync(join(dir, "page.tsx")) && !existsSync(join(dir, "page.ts")));
    });
    expect(missing).toEqual([]);
  });

  it("lists no href twice", () => {
    const seen = hrefs();
    expect(seen).toHaveLength(new Set(seen).size);
  });

  it.each([
    "/review/harness/design-language",
    "/review/harness/owner-nav",
    "/review/harness/settings-visibility-cards",
    "/review/harness/posting-paused-gate",
    "/review/harness/admin-costs-sorting",
  ])("lists %s", (href) => {
    expect(hrefs()).toContain(href);
  });

  it("labels every entry with something a reviewer can read", () => {
    const { container } = render(<HarnessIndex />);
    for (const a of Array.from(container.querySelectorAll("a"))) {
      expect((a.textContent ?? "").trim().length).toBeGreaterThan(3);
    }
  });
});
