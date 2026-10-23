// @vitest-environment jsdom
/**
 * THE LANDING PRICING SECTION IS THE PLAN CARDS — asserted by RENDERING.
 *
 * ⬅️ RULING REVERSED, 2026-10-23. This file used to be
 * landing-plan-cards-gated-by-typeform.test.tsx and pinned that no card
 * existed until the earnings questionnaire was finished. Owner, 2026-10-23:
 * *"get rid of the typeform thing and just show the pricing cards"*, then
 * *"remove the typeform from everywhere"*. So the cards now render for every
 * visitor, and nothing the questionnaire fed (the "Recommended for you" tag,
 * the earnings badge) appears even with answers saved from before.
 *
 * ⚠️ IT MOUNTS THE PRICING SECTION'S REAL DEPENDENCIES. `app/LandingClient.tsx`
 * is a three.js + framer-motion page, so the decorative parts are stubbed and
 * the cards are the real ones.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { ANSWERS_KEY } from "@/components/pricing/flow/storage";
import { FLOW_DEFAULTS } from "@/lib/landing/earnings-flow";
import { NEED_DEFAULTS } from "@/components/pricing/flow/recommend";
import { PRICING } from "@/lib/pricing-display";

/* ── The decorative half of the page, stubbed ──────────────────────────── */
vi.mock("next/dynamic", () => ({
  default: () => {
    const Stub = () => null;
    Stub.displayName = "DynamicStub";
    return Stub;
  },
}));
vi.mock("framer-motion", async () => {
  const React = await import("react");
  const passthrough = (tag: string) =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    React.forwardRef<HTMLElement, any>(function M(props, ref) {
      const {
        initial: _i,
        animate: _a,
        exit: _e,
        variants: _v,
        whileInView: _w,
        whileHover: _wh,
        whileTap: _wt,
        viewport: _vp,
        transition: _t,
        layout: _l,
        layoutId: _lid,
        style,
        ...rest
      } = props;
      return React.createElement(tag, { ...rest, ref, style });
    });
  return {
    motion: new Proxy({}, { get: (_t, tag: string) => passthrough(tag) }),
    AnimatePresence: ({ children }: { children?: React.ReactNode }) => children,
    useScroll: () => ({ scrollYProgress: { on: () => () => {}, get: () => 0 } }),
    // A MotionValue-shaped stub, not a bare 0: `StatementWaves` reads
    // `exit.get()` in an effect (2026-09-03), and a number has no `.get`.
    useTransform: () => ({ set: () => {}, get: () => 0, on: () => () => {} }),
    useMotionValue: () => ({ set: () => {}, get: () => 0, on: () => () => {} }),
    /**
     * ⬅️ ADDED 2026-09-03, and it is a MOCK GAP being closed, not an
     * assertion being relaxed. `app/LandingClient.tsx` now mounts
     * `<BrandRibbon />`, which subscribes to its own scroll progress with
     * `useMotionValueEvent`; this mock did not export it, so every case below
     * died on "No `useMotionValueEvent` export is defined on the
     * `framer-motion` mock" before reaching a single expectation.
     *
     * A no-op is the right shape here: this suite is about whether the plan
     * cards render before the typeform is finished, and it deliberately fakes
     * the whole motion layer (`useScroll` reports 0 forever, `useTransform`
     * returns 0) so that nothing on the page depends on a real scroll
     * position. Subscribing to a value that never changes has nothing to
     * deliver.
     */
    useMotionValueEvent: () => {},
    // Same mock-gap class, 2026-09-03: `<FeatureCards />` drives its counters
    // with `animate(motionValue, to)`. A no-op that reports "finished" is the
    // right shape for a suite that fakes the whole motion layer.
    animate: () => ({ stop: () => {}, then: (r: () => void) => r() }),
    useSpring: () => ({ set: () => {}, get: () => 0, on: () => () => {} }),
    useReducedMotion: () => true,
    useInView: () => true,
  };
});

/** The plan cards' own text, and only theirs (`id="plan-pro"`, `id="plan-max"`). */
const planCards = () =>
  Array.from(document.querySelectorAll('[id^="plan-"]'))
    .map((el) => el.textContent ?? "")
    .join(" ");

async function renderLanding() {
  const { default: LandingClient } = await import("@/app/LandingClient");
  render(<LandingClient />);
  await screen.findAllByTestId("plan-card");
}

const savedAnswers = (answeredAt: string) =>
  JSON.stringify({
    v: 2,
    answers: FLOW_DEFAULTS,
    needs: NEED_DEFAULTS,
    answeredAt,
  });

beforeEach(() => {
  window.localStorage.clear();
  vi.stubGlobal("matchMedia", (q: string) => ({
    matches: false,
    media: q,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    onchange: null,
    dispatchEvent: () => false,
  }));
  // jsdom implements no SVG geometry, and the hero's stroke-dash animation
  // calls it in an effect. A length is all it needs.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (window.SVGElement.prototype as any).getTotalLength ??= () => 100;
  window.IntersectionObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
    root = null;
    rootMargin = "";
    thresholds = [];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any;
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the landing shows the plan cards directly (no questionnaire)", () => {
  it("a first-time visitor sees both cards with their prices, and no question", async () => {
    await renderLanding();

    expect(screen.getAllByTestId("plan-card")).toHaveLength(2);
    expect(planCards()).toContain(`$${PRICING.pro.monthly}`);
    expect(planCards()).toContain(`$${PRICING.max.monthly}`);
    expect(screen.getByText("Choose Pro")).toBeTruthy();
    // No questionnaire screen, no question, no earnings badge.
    expect(document.querySelector("[data-flow-screen]")).toBeNull();
    expect(screen.queryByText("How many videos do you make in a day?")).toBeNull();
    expect(document.body.textContent).not.toMatch(/You'd make|Make up to/);
    // Kept from the gated era: no inheritance preamble, no Lite card.
    expect(document.body.textContent).not.toMatch(/Everything in (Lite|Pro)/);
    expect(document.body.textContent).not.toMatch(/Choose Lite/);
  });

  it("answers saved before 2026-10-23 change nothing: no recommendation, no badge, no question", async () => {
    window.localStorage.setItem(ANSWERS_KEY, savedAnswers(new Date().toISOString()));
    await renderLanding();

    expect(screen.getAllByTestId("plan-card")).toHaveLength(2);
    expect(screen.queryByTestId("plan-recommended")).toBeNull();
    expect(document.querySelector("[data-flow-screen]")).toBeNull();
    expect(screen.queryByRole("button", { name: /Start over/i })).toBeNull();
    expect(document.body.textContent).not.toMatch(/You'd make|Make up to|numbers you gave us/);
  });

  it("stale saved answers render the same cards", async () => {
    const longAgo = new Date(Date.now() - 400 * 24 * 60 * 60 * 1000);
    window.localStorage.setItem(ANSWERS_KEY, savedAnswers(longAgo.toISOString()));
    await renderLanding();

    expect(screen.getAllByTestId("plan-card")).toHaveLength(2);
    expect(document.querySelector("[data-flow-screen]")).toBeNull();
  });
});

/* Review findings F5–F7 on the 2026-10-23 "remove the typeform from everywhere"
 * hotfix: the landing must not keep the questionnaire's leftovers. */
describe("the landing keeps no questionnaire leftovers", () => {
  const source = readFileSync(join(process.cwd(), "app/LandingClient.tsx"), "utf8");

  it("does not import the questionnaire module (CreditsTip comes from its own file)", () => {
    expect(source).not.toMatch(/from "@\/components\/pricing\/EarningsFlow"/);
    expect(source).toContain('from "@/components/pricing/CreditsTip"');
  });

  it("computes no earnings figure it never shows", () => {
    expect(source).not.toMatch(/computePlanEarnings|maxEarnings/);
  });

  it("the billing toggle sits on the band's own top padding, with no extra margin", async () => {
    await renderLanding();
    const row = screen.getByText("Monthly").parentElement as HTMLElement;
    expect(row.className).not.toMatch(/(^|\s)mt-/);
  });
});
