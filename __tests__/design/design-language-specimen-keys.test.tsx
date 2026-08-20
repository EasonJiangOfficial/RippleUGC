// @vitest-environment jsdom
/**
 * Ripple V2 design-language page — the specimen lists are keyed by their own
 * copy, and nothing checks that copy is unique.
 *
 *   LIGHT_SWATCHES / DARK_SWATCHES → `key={s.name}`
 *   TYPE_SCALE                     → `key={t.label}`
 *
 * Two entries sharing a name collide on the React key: React keeps one, warns
 * to a console nobody reads during a screenshot pass, and the second specimen
 * is simply not on the page — while every contrast, token and type test still
 * passes, because they all measure the specimens that DID render.
 *
 * design-language-planner-table.test.tsx already floors exactly this for the
 * table rows ("titles no two rows the same") and design-language-radius-and-
 * space.test.ts for the spacing bars ("repeats no step"). The palette and the
 * type scale — the two lists a reviewer is actually here to read — have no
 * such floor. This adds it, walking the REAL rendered specimens.
 */
import React from "react";
import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";

import { DesignLanguageClient } from "@/app/review/harness/design-language/DesignLanguageClient";

const { container } = render(<DesignLanguageClient initialTheme="light" />);

/** Both palette panels, each with the swatch names it prints under its chips. */
const PANELS = Array.from(container.querySelectorAll<HTMLElement>(".dl-theme-panel")).map(
  (panel) => ({
    caption: (panel.querySelector(".dl-micro")?.textContent ?? "").trim(),
    // The name is the `.dl-micro` printed UNDER the chip, not the hex on it.
    names: Array.from(panel.querySelectorAll<HTMLElement>(".dl-swatchgrid > div")).map((sw) =>
      (
        Array.from(sw.querySelectorAll<HTMLElement>(".dl-micro")).find(
          (m) => !m.closest(".dl-swatch-chip"),
        )?.textContent ?? ""
      ).trim(),
    ),
  }),
);

/** Chips, counted at import: auto-cleanup empties the container after test 1. */
const CHIPS = container.querySelectorAll(".dl-swatch-chip").length;

/** The type-scale rows' left-hand labels. */
const TYPE_LABELS = Array.from(
  container.querySelectorAll<HTMLElement>('span.dl-micro.dl-faint-t[style*="width: 88px"]'),
).map((s) => (s.textContent ?? "").trim());

describe("design-language — the palette specimens are individually addressable", () => {
  it("renders both panels with swatches at all — an empty sweep would pass vacuously", () => {
    expect(PANELS).toHaveLength(2);
    for (const p of PANELS) expect(p.names.length).toBeGreaterThanOrEqual(8);
    expect(PANELS.flatMap((p) => p.names).every((n) => n.length > 0)).toBe(true);
  });

  it("names no two swatches in a panel alike, so no swatch shares a React key", () => {
    for (const p of PANELS) {
      const dupes = p.names.filter((n, i) => p.names.indexOf(n) !== i);
      expect({ panel: p.caption, dupes }).toEqual({ panel: p.caption, dupes: [] });
    }
  });

  it("prints one chip per name — a dropped specimen is a palette that lies by omission", () => {
    expect(CHIPS).toBe(PANELS.reduce((n, p) => n + p.names.length, 0));
  });
});

describe("design-language — the type-scale rows are individually addressable", () => {
  it("renders the scale at all — an empty sweep would pass vacuously", () => {
    // 7 keyed steps, plus the mono-data and micro rows printed beside them.
    expect(TYPE_LABELS.length).toBeGreaterThanOrEqual(9);
  });

  it("labels no two rows alike, so no step shares a React key", () => {
    const dupes = TYPE_LABELS.filter((l, i) => TYPE_LABELS.indexOf(l) !== i);
    expect(dupes).toEqual([]);
  });
});
