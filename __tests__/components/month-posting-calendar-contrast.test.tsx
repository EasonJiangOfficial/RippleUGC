// @vitest-environment jsdom
/**
 * Every brand posting-calendar day number clears WCAG AA (4.5:1) on its own
 * fill, in day and night (components/charts/MonthPostingCalendar.tsx).
 *
 * The defect (2026-11-04): the in-cell ink was --glass-text-muted on buckets
 * 0-1 and 95% white on 2-5. That is 3.29:1 (light) and 3.41:1 (dark) on the
 * pale bucket-1 blue, and 3.53:1 on the dark-theme bucket-2 #317fff.
 *
 * The fills are theme tokens and color-mix() of them, so the component carries
 * a table (cellInk). This test parses each BUCKET_COLORS string, recomputes the
 * fill from app/globals.css the way `color-mix(in srgb, …)` does (a per-channel
 * blend of the sRGB values), and measures the chosen ink against it. A palette
 * change that pushes any pair under AA goes red here.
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
  BUCKET_COLORS,
  MonthPostingCalendar,
  cellInk,
} from "@/components/charts/MonthPostingCalendar";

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

const MIX = /^color-mix\(in srgb, var\((--[a-z0-9-]+)\) (\d+)%, var\((--[a-z0-9-]+)\)\)$/;
const PLAIN = /^var\((--[a-z0-9-]+)\)$/;

function fill(theme: keyof typeof THEMES, bucket: number): RGB {
  const css = BUCKET_COLORS[bucket];
  const mix = MIX.exec(css);
  if (mix) {
    const a = hexToken(theme, mix[1]);
    const b = hexToken(theme, mix[3]);
    const p = Number(mix[2]) / 100;
    return [0, 1, 2].map((i) => a[i] * p + b[i] * (1 - p)) as unknown as RGB;
  }
  const plain = PLAIN.exec(css);
  if (!plain) throw new Error(`bucket ${bucket} fill is not parseable: ${css}`);
  return hexToken(theme, plain[1]);
}

const BUCKETS = Array.from({ length: MONTH_INTENSITY_STEPS }, (_, b) => b);

describe("MonthPostingCalendar cell ink", () => {
  it("has one fill per intensity bucket", () => {
    expect(BUCKET_COLORS).toHaveLength(MONTH_INTENSITY_STEPS);
  });

  for (const theme of ["light", "dark"] as const) {
    for (const bucket of BUCKETS) {
      it(`${theme} bucket ${bucket} clears 4.5:1`, () => {
        const ink = hexToken(theme, cellInk(bucket)[theme]);
        expect(contrastRatio(ink, fill(theme, bucket))).toBeGreaterThanOrEqual(4.5);
      });
    }
  }

  it("each cell renders the table's ink for both themes", () => {
    // Max 10, so counts 0, 1, 3, 5, 7, 10 land in buckets 0..5.
    const counts = [0, 1, 3, 5, 7, 10];
    const days = counts.map((count, i) => ({
      date: `2026-08-0${i + 1}`,
      count,
    }));
    const { container } = render(
      <MonthPostingCalendar
        month="2026-08"
        days={days}
        stats={{ activeDays: 5, totalPosts: 26, peakDay: 10 }}
        onPrevMonth={() => {}}
        onNextMonth={() => {}}
        canPrev
        canNext
      />,
    );
    const cells = Array.from(container.querySelectorAll<HTMLElement>('[role="gridcell"]'));
    expect(cells.map((c) => c.dataset.bucket)).toEqual(["0", "1", "2", "3", "4", "5"]);
    for (const cell of cells) {
      const ink = cellInk(Number(cell.dataset.bucket));
      expect(cell.style.getPropertyValue("--cell-ink")).toBe(`var(${ink.light})`);
      expect(cell.style.getPropertyValue("--cell-ink-dark")).toBe(`var(${ink.dark})`);
      expect(cell.className).toContain("text-[var(--cell-ink)]");
      expect(cell.className).toContain("dark:text-[var(--cell-ink-dark)]");
      // The day number inherits the cell ink; it sets no colour of its own.
      const span = cell.querySelector("span")!;
      expect(span.style.color).toBe("");
      expect(span.className).not.toMatch(/text-themed|font-mono/);
      expect(span.className).toContain("nums");
    }
    // Weekday headers and the Less/More legend moved off dim (3.03:1).
    expect(container.querySelector(".text-themed-dim")).toBeNull();
  });
});
