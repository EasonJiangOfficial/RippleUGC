// @vitest-environment jsdom
/**
 * THE TWO NEIGHBOUR PLATES, AND THE WHITE CRESCENT THAT WAS ARGUED AWAY.
 *
 * This band claims it cannot have a seam, and for one build that claim was
 * wrong by exactly one half. Each 160px edge strip paints navy on one side of
 * the liquid curve and leaves the other side transparent. For the 80px of the
 * strip that OVERLAPS a neighbour, transparent really does mean "the neighbour
 * shows through". For the other 80px, which is the band's own padding, there
 * is no neighbour behind it at all: there is `document.body`, `#F7F7F5`.
 *
 * At the top nobody could see it, because the Hall of Fame is `#FFFFFF` and
 * off-white on white is a 1.03:1 hairline. At the bottom a verifier's capture
 * at 1440 measured a bright band up to 15px tall between the navy and the Klein
 * pricing stage, because the pricing section paints no ground of its own and
 * the page put body white where Klein belonged.
 *
 * ⚠️ THE DEFECT WAS INVISIBLE TO EVERY TEST THAT EXISTED, and the docblock
 * that shipped with it explained confidently why it could not happen. So this
 * file pins the two plates by their measured colours. A capture proves the
 * pixels; this proves the plates are still in the tree, which is what a later
 * "simplify the absolutely-positioned layers" pass would quietly remove.
 *
 * It cannot assert the crescent is gone: jsdom composites nothing, has no
 * `svg` geometry and resolves no custom property. That half is a Playwright
 * measurement, recorded in `DESIGN.md` (3186 near-white pixels over the seam
 * rows before, 0 after, at 1440 and at 375).
 */
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import Testimonials from "../Testimonials";
import { EDGE_STRIP, EDGE_VIEW_H } from "../testimonials-liquid";

/** Every absolutely positioned decorative plate the band paints. */
function plates(container: HTMLElement): HTMLElement[] {
  return Array.from(
    container.querySelectorAll<HTMLElement>("div[aria-hidden].absolute"),
  );
}

describe("the testimonial band's seams", () => {
  it("paints a plate in each neighbour's own ground behind the transparent half", () => {
    const { container } = render(<Testimonials />);
    const found = plates(container).map((el) => ({
      top: el.style.top,
      bottom: el.style.bottom,
      size: el.style.blockSize,
      background: el.style.background,
    }));

    // The one above: the Hall of Fame's PAPER, over the INNER 80px of the top
    // strip. `top` is one strip down, not zero: the outer 80px overlaps the
    // neighbour, which paints itself and must not be covered.
    // `#FFFFFF` in the source; jsdom's CSSOM hands back the `rgb()` form, and
    // a custom property is passed through untouched (see the Klein one below),
    // which is why the two assertions do not look alike.
    expect(found).toContainEqual({
      top: `${EDGE_STRIP}px`,
      bottom: "",
      size: `${EDGE_STRIP}px`,
      background: "rgb(255, 255, 255)",
    });

    // The one below: the pricing stage's Klein, over the inner 80px of the
    // bottom strip. Measured `rgb(0, 47, 167)` off the live stage, which is
    // `--landing-blue`; the token is used so the two cannot drift apart.
    expect(found).toContainEqual({
      top: "",
      bottom: `${EDGE_STRIP}px`,
      size: `${EDGE_STRIP}px`,
      background: "var(--landing-blue)",
    });
  });

  it("still insets the navy body by a WHOLE strip, so the plates have room", () => {
    // The two go together: the ground plate stops a full strip short at each
    // end precisely so the curve owns all 160px, and that is the space the
    // neighbour plates fill in behind. Inset by half a strip the body would
    // paint over them and the flat edge of the earlier build would be back.
    const { container } = render(<Testimonials />);
    expect(plates(container)).toContainEqual(
      expect.objectContaining({
        style: expect.objectContaining({
          top: `${EDGE_VIEW_H}px`,
          bottom: `${EDGE_VIEW_H}px`,
        }),
      }),
    );
  });

  it("never covers a neighbour: no plate reaches past the band's own padding", () => {
    // The failure this rules out is the "obvious" fix that was NOT taken:
    // painting the neighbour colour across the whole 160px strip. That would
    // cover the Hall of Fame's last 80px and the pricing stage's first 80px,
    // graticule and all, and it would look right in a capture of the seam and
    // wrong everywhere else.
    const { container } = render(<Testimonials />);
    for (const el of plates(container)) {
      if (!el.style.blockSize) continue; // the body plate is inset, not sized
      expect(Number.parseFloat(el.style.blockSize)).toBeLessThanOrEqual(EDGE_STRIP);
      const offset = el.style.top || el.style.bottom;
      expect(Number.parseFloat(offset)).toBeGreaterThanOrEqual(EDGE_STRIP);
    }
  });
});
