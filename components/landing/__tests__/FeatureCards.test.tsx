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
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import FeatureCards from "../FeatureCards";
import {
  BENTO_COLUMNS,
  FEATURE_CARDS,
  HEADING_LEAD_S,
  WAVE_RISE_PX,
  WAVE_SCALE_FROM,
  WAVE_STEP_S,
  bentoDelay,
  bentoPhase,
  bentoWaveDuration,
  cardPhase,
  entranceDelay,
  waveDuration,
  vignetteScale,
  wellHeight,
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

    // ⛔ NO PIXEL FACE AT EYEBROW SIZE. Owner ruling, 2026-09-03: PP Mondwest
    // only at >=16px, where its pixel grid is actually visible; an 11px
    // eyebrow set in it just reads as an arbitrary serif. The eyebrows are
    // Inter, uppercase, tracked — and there is still exactly one per card.
    expect(container.querySelectorAll(".font-pixel").length).toBe(0);
    const eyebrows = [...container.querySelectorAll(".uppercase")].filter((n) =>
      FEATURE_CARDS.some((c) => c.eyebrow === n.textContent),
    );
    expect(eyebrows.length).toBe(FEATURE_CARDS.length);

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

describe("FeatureCards — the bento", () => {
  /**
   * Owner, 2026-09-03: *"why are the feature cards the same size, if you look
   * on ramp theyre not the same size"*. These are the assertions that keep
   * the answer to that from quietly reverting to a uniform grid — which is
   * exactly what it would do if a future edit dropped the spans, because a
   * 12-column grid with no placement auto-flows into six equal 1-column cells
   * and every screenshot would still show six cards.
   */
  it("is not a uniform grid: the cards take different widths", () => {
    const widths = new Set(FEATURE_CARDS.map((c) => c.span.colSpan));
    expect(widths.size).toBeGreaterThan(2);
  });

  it("has at least one card spanning two rows", () => {
    expect(FEATURE_CARDS.some((c) => c.span.rowSpan === 2)).toBe(true);
  });

  it("tiles the 12 columns exactly, with no gap and no overlap", () => {
    // The real failure mode of a hand-placed bento: a cell that overlaps
    // another (two cards stacked, one invisible) or a hole nothing fills.
    // Walk the occupancy grid rather than trusting the numbers by eye.
    const rows = Math.max(
      ...FEATURE_CARDS.map((c) => c.span.row + c.span.rowSpan - 1),
    );
    const seen = new Map<string, string>();
    for (const c of FEATURE_CARDS) {
      const { col, row, colSpan, rowSpan } = c.span;
      expect(col).toBeGreaterThanOrEqual(1);
      expect(col + colSpan - 1).toBeLessThanOrEqual(BENTO_COLUMNS);
      for (let r = row; r < row + rowSpan; r += 1) {
        for (let x = col; x < col + colSpan; x += 1) {
          const key = `${r}:${x}`;
          expect(seen.get(key)).toBeUndefined();
          seen.set(key, c.id);
        }
      }
    }
    expect(seen.size).toBe(rows * BENTO_COLUMNS);
  });

  it("leads with the two hero cards, for the single-column order", () => {
    // Owner: *"375 = single column with the two hero cards first"*. Below lg
    // the cards FLOW, so the array order is the mobile layout.
    expect(FEATURE_CARDS[0].id).toBe("agent");
    expect(FEATURE_CARDS[1].id).toBe("planner");
    // ...and those two are in fact the widest cards on the top bento row.
    expect(FEATURE_CARDS[0].span.row).toBe(1);
    expect(FEATURE_CARDS[1].span.row).toBe(1);
  });

  it("scales the well to the cell", () => {
    const tall = FEATURE_CARDS.find((c) => c.span.rowSpan === 2)!;
    const wide = FEATURE_CARDS.find(
      (c) => c.span.rowSpan === 1 && c.span.colSpan >= 7,
    )!;
    const narrow = FEATURE_CARDS.find(
      (c) => c.span.rowSpan === 1 && c.span.colSpan <= 4,
    )!;
    expect(wellHeight(tall.span)).toBeGreaterThan(wellHeight(wide.span));
    expect(wellHeight(wide.span)).toBeGreaterThan(wellHeight(narrow.span));
  });

  it("orders the wave by grid position, not by array index", () => {
    // The whole point of `bentoDelay`. `inspiration` is LAST in the array but
    // sits at column 1 of the last row; `planner` is SECOND in the array but
    // sits at column 8 of the first. Index ordering would have inspiration
    // arrive last by a mile; grid ordering puts them close.
    const by = (id: string) =>
      bentoDelay(FEATURE_CARDS.find((c) => c.id === id)!.span);
    expect(by("agent")).toBeLessThan(by("planner"));
    expect(by("agent")).toBeLessThan(by("drive"));
    // `inspiration` is LAST in the array; under index ordering it would
    // arrive dead last. On the bento it sits at row 3 column 1, which is
    // within ONE step of `planner` at row 1 column 8 — near-neighbours on the
    // same diagonal, which is what "ordered by grid position" buys.
    expect(Math.abs(by("inspiration") - by("planner"))).toBeLessThan(
      WAVE_STEP_S,
    );
    // And it is NOT the last card to arrive, which index ordering would force.
    const latest = Math.max(...FEATURE_CARDS.map((c) => bentoDelay(c.span)));
    expect(by("inspiration")).toBeLessThan(latest);
  });

  it("keeps the bento wave the same length as the flowed one", () => {
    // A 12-column axis would spread the wave four times too wide if the
    // column term were not scaled — the far card would still be rising after
    // the near one had settled twice, which reads as two animations.
    const d = bentoWaveDuration(FEATURE_CARDS);
    expect(d).toBeGreaterThan(0.6);
    expect(d).toBeLessThan(1.6);
    expect(bentoWaveDuration([])).toBe(0);
  });

  it("samples a bento phase that is clamped and monotone", () => {
    const span = FEATURE_CARDS[3].span;
    for (const p of [-2, 0, 0.4, 1, 9]) {
      const { opacity, y, scale } = bentoPhase(p, span, FEATURE_CARDS);
      expect(opacity).toBeGreaterThanOrEqual(0);
      expect(opacity).toBeLessThanOrEqual(1);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(scale).toBeLessThanOrEqual(1);
    }
    expect(bentoPhase(0, FEATURE_CARDS[0].span, FEATURE_CARDS).opacity).toBe(0);
    for (const c of FEATURE_CARDS) {
      expect(bentoPhase(1, c.span, FEATURE_CARDS).opacity).toBe(1);
    }
    let last = -1;
    for (let p = 0; p <= 1.0001; p += 0.05) {
      const o = bentoPhase(p, span, FEATURE_CARDS).opacity;
      expect(o).toBeGreaterThanOrEqual(last);
      last = o;
    }
  });
});

describe("FeatureCards — the vignette magnification", () => {
  it("magnifies the miniature in the wide cells and leaves the rest alone", () => {
    // The defect this prevents was VISIBLE and shipped for one commit: a
    // vignette drawn for a ~190px well, dropped unchanged into a 752px hero
    // card, left roughly a third of the well empty and read as a card that
    // had failed to load. Caught from a screenshot, not from a test — so
    // here is the test.
    const by = (id: string) =>
      vignetteScale(FEATURE_CARDS.find((c) => c.id === id)!.span);
    expect(by("agent")).toBeGreaterThan(1);
    expect(by("inspiration")).toBeGreaterThan(1);
    expect(by("planner")).toBeGreaterThan(1);
    // Narrow cards are already the size the vignettes were drawn for.
    expect(by("drive")).toBe(1);
    expect(by("earnings")).toBe(1);
    // The tall card grows its own content, so magnifying would crop the
    // browser chrome out of frame.
    expect(by("portfolio")).toBe(1);
  });

  it("never magnifies so far that the miniature stops being a miniature", () => {
    for (const c of FEATURE_CARDS) {
      expect(vignetteScale(c.span)).toBeGreaterThanOrEqual(1);
      expect(vignetteScale(c.span)).toBeLessThanOrEqual(1.5);
    }
  });
});

describe("FeatureCards — the heading and the real screens", () => {
  it("keeps the heading on one line and drops the sub-line", () => {
    // Owner, 2026-09-03: *"why did you put ugc on a separate line, also remove
    // the subtext"*. `whitespace-nowrap` is what actually holds the line; the
    // old `max-w-[42rem]` cap is what broke it, so its absence is asserted too.
    const { container } = render(<FeatureCards />);
    const h2 = container.querySelector("#feature-cards-heading")!;
    expect(h2.className).toContain("whitespace-nowrap");
    expect(h2.className).not.toContain("max-w-[42rem]");
    // It may still wrap on a narrow phone, and only there.
    expect(h2.className).toContain("max-[900px]:whitespace-normal");
    // The sub-line is deleted, not hidden.
    expect(container.textContent).not.toContain("The rest of Ripple");
  });

  it("shows a real screenshot in every well, with a described alt", () => {
    // ⛔ THE DEFECT THIS PREVENTS SHIPPED ONCE. Owner: *"these animations dont
    // even look like theyre referencing real pages on the site"*. The wells
    // were hand-drawn wireframes made of grey bars. Every card must now carry
    // a capture of the real product, and it must be described — it is a
    // picture of a screen, never decoration.
    const { container } = render(<FeatureCards />);
    const imgs = [...container.querySelectorAll("img")];
    expect(imgs.length).toBeGreaterThanOrEqual(FEATURE_CARDS.length);
    for (const card of FEATURE_CARDS) {
      const hit = imgs.find((i) =>
        (i.getAttribute("src") ?? "").includes(`/landing/features/${card.vignette}.webp`),
      );
      expect(hit, `no real screenshot for ${card.id}`).toBeTruthy();
      expect((hit!.getAttribute("alt") ?? "").length).toBeGreaterThan(8);
    }
  });

  it("ships every screenshot the cards ask for", () => {
    // A card renders perfectly with a hole in it when its src 404s — the same
    // silent failure the brand-ribbon suite guards against for its logos.
    for (const card of FEATURE_CARDS) {
      const f = join(process.cwd(), "public", "landing", "features", `${card.vignette}.webp`);
      expect(existsSync(f), `missing ${f}`).toBe(true);
      // Keep the page light: these are decorative-weight assets on a landing
      // page, and one oversized capture is how that budget goes.
      expect(statSync(f).size).toBeLessThan(300 * 1024);
    }
  });
});
