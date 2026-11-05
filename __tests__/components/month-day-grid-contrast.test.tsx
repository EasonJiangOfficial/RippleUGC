// @vitest-environment jsdom
/**
 * Every analytics day-calendar cell's text clears WCAG AA (4.5:1) on its own
 * fill, in day and night (components/dashboard/MonthDayGrid.tsx).
 *
 * The defect (2026-11-04): day numbers were --glass-text-dim on every fill.
 * That is 3.03:1 on an EMPTY day cell and 1.43:1 on the darkest blue (the 18th
 * in /review/harness/analytics-day-calendars, Calendar tab).
 *
 * The fills are color-mix() of theme tokens, so the component carries a table
 * (cellInk). This test recomputes each fill from app/globals.css the way
 * `color-mix(in srgb, …)` does (a per-channel blend of the sRGB values) and
 * measures the chosen ink against it. A palette change that pushes any
 * pair under AA goes red here.
 */
import React from "react";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";

import {
  DAY_MARKER,
  NIGHT_MARKER,
  parseBlock,
} from "@/app/review/harness/design-language/palette";
import { contrastRatio, parseHex, type RGB } from "@/lib/color";
import { MONTH_INTENSITY_STEPS } from "@/lib/brand/posting-calendar";
import {
  MonthDayGrid,
  cellFillToken,
  cellInk,
  cellMix,
  type MonthDayMetric,
} from "@/components/dashboard/MonthDayGrid";
import type { MonthGridCell } from "@/lib/analytics/month-day-grid";

const CSS = readFileSync(path.join(process.cwd(), "app", "globals.css"), "utf8");
const THEMES = {
  light: parseBlock(CSS, DAY_MARKER),
  dark: parseBlock(CSS, NIGHT_MARKER),
} as const;

function hexToken(theme: keyof typeof THEMES, token: string): RGB {
  const rgb = parseHex(THEMES[theme][token] ?? "");
  if (!rgb) throw new Error(`${theme} ${token} is not a hex: ${THEMES[theme][token]}`);
  return rgb;
}

function fill(theme: keyof typeof THEMES, metric: MonthDayMetric, bucket: number): RGB {
  const base = hexToken(theme, "--surface-secondary");
  const p = cellMix(bucket) / 100;
  if (p === 0) return base;
  const token = hexToken(theme, cellFillToken(metric));
  return [0, 1, 2].map((i) => token[i] * p + base[i] * (1 - p)) as unknown as RGB;
}

const METRICS: MonthDayMetric[] = ["posts", "views"];
const BUCKETS = Array.from({ length: MONTH_INTENSITY_STEPS }, (_, b) => b);

describe("MonthDayGrid cell ink", () => {
  for (const theme of ["light", "dark"] as const) {
    for (const metric of METRICS) {
      for (const bucket of BUCKETS) {
        it(`${theme} ${metric} bucket ${bucket} (${cellMix(bucket)}%) clears 4.5:1`, () => {
          const ink = hexToken(theme, cellInk(metric, bucket)[theme]);
          const ratio = contrastRatio(ink, fill(theme, metric, bucket));
          expect(ratio).toBeGreaterThanOrEqual(4.5);
        });
      }
    }
  }

  it("the cell renders the table's ink for both themes", () => {
    const cells: MonthGridCell[] = [
      { date: "2026-08-17", dayOfMonth: 17, inMonth: true, value: 0, isToday: false, isPad: false },
      { date: "2026-08-18", dayOfMonth: 18, inMonth: true, value: 2580, isToday: false, isPad: false },
    ];
    const { container } = render(<MonthDayGrid cells={cells} metric="views" />);
    const [empty, peak] = Array.from(
      container.querySelectorAll<HTMLElement>('[role="gridcell"]'),
    );
    expect(empty.dataset.bucket).toBe("0");
    expect(empty.style.getPropertyValue("--cell-ink")).toBe("var(--glass-text-muted)");
    expect(empty.style.getPropertyValue("--cell-ink-dark")).toBe("var(--glass-text-muted)");
    expect(peak.dataset.bucket).toBe("5");
    expect(peak.style.getPropertyValue("--cell-ink")).toBe("var(--glass-text)");
    expect(peak.style.getPropertyValue("--cell-ink-dark")).toBe("var(--background)");
    expect(peak.className).toContain("text-[var(--cell-ink)]");
    expect(peak.className).toContain("dark:text-[var(--cell-ink-dark)]");
    // The day number and value inherit the cell ink; no span sets its own.
    for (const span of Array.from(peak.querySelectorAll("span"))) {
      expect(span.className).not.toMatch(/text-themed|font-mono/);
      expect(span.className).toContain("nums");
    }
  });
});
