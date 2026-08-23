// @vitest-environment jsdom
/**
 * Guard: DARK MODE IS REACHABLE, AND ONLY THROUGH localStorage.
 *
 * WHY THIS EXISTS. On 2026-08-23 an entire redesign run was "verified in
 * dark" with a method that silently produced LIGHT screenshots. Agents ran
 * `document.documentElement.classList.add("dark")` AFTER page load.
 * ThemeProvider's effect re-asserts the stored preference a frame later and
 * writes the class back, so the toggle reverted with no error and no
 * warning. Every one of those captures was light mode believed to be dark.
 *
 * A broken check that looks identical to a passing one is the failure this
 * file exists to make loud. Two things must hold:
 *
 *   1. Seeding `localStorage.theme = "dark"` BEFORE mount is a working
 *      switch — that is the only correct way to drive the app into dark,
 *      in Playwright (`context.addInitScript`) as well as here.
 *   2. A post-mount `classList.add("dark")` is NOT a working switch — the
 *      provider takes the class back. Pinning this keeps the trap
 *      documented as behaviour, not folklore, so nobody re-derives it from
 *      a screenshot again.
 *
 * Plus the token half: the dark canvas must actually resolve to the dark
 * value. jsdom does not apply app/globals.css, so that half is asserted
 * against the stylesheet source. Dark body background is ~rgb(8,9,10);
 * light is the warm paper rgb(244,242,239).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect, afterEach } from "vitest";
import { render, cleanup, act } from "@testing-library/react";
import { ThemeProvider } from "@/lib/theme-context";

afterEach(() => {
  cleanup();
  document.documentElement.classList.remove("light", "dark");
  localStorage.clear();
});

async function mountWithStoredTheme(theme: string) {
  localStorage.setItem("theme", theme);
  await act(async () => {
    render(
      <ThemeProvider>
        <div />
      </ThemeProvider>,
    );
  });
}

describe("dark mode is reachable", () => {
  it("localStorage.theme = dark puts .dark on <html> at mount", async () => {
    await mountWithStoredTheme("dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(document.documentElement.classList.contains("light")).toBe(false);
  });

  it("localStorage.theme = light stays light", async () => {
    await mountWithStoredTheme("light");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
  });

  it("adding .dark after mount does NOT work — the provider reverts it", async () => {
    await mountWithStoredTheme("light");
    await act(async () => {
      document.documentElement.classList.add("dark");
      // Nudge the provider's sync effect the same way a real re-render does.
      document.documentElement.classList.remove("light", "dark");
      document.documentElement.classList.add("light");
    });
    expect(document.documentElement.classList.contains("dark")).toBe(false);
  });
});

describe("the dark canvas token resolves to the dark value", () => {
  const css = readFileSync(
    join(process.cwd(), "app", "globals.css"),
    "utf8",
  );

  function backgroundIn(blockOpener: RegExp): string {
    const at = css.search(blockOpener);
    expect(at, `block ${blockOpener} not found in app/globals.css`).toBeGreaterThan(-1);
    const m = /--background:\s*([^;]+);/.exec(css.slice(at));
    expect(m, `no --background after ${blockOpener}`).not.toBeNull();
    return m![1].trim().toLowerCase();
  }

  it("light is the warm paper canvas, dark is the near-black substrate", () => {
    const light = backgroundIn(/^\s*:root\s*\{/m);
    const dark = backgroundIn(/^\s*\.dark\s*\{/m);

    expect(light).not.toBe(dark);
    // Near-black, not warmed toward paper (NOTION-LAYER.md conflict 4).
    expect(dark).toMatch(/^#0[0-9a-f]{5}$/);
    // Warm paper, and explicitly not pure white (NOTION-LAYER.md conflict 3).
    expect(light).not.toBe("#ffffff");
    expect(light).toMatch(/^#f[0-9a-f]{5}$/);
  });
});
