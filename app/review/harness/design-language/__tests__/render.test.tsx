// @vitest-environment jsdom
/**
 * The living design-language page must actually RENDER.
 *
 * It is dev-only and gated out of production, so nothing in CI ever loads it —
 * which is precisely how it drifted for a whole release without anyone
 * noticing. Its stylesheet is a JS template literal (a stray backtick 500s the
 * page) and its palette now arrives as a prop parsed off disk, so a shape
 * change in ./palette.ts would break the render, not the types. This mounts it
 * with the real, parsed palette and asserts the swatch table is on screen.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { render, screen } from "@testing-library/react";
import { DesignLanguageClient } from "../DesignLanguageClient";
import { buildHarnessPalette } from "../palette";

const palette = buildHarnessPalette(
  readFileSync(path.join(path.resolve(process.cwd()), "app", "globals.css"), "utf8"),
);

describe("DesignLanguageClient renders", () => {
  it.each(["light", "dark"] as const)("mounts in %s and prints the real tokens", (theme) => {
    const { container } = render(
      <DesignLanguageClient initialTheme={theme} palette={palette} />,
    );

    const root = container.querySelector(".dl-root");
    expect(root).not.toBeNull();
    // The app's own theme class is what makes globals.css apply here.
    expect(root!.className).toContain("dl-tokens");
    expect(root!.className).toContain(theme);

    // The swatch chips carry the values parsed out of globals.css, both themes
    // at once (the two panels are side by side whichever mode the page is in).
    const chips = [...container.querySelectorAll(".dl-swatch-chip")];
    expect(chips.length).toBe(
      palette.light.length + palette.dark.length + palette.chartsLight.length + palette.chartsDark.length,
    );
    expect(screen.getAllByText(palette.light[0].hex).length).toBeGreaterThan(0);
    expect(screen.getAllByText(palette.dark[0].hex).length).toBeGreaterThan(0);

    // The scoped stylesheet was injected in one piece.
    const style = container.querySelector("style");
    expect(style?.innerHTML ?? "").toContain("--dl-bg: var(--background)");
  });
});
