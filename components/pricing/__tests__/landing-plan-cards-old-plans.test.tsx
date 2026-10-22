// @vitest-environment jsdom
/**
 * THE LANDING PLAN CARDS SELL THE OLD PLANS, FROM THE PRICING SEAM.
 *
 * Owner, 2026-10-21: *"revert the prices to the previous versions"*, and on
 * plans: *"Old plans exactly"*. The cards are Pro and Max, priced from
 * `PRICING` (lib/pricing-display.ts) and never typed. Lite is off sale and has
 * no card.
 *
 * ⚠️ THE SEAM IS PINNED TO ITS CONTRACT HERE, NOT READ RAW. `lib/pricing-display.ts`
 * belongs to another unit of the same change (contract S7: SOLD_TIERS Pro and
 * Max; Pro $69/mo or $49/mo billed yearly; Max $99/mo or $79/mo billed
 * yearly). This suite fixes the module to exactly that contract so it proves
 * what the LANDING does with it: it renders those figures, once each per
 * card, and nothing for Lite. Everything else in the module is the real one.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";

import { ANSWERS_KEY } from "@/components/pricing/flow/storage";
import { FLOW_DEFAULTS } from "@/lib/landing/earnings-flow";
import { NEED_DEFAULTS } from "@/components/pricing/flow/recommend";

vi.mock("@/lib/pricing-display", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/pricing-display")>();
  const tier = (monthly: number, yearlyMonthly: number) => ({
    monthly,
    yearlyMonthly,
    yearlyTotal: yearlyMonthly * 12,
    annualDiscountPercent: Math.round((1 - yearlyMonthly / monthly) * 100),
  });
  return {
    ...real,
    SOLD_TIERS: ["pro", "max"] as const,
    PRICING: { pro: tier(69, 49), max: tier(99, 79) },
  };
});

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
  window.localStorage.setItem(
    ANSWERS_KEY,
    JSON.stringify({
      v: 2,
      answers: FLOW_DEFAULTS,
      needs: NEED_DEFAULTS,
      answeredAt: new Date().toISOString(),
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function openCards() {
  const { default: LandingClient } = await import("@/app/LandingClient");
  render(<LandingClient />);
  await waitFor(() =>
    expect(document.querySelector("[data-flow-screen]")).not.toBeNull(),
  );
  fireEvent.click(screen.getByRole("button", { name: /Which plan fits/i }));
  fireEvent.click(screen.getByRole("button", { name: /See all plans/i }));
  return screen.getAllByTestId("plan-card");
}

describe("the landing pricing cards", () => {
  it("are Pro and Max only, at $69 and $99 a month from PRICING", async () => {
    const cards = await openCards();
    expect(cards.map((c) => c.id)).toEqual(["plan-pro", "plan-max"]);
    expect(document.getElementById("plan-lite")).toBeNull();
    const [pro, max] = cards.map((c) => c.textContent ?? "");
    expect(pro).toContain("$69");
    expect(max).toContain("$99");
    // The yearly offer sits under the monthly figure: $49 and $79 a month.
    expect(pro).toContain("$49/mo billed yearly");
    expect(max).toContain("$79/mo billed yearly");
  });

  it("print each price once per card, and nothing boosted or Lite", async () => {
    const cards = await openCards();
    for (const card of cards) {
      const text = card.textContent ?? "";
      expect(text).not.toMatch(/boost|phone post|warm|\bLite\b|premium/i);
    }
    const pro = cards[0].textContent ?? "";
    expect(pro.split("$69").length - 1).toBe(1);
  });

  it("switches both cards to the yearly figures with the toggle", async () => {
    await openCards();
    fireEvent.click(screen.getByRole("switch", { name: /yearly prices/i }));
    const [pro, max] = screen.getAllByTestId("plan-card").map((c) => c.textContent ?? "");
    expect(pro).toContain("$49");
    expect(pro).toContain("$588 a year");
    expect(max).toContain("$79");
    expect(max).toContain("$948 a year");
  });

  it("explains in one line that credits are for editing, with no phone tip", async () => {
    await openCards();
    const section = document.getElementById("pricing")!;
    expect(section.textContent).toContain(
      "Posting is free on every plan. Credits are only for editing.",
    );
    expect(
      section.querySelectorAll('button[aria-label="About phone vs non-phone posting"]'),
    ).toHaveLength(0);
  });
});
