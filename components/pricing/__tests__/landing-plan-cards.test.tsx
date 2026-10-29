// @vitest-environment jsdom
/**
 * THE LANDING PLAN CARDS: LITE, PRO AND MAX, RENDERED, WITH NO TYPEFORM.
 *
 * Owner, 2026-10-23: *"make sure lite plan is still a thing and shows up on
 * landing page, also get rid of the typeform thing and just show the pricing
 * cards"*. This replaces two suites that rendered the OLD shapes:
 *
 *   · landing-plan-cards-old-plans.test.tsx (2026-10-21): two cards, Pro and
 *     Max, opened by answering the typeform and clicking "See all plans".
 *   · app/__tests__/landing-plan-cards-gated-by-typeform.test.tsx: the cards
 *     did not exist until the form was done.
 *
 * Both asserted that the cards were UNREACHABLE without the typeform. The gate
 * is gone on purpose, so this asserts the inverse by RENDERING: the three
 * cards are in the DOM on first mount, with nothing stored and no click, at
 * the prices `PRICING` carries ($49 / $69 / $99 monthly, $44 / $49 / $79
 * billed yearly), and no credit count appears on any of them.
 *
 * ⚠️ `app/LandingClient.tsx` is a three.js + framer-motion page and mounting
 * the whole of it in jsdom is fragile, so the heavy decorative parts are
 * stubbed; the pricing section, its toggle and the cards are the real ones.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";

import { PRICING } from "@/lib/pricing-display";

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
  const mv = () => ({ set: () => {}, get: () => 0, on: () => () => {} });
  return {
    motion: new Proxy({}, { get: (_t, tag: string) => passthrough(tag) }),
    AnimatePresence: ({ children }: { children?: React.ReactNode }) => children,
    useScroll: () => ({ scrollYProgress: { on: () => () => {}, get: () => 0 } }),
    useTransform: mv,
    useMotionValue: mv,
    useMotionValueEvent: () => {},
    animate: () => ({ stop: () => {}, then: (r: () => void) => r() }),
    useSpring: mv,
    useReducedMotion: () => true,
    useInView: () => true,
  };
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

async function mountLanding() {
  const { default: LandingClient } = await import("@/app/LandingClient");
  render(<LandingClient />);
  return screen.getAllByTestId("plan-card");
}

describe("the landing pricing cards, on first mount", () => {
  it("are Lite, Pro and Max, with nothing answered and nothing clicked", async () => {
    const cards = await mountLanding();
    expect(cards.map((c) => c.id)).toEqual(["plan-lite", "plan-pro", "plan-max"]);
    // No typeform anywhere on the page.
    expect(document.querySelector("[data-flow-screen]")).toBeNull();
    expect(screen.queryByRole("button", { name: /Which plan fits/i })).toBeNull();
    expect(screen.queryByText(/Recommended for you/i)).toBeNull();
  });

  // 2026-10-23 ruling: Lite is $29 a month, or $24 a month billed $288 a year.
  it("print $29 / $69 / $99 a month, with the yearly offer under each", async () => {
    const [lite, pro, max] = (await mountLanding()).map((c) => c.textContent ?? "");
    expect(lite).toContain(`$${PRICING.lite.monthly}`);
    expect(pro).toContain(`$${PRICING.pro.monthly}`);
    expect(max).toContain(`$${PRICING.max.monthly}`);
    expect(lite).toContain("$24/mo billed yearly");
    expect(pro).toContain("$49/mo billed yearly");
    expect(max).toContain("$79/mo billed yearly");
    // And the figures are the owner's, not just whatever PRICING says today.
    expect([PRICING.lite.monthly, PRICING.pro.monthly, PRICING.max.monthly]).toEqual([29, 69, 99]);
    expect([
      PRICING.lite.yearlyMonthly,
      PRICING.pro.yearlyMonthly,
      PRICING.max.yearlyMonthly,
    ]).toEqual([24, 49, 79]);
  });

  it("switch all three cards to the yearly figures with the toggle", async () => {
    await mountLanding();
    fireEvent.click(screen.getByRole("switch", { name: /yearly prices/i }));
    const [lite, pro, max] = screen.getAllByTestId("plan-card").map((c) => c.textContent ?? "");
    expect(lite).toContain("$24");
    expect(lite).toContain("$288 a year");
    expect(pro).toContain("$49");
    expect(pro).toContain("$588 a year");
    expect(max).toContain("$79");
    expect(max).toContain("$948 a year");
  });

  it("say what each plan includes, and print no credit count and nothing boosted", async () => {
    const cards = await mountLanding();
    for (const card of cards) {
      const text = card.textContent ?? "";
      expect(text, card.id).not.toMatch(/credit/i);
      expect(text, card.id).not.toMatch(/boost|phone post|warm|premium/i);
    }
    const [lite, pro, max] = cards.map((c) => c.textContent ?? "");
    // 2026-10-23 ruling: Lite 1 UGC deal and 5 a day; Pro 20 a day.
    // 2026-10-23 (review UI-2): Lite says "posts a day", the same unit as Pro and Max.
    expect(lite).toContain("5 posts a day");
    expect(lite).toContain("1 UGC deal");
    expect(lite).not.toContain("1 UGC deals");
    expect(pro).toContain("20 posts a day");
    expect(lite).toContain("Google Drive batch import");
    expect(lite).toContain("Video editing"); // under "Not included"
    expect(pro).toContain("Video editing done for you");
    expect(pro).toContain("Inspiration library");
    expect(max).toContain("Video editing done for you");
    expect(max).toContain("AI research agent");
    // The posting-rails footnote and the credits `i` are gone.
    expect(document.getElementById("pricing")!.textContent).not.toMatch(
      /Credits are only for editing/i,
    );
    expect(
      document.getElementById("pricing")!.querySelectorAll('button[aria-label*="credit" i]'),
    ).toHaveLength(0);
  });

  it("links each card to its own tier, and Max is the trial entry point", async () => {
    const cards = await mountLanding();
    const hrefs = cards.map((c) => c.querySelector("a")!.getAttribute("href"));
    expect(hrefs).toEqual([
      "/register?plan=lite&interval=monthly",
      "/register?plan=pro&interval=monthly",
      "/register?plan=max&interval=monthly",
    ]);
    expect(cards[0].querySelector("a")!.textContent).toBe("Choose Lite");
    expect(cards[1].querySelector("a")!.textContent).toBe("Choose Pro");
    expect(cards[2].querySelector("a")!.textContent).toBe("Start your free trial");
    expect(cards[2].textContent).toContain("No card required. 7 days free, with 5 edited videos.");
  });
});
