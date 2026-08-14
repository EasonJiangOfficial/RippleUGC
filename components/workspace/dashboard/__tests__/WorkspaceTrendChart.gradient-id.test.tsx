// @vitest-environment jsdom
/**
 * TWO TREND CHARTS ON ONE PAGE COLLIDED ON ONE SVG ID.
 *
 * ═══ THE BUG THIS EXISTS FOR ═══════════════════════════════════════════════
 * WorkspaceTrendChart painted its area with a gradient declared as
 *
 *     <linearGradient id="workspaceTrendFill">   // module-level CONSTANT
 *       <stop stopColor={color} .../>            // but the colour is per-INSTANCE
 *     </linearGradient>
 *     ...
 *     <Area fill="url(#workspaceTrendFill)" />
 *
 * That was harmless while the editor dashboard rendered ONE trend chart. The
 * charts unit added a second — "Earned", `color="var(--chart-earnings)"` —
 * next to the existing "Edits completed" on `var(--chart-1)`.
 *
 * SVG ids are DOCUMENT-global, not component-scoped. With two instances the
 * document holds two <linearGradient> nodes under the same id, and every
 * `url(#workspaceTrendFill)` reference resolves to the FIRST one in document
 * order. So the Earned chart drew a teal stroke over the BLUE chart's fill —
 * the two charts silently shared one gradient, and which colour won depended
 * on render order.
 *
 * ⚠️ WHY THIS SURVIVED A SCREENSHOT. The stroke is a direct prop and stayed
 * correct, so the chart still looked teal at a glance; only the translucent
 * area beneath it was wrong. It is exactly the class of defect that looks
 * fine in a capture and is obvious in the DOM.
 *
 * The assertion is on UNIQUENESS, not on any particular id format: the fix is
 * useId(), whose output is deliberately opaque and must stay free to change.
 * Each chart's <Area> must also point at ITS OWN def, which is the half that
 * actually proves the colours cannot cross.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, cleanup } from "@testing-library/react";
import { WorkspaceTrendChart } from "../WorkspaceTrendChart";

// recharts measures with ResizeObserver, absent in jsdom. ResponsiveContainer
// renders nothing at zero width, so the chart is given a fixed size instead.
vi.mock("recharts", async () => {
  const actual = await vi.importActual<typeof import("recharts")>("recharts");
  return {
    ...actual,
    ResponsiveContainer: ({ children }: { children: React.ReactNode }) => (
      <div style={{ width: 600, height: 220 }}>
        <actual.ResponsiveContainer width={600} height={220}>
          {children as React.ReactElement}
        </actual.ResponsiveContainer>
      </div>
    ),
  };
});

afterEach(cleanup);

// `count` is the key <Area> plots. A fixture without it renders axes and the
// gradient def but NO area path, which would make the second test below pass
// vacuously by finding nothing to check.
const DATA = [
  { date: "2026-08-01", count: 1 },
  { date: "2026-08-02", count: 3 },
  { date: "2026-08-03", count: 2 },
];

describe("WorkspaceTrendChart gradient ids are per-instance", () => {
  it("two charts on one page do NOT share a gradient id", () => {
    const { container } = render(
      <>
        <WorkspaceTrendChart label="Edits completed" data={DATA} />
        <WorkspaceTrendChart
          label="Earned"
          data={DATA}
          color="var(--chart-earnings)"
        />
      </>,
    );

    const ids = Array.from(container.querySelectorAll("linearGradient")).map(
      (n) => n.getAttribute("id"),
    );

    expect(ids.length, "both charts should declare a gradient").toBe(2);
    expect(ids.every(Boolean), "every gradient needs an id").toBe(true);
    // THE REGRESSION: with the hardcoded id this Set collapses to size 1.
    expect(
      new Set(ids).size,
      `both charts declared the same gradient id (${ids.join(", ")}) — the second chart's area is painted with the first one's colour`,
    ).toBe(2);
  });

  it("each chart's area references its OWN gradient, not a shared one", () => {
    const { container } = render(
      <>
        <WorkspaceTrendChart label="Edits completed" data={DATA} />
        <WorkspaceTrendChart
          label="Earned"
          data={DATA}
          color="var(--chart-earnings)"
        />
      </>,
    );

    // One <section> per chart: pair each chart's def with its own consumer,
    // which is what a document-global id silently breaks.
    const sections = Array.from(container.querySelectorAll("section"));
    expect(sections).toHaveLength(2);

    for (const section of sections) {
      const declared = section.querySelector("linearGradient")?.getAttribute("id");
      expect(declared, "chart declares a gradient").toBeTruthy();

      const filled = Array.from(section.querySelectorAll("path[fill^='url(']"))
        .map((n) => n.getAttribute("fill"))
        .filter((f): f is string => Boolean(f));
      expect(filled.length, "chart paints an area from a gradient").toBeGreaterThan(0);

      for (const fill of filled) {
        expect(
          fill,
          `this chart fills from ${fill} but declares ${declared} — it is borrowing another chart's gradient`,
        ).toBe(`url(#${declared})`);
      }
    }
  });
});
