// @vitest-environment jsdom
/**
 * Ripple V2 design-language page — the SERVER markup survives HYDRATION.
 *
 * Two guards stand either side of this and neither covers the seam between
 * them. `design-language-ssr.test.tsx` renders the component with no DOM and
 * proves the server emits `dl-root dark` for `?theme=dark`. The Playwright
 * spec (`e2e/design-language.spec.ts`) fetches that same HTML and asserts the
 * string is in the first byte. Both stop before React takes the page over.
 *
 * A hydration mismatch is exactly the failure that fits between them. React
 * does not throw on one: it logs a recoverable error and re-renders the
 * subtree on the client. So the server ships Night, hydration disagrees, and
 * the page repaints to Day a beat later — the Day flash the whole `?theme=`
 * seed exists to prevent, reappearing with every existing test still green.
 * The e2e spec cannot see it either: it listens on `pageerror`, and a
 * hydration mismatch is a `console.error`, not an uncaught exception.
 *
 * The reflex edits that cause it all look harmless on a specimen page — a
 * `Date` in a planner row, a `Math.random()` seed for a demo value, a
 * `typeof window` branch to pick a default. Each renders fine on both sides
 * and disagrees between them.
 */
import React from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { renderToString } from "react-dom/server";
import { hydrateRoot } from "react-dom/client";
import { act } from "react";

import { DesignLanguageClient } from "@/app/review/harness/design-language/DesignLanguageClient";

/** Hydrate the server HTML for a theme; return everything React complained about. */
async function hydrate(theme: "light" | "dark") {
  const html = renderToString(<DesignLanguageClient initialTheme={theme} />);
  // Fail-closed: an empty or truncated server render would hydrate cleanly
  // and make every assertion below meaningless.
  expect(html.length).toBeGreaterThan(5000);

  const container = document.createElement("div");
  container.innerHTML = html;
  document.body.appendChild(container);

  const complaints: string[] = [];
  const spy = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    complaints.push(args.map(String).join(" "));
  });

  let root: ReturnType<typeof hydrateRoot> | undefined;
  await act(async () => {
    root = hydrateRoot(container, <DesignLanguageClient initialTheme={theme} />, {
      onRecoverableError: (e) => complaints.push(String(e)),
    });
  });

  spy.mockRestore();
  return { container, complaints, unmount: () => act(async () => root?.unmount()) };
}

afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("design-language — the server render hydrates without a mismatch", () => {
  it.each(["light", "dark"] as const)(
    "%s: React accepts the server HTML as-is, with nothing to recover from",
    async (theme) => {
      const { complaints, unmount } = await hydrate(theme);
      expect(complaints).toEqual([]);
      await unmount();
    },
  );

  it("keeps the seeded Night class through hydration — this is the Day flash", async () => {
    const { container, complaints, unmount } = await hydrate("dark");
    // The class the server sent is still the class on the page after React
    // owns it. A mismatch anywhere in the tree re-renders it from the client,
    // and this is where that shows up as something a reviewer can see.
    expect(container.querySelector(".dl-root")!.className).toBe("dl-root dark");
    expect(complaints).toEqual([]);
    await unmount();
  });

  it("keeps the scoped stylesheet through hydration, not just in the first byte", async () => {
    // The sheet goes in via dangerouslySetInnerHTML. React reconciles that
    // node by its `__html` string; if it is ever computed rather than
    // constant, hydration silently replaces or empties the <style>.
    const { container, unmount } = await hydrate("light");
    const sheets = Array.from(container.querySelectorAll("style"))
      .map((s) => s.textContent ?? "")
      .filter((t) => t.includes(".dl-root {"));
    expect(sheets).toHaveLength(1);
    expect(sheets[0]).toContain(".dl-root.dark {");
    await unmount();
  });
});
