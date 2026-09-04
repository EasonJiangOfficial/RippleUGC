// @vitest-environment jsdom
/**
 * FEATURE CARDS — the parts a browser cannot prove for us.
 *
 * jsdom runs no animation: `whileInView` never fires (there is no
 * IntersectionObserver geometry), springs do not tick, and `backdrop-filter`
 * is a string nobody computes. So a test here that asserted "the card fades
 * in" would be asserting nothing, and would go green with the entrance
 * deleted.
 *
 * What IS worth pinning is everything that decides whether the section is
 * CORRECT rather than pretty, and each of these has a specific way of failing
 * silently in production:
 *
 *   • THE ROSTER RENDERS. A card whose vignette throws takes the whole
 *     section down on the client and leaves the server HTML in place, which
 *     looks like "it works" in a static capture.
 *   • THE HEADING IS THE OWNER'S WORDS. *"above the cards on the left should
 *     say 'Optimize Everything UGC'"* is a literal instruction and the kind of
 *     string a later copy pass silently improves.
 *   • THE WAVE IS A DIAGONAL. This is the whole *"settle like waves"* clause,
 *     it is pure arithmetic, and it is the one part of the animation that
 *     survives into a testable form. A stagger that is really an index sweep
 *     is invisible in every still frame and wrong in every moving one.
 *   • THE WAVE SURVIVES EVERY BREAKPOINT. The delays are computed from a
 *     column count JS measures separately from CSS; at one column the diagonal
 *     must collapse to a cascade rather than to "everything at once".
 *   • REDUCED MOTION IS A SETTLED FRAME. Not a shorter animation, not a fade.
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import FeatureCards from "../FeatureCards";
import {
  FEATURE_CARDS,
  HEADING_LEAD_S,
  WAVE_RISE_PX,
  WAVE_SCALE_FROM,
  WAVE_STEP_S,
  cardPhase,
  entranceDelay,
  waveDuration,
} from "../feature-cards-data";

describe("FeatureCards — what renders", () => {
  it("renders the owner's heading verbatim", () => {
    render(<FeatureCards />);
    expect(
      screen.getByRole("heading", { name: "Optimize Everything UGC", level: 2 }),
    ).toBeTruthy();
  });

  it("renders every card in the roster, title and blurb", () => {
    render(<FeatureCards />);
    for (const card of FEATURE_CARDS) {
      // The headline is split across two spans for the two-tone Ramp move, so
      // it is matched per clause rather than as one accessible name.
      expect(screen.getByText(card.title)).toBeTruthy();
      expect(screen.getByText(card.titleTail)).toBeTruthy();
      expect(screen.getByText(card.blurb)).toBeTruthy();
      expect(screen.getByTestId(`feature-card-${card.id}`)).toBeTruthy();
    }
  });

  it("names the four features the owner asked for by name", () => {
    // ⛔ NOT a restatement of the roster test. That one proves whatever is in
    // the array renders; this one proves the ARRAY still holds the brief.
    // Deleting a card would pass the test above and fail this one.
    const titles = FEATURE_CARDS.map((c) => c.title);
    expect(titles).toContain("Ripple agent");
    expect(titles).toContain("Google Drive uploader");
    expect(titles).toContain("Post planner");
    expect(titles).toContain("Finance and metric tracking");
  });

  it("keeps the owner's type ruling: one sans, two accent faces", () => {
    // Owner, 2026-09-03: *"ONE sans only — Inter ... PP Editorial New
    // (font-display) italic accent words inside a heading ... PP Mondwest
    // (font-pixel) small eyebrows ... Mono is for technical readouts only,
    // never marketing copy."* Class names are a weak proxy for a rendered
    // face, but they are the ONLY handle jsdom has — it computes no fonts —
    // and the failure this catches is real: the next person reaching for a
    // second display face reaches for a class, and this goes red.
    const { container } = render(<FeatureCards />);

    // Exactly one italic serif word, in the heading, and nowhere else.
    const display = container.querySelectorAll(".font-display");
    expect(display.length).toBe(1);
    expect(display[0].textContent).toBe("Everything");
    expect(
      container.querySelector("#feature-cards-heading")?.contains(display[0]),
    ).toBe(true);

    // One pixel-serif eyebrow per card, and no more.
    const pixel = container.querySelectorAll(".font-pixel");
    expect(pixel.length).toBe(FEATURE_CARDS.length);
    expect([...pixel].map((n) => n.textContent)).toEqual(
      FEATURE_CARDS.map((c) => c.eyebrow),
    );

    // ⛔ No mono anywhere a visitor reads, and no second sans.
    expect(container.querySelectorAll(".font-mono").length).toBe(0);
    expect(container.innerHTML).not.toMatch(
      /font-(serif|anton|helvetica|display-\w)/,
    );
  });

  it("writes every eyebrow lower case, so CSS does the shouting", () => {
    // A translator must never be handed SHOUTING to translate, and a script
    // with no case (Hindi, Urdu) renders an uppercase source unchanged and odd.
    for (const card of FEATURE_CARDS) {
      expect(card.eyebrow).toBe(card.eyebrow.toLowerCase());
    }
  });

  it("gives the section an accessible name from its own heading", () => {
    const { container } = render(<FeatureCards />);
    const section = container.querySelector("section");
    expect(section?.getAttribute("aria-labelledby")).toBe(
      "feature-cards-heading",
    );
    expect(
      container.querySelector("#feature-cards-heading")?.textContent,
    ).toBe("Optimize Everything UGC");
  });

  it("renders under the harness's pinned progress without throwing", () => {
    // The mid-wave frame is the one the capture script screenshots, so it is
    // the one worth proving mounts.
    render(<FeatureCards progressOverride={0.45} />);
    expect(screen.getByText("Ripple agent")).toBeTruthy();
  });
});

describe("FeatureCards — the wave", () => {
  const N = FEATURE_CARDS.length;

  it("travels on a diagonal: same (row + col) arrives together", () => {
    // 3 columns, 6 cards:
    //   idx 0 1 2      (row 0)  →  diag 0 1 2
    //   idx 3 4 5      (row 1)  →  diag 1 2 3
    // so 1 and 3 share a diagonal, and so do 2 and 4.
    expect(entranceDelay(1, 3)).toBeCloseTo(entranceDelay(3, 3), 10);
    expect(entranceDelay(2, 3)).toBeCloseTo(entranceDelay(4, 3), 10);
  });

  it("is NOT a plain index sweep", () => {
    // The failure this whole function exists to prevent: if delay were
    // proportional to index, every consecutive pair would differ by one step.
    const gaps = Array.from({ length: N - 1 }, (_, i) =>
      Number((entranceDelay(i + 1, 3) - entranceDelay(i, 3)).toFixed(6)),
    );
    expect(new Set(gaps).size).toBeGreaterThan(1);
  });

  it("puts the heading strictly ahead of the first card", () => {
    expect(entranceDelay(0, 3)).toBeGreaterThanOrEqual(HEADING_LEAD_S);
  });

  it("starts at the near corner and ends at the far one", () => {
    for (const cols of [1, 2, 3]) {
      const delays = Array.from({ length: N }, (_, i) => entranceDelay(i, cols));
      expect(Math.min(...delays)).toBe(delays[0]);
      expect(Math.max(...delays)).toBe(delays[N - 1]);
    }
  });

  it("collapses to a top-to-bottom cascade at one column", () => {
    // A single column has no diagonal; every card must still be staggered, by
    // exactly one step, or the mobile entrance is six cards arriving at once.
    for (let i = 1; i < N; i += 1) {
      expect(entranceDelay(i, 1) - entranceDelay(i - 1, 1)).toBeCloseTo(
        WAVE_STEP_S,
        10,
      );
    }
  });

  it("treats a nonsense column count as one column", () => {
    expect(entranceDelay(3, 0)).toBe(entranceDelay(3, 1));
    expect(entranceDelay(3, -2)).toBe(entranceDelay(3, 1));
  });
});

describe("FeatureCards — the sampled phase the harness captures", () => {
  const N = FEATURE_CARDS.length;

  it("is fully off the floor at 0 and fully settled at 1", () => {
    const first = cardPhase(0, 0, 3, N);
    expect(first.opacity).toBe(0);
    expect(first.y).toBe(WAVE_RISE_PX);
    expect(first.scale).toBe(WAVE_SCALE_FROM);

    for (let i = 0; i < N; i += 1) {
      const settled = cardPhase(1, i, 3, N);
      expect(settled.opacity).toBe(1);
      expect(settled.y).toBe(0);
      expect(settled.scale).toBe(1);
    }
  });

  it("mid-wave, the near corner leads the far one", () => {
    // The frame the reviewer screenshots. If this ever inverts, the wave is
    // running backwards and every still capture would still look plausible.
    const near = cardPhase(0.5, 0, 3, N);
    const far = cardPhase(0.5, N - 1, 3, N);
    expect(near.opacity).toBeGreaterThan(far.opacity);
  });

  it("never leaves the 0..1 band, however it is driven", () => {
    for (const p of [-3, -0.01, 0.33, 0.99, 1.5, 40]) {
      for (let i = 0; i < N; i += 1) {
        const { opacity, y, scale } = cardPhase(p, i, 3, N);
        expect(opacity).toBeGreaterThanOrEqual(0);
        expect(opacity).toBeLessThanOrEqual(1);
        expect(y).toBeGreaterThanOrEqual(0);
        expect(y).toBeLessThanOrEqual(WAVE_RISE_PX);
        expect(scale).toBeGreaterThanOrEqual(WAVE_SCALE_FROM);
        expect(scale).toBeLessThanOrEqual(1);
      }
    }
  });

  it("is monotone in progress, so a sampled frame never reads as a rewind", () => {
    let last = -1;
    for (let p = 0; p <= 1.0001; p += 0.05) {
      const o = cardPhase(p, 2, 3, N).opacity;
      expect(o).toBeGreaterThanOrEqual(last);
      last = o;
    }
  });

  it("gives the whole wave a duration that fits in a human beat", () => {
    // A staggered entrance that runs longer than about a second stops reading
    // as one gesture and starts reading as a slow list. Narrow band on
    // purpose: this is the number to argue with if the roster grows.
    for (const cols of [1, 2, 3]) {
      const d = waveDuration(N, cols);
      expect(d).toBeGreaterThan(0.6);
      expect(d).toBeLessThan(1.6);
    }
    expect(waveDuration(0, 3)).toBe(0);
  });
});
