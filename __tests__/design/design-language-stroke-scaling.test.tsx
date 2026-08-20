// @vitest-environment jsdom
/**
 * Ripple V2 design-language page — a hairline stays a hairline when the
 * signal is stretched.
 *
 * Every SignalWave on the page is drawn in its own coordinate space and then
 * stretched to fit its box: the masthead plots a 1200x200 viewBox into a
 * full-bleed 200px-tall frame, the display panel plots 800x120 into a
 * 120px-tall band, and the motif card plots 280x80 into 72px. All three set
 * `preserveAspectRatio="none"`, which is what lets the wave train span the
 * frame instead of letter-boxing inside it.
 *
 * The cost of that is anisotropic scaling, and SVG scales STROKES with the
 * box unless told not to. On a 375px phone the masthead's x-scale is 0.31 and
 * its y-scale is 1.0, so a `stroke-width: 1` axis rule draws at a third of a
 * pixel across and a full pixel down — the "hairline structure, radius 0"
 * thesis rendered as a smear that thins and thickens with the viewport.
 * `vector-effect="non-scaling-stroke"` is the one attribute that pins it, and
 * it has to be on EVERY stroked element, not just the polyline: the axis and
 * the impulse marker are the graticule the caption calls a diagram.
 *
 * Nothing else in the suite reads it. design-language-svg-paint.test.tsx
 * measures the COLOUR of every stroke, motif-geometry measures the polyline's
 * coordinates, and the browser-only e2e never resizes to a phone with a ruler.
 * A stroke that renders at 0.31px passes all three.
 */
import React from "react";
import { describe, it, expect, beforeAll } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import { DesignLanguageClient } from "@/app/review/harness/design-language/DesignLanguageClient";

const describeEl = (el: Element) =>
  `<${el.tagName} ${Array.from(el.attributes)
    .filter((a) => a.name !== "points" && a.name !== "d")
    .map((a) => `${a.name}="${a.value}"`)
    .join(" ")}>`;

let svgs: SVGElement[];

beforeAll(() => {
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(<DesignLanguageClient initialTheme="light" />);
  svgs = Array.from(host.querySelectorAll<SVGElement>('svg[preserveAspectRatio="none"]'));
});

/** Anything that actually draws a line — a stroke with no width draws nothing. */
const stroked = (svg: SVGElement) =>
  Array.from(svg.querySelectorAll<SVGElement>("*")).filter(
    (el) => (el.getAttribute("stroke") ?? "none") !== "none",
  );

describe("design-language — the stretched signals keep their hairlines", () => {
  it("finds the stretched SVGs and their strokes at all — an empty sweep would pass vacuously", () => {
    // Masthead, display panel, motif card.
    expect(svgs.length).toBeGreaterThanOrEqual(3);
    expect(svgs.flatMap(stroked).length).toBeGreaterThanOrEqual(9);
  });

  it("pins every stroke against the box scale, not just the wave trace", () => {
    const scaled = svgs
      .flatMap(stroked)
      .filter((el) => el.getAttribute("vector-effect") !== "non-scaling-stroke")
      .map(describeEl);
    expect(scaled).toEqual([]);
  });

  it("gives every stroke a width, so no line is pinned at nothing", () => {
    const widthless = svgs
      .flatMap(stroked)
      .filter((el) => !(Number(el.getAttribute("stroke-width")) > 0))
      .map(describeEl);
    expect(widthless).toEqual([]);
  });

  it("stretches only what has no readable content — the strokes are decoration", () => {
    // preserveAspectRatio="none" distorts glyphs and markers too. These
    // frames are aria-hidden diagrams; if one ever carries text or a
    // <use>d icon, the distortion stops being free.
    for (const svg of svgs) {
      expect({ svg: describeEl(svg), hidden: svg.getAttribute("aria-hidden") }).toEqual({
        svg: describeEl(svg),
        hidden: "true",
      });
      expect(svg.querySelector("text, foreignObject, image, use")).toBeNull();
    }
  });
});
