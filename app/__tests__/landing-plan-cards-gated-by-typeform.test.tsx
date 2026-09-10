// @vitest-environment jsdom
/**
 * THE PLAN CARDS DO NOT EXIST UNTIL THE FORM IS DONE — asserted by RENDERING,
 * not by reading the source.
 *
 * ═══ WHY THIS FILE EXISTS BESIDE THE SOURCE GUARDS ════════════════════════
 * Owner, 2026-09-03, for the THIRD time: *"When I scroll down from the type
 * form on the landing page, I see the cards. I see the pricing cards. That
 * should not be happening. I should only see it after the form has been
 * done."*
 *
 * The conditional render added in `b55b5955d` was never broken, and the
 * source guards that pin it (app/__tests__/landing-pricing-lite-tier.test.ts,
 * "…AND ONLY THEN, THE PRICE") were all green while he was looking at the
 * bug. They read the FILE. They cannot see that `flowAnswers` gets restored
 * from `localStorage` on mount while `<EarningsFlow />` is mounted with no
 * props and opens on QUESTION ONE — an unanswered form with fully priced
 * cards underneath it. Only a render sees that, so this renders.
 *
 * ⚠️ IT MOUNTS THE PRICING SECTION'S REAL DEPENDENCIES. `app/LandingClient.tsx`
 * is a three.js + framer-motion page and mounting the whole of it in jsdom is
 * the fragility the sibling guards were written to avoid — so the heavy,
 * decorative parts are stubbed and the flow, the gate and the cards are the
 * real ones.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";

import { ANSWERS_KEY } from "@/components/pricing/flow/storage";
import { FLOW_DEFAULTS } from "@/lib/landing/earnings-flow";
import { NEED_DEFAULTS } from "@/components/pricing/flow/recommend";
import { PRICING } from "@/lib/pricing-display";

/* ── The decorative half of the page, stubbed ──────────────────────────── */
// The landing page reads the answer store scoped to the signed-in creator, so
// it calls useSession(). These tests mount LandingClient in isolation, outside
// the root layout's <AuthProvider>, where next-auth throws rather than
// returning "unauthenticated". Mocking it as a LOGGED-OUT visitor keeps every
// assertion below meaning exactly what it meant before: an anonymous visitor
// reading the anonymous key.
vi.mock("next-auth/react", () => ({
  useSession: () => ({ data: null, status: "unauthenticated" as const }),
}));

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

/**
 * Every price the cards print. Scoped to the pricing section — the hero copy
 * elsewhere on the page quotes a base pay per video, and that is not a plan
 * price.
 *
 * ⬅️ THESE USED TO READ `#plans` AND `#plan-questions`, TWO IDS ON TWO HALVES
 * OF WHAT IS NOW ONE SECTION. The owner merged them — *"I told you the pricing
 * section and quiz section should be combined, where is there a separate
 * section for pricing?"* — so there is one `#pricing` and the flow no longer
 * sits in a wrapper of its own.
 *
 * ⚠️ THE FLOW IS FOUND BY `[data-flow-screen]`, WHICH IS ITS OWN HOOK, NOT A
 * NEW ONE INVENTED HERE. `components/pricing/EarningsFlow.tsx` puts it on
 * every screen it renders (the question steps and the reveal alike), so this
 * keeps working whichever face the flow is wearing — which is precisely what
 * these three tests are about.
 */
const PRICE_TEXT = /\$\d/;
/**
 * The PLAN CARDS' own text, and only theirs.
 *
 * ⚠️ NOT the whole `#pricing` section, which would be the obvious reading of
 * "the pricing section" and is wrong for the same reason the old `#plans`
 * scope existed: the FLOW is inside this section now, and the flow legitimately
 * prints dollar amounts — it asks what a creator is paid per video and echoes
 * the monthly total back. A base pay per video is not a plan price, so a whole
 * -section scope would fail this guard on copy it is not about.
 *
 * The cards address themselves (`id="plan-lite"` and friends, which the
 * reveal's per-tier links point at), so they are their own scope and no
 * wrapper id has to be reintroduced to give them one.
 */
const planCards = () =>
  Array.from(document.querySelectorAll('[id^="plan-"]'))
    .map((el) => el.textContent ?? "")
    .join(" ");
const plansSection = planCards;
/**
 * ⚠️ THE **ACTIVE** SCREEN, NOT THE FIRST ONE. `EarningsFlow` keeps every
 * screen mounted and marks one `data-active="true"`, so a bare
 * `querySelector("[data-flow-screen]")` always returns QUESTION ONE — which
 * would make "the form opened on the reveal" unprovable, and that is exactly
 * the defect the last assertion in this file exists to catch.
 */
const flowStage = () =>
  document.querySelector('[data-flow-screen][data-active="true"]')
    ?.textContent ?? "MISSING active [data-flow-screen]";

async function renderLanding() {
  const { default: LandingClient } = await import("@/app/LandingClient");
  render(<LandingClient />);
  // The boot effect reads localStorage and only THEN mounts the flow, so a
  // rendered flow screen is the signal that the section has settled into
  // whichever state the store put it in.
  await waitFor(() =>
    expect(document.querySelector("[data-flow-screen]")).not.toBeNull(),
  );
}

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

describe("the landing plan cards are gated on the typeform being COMPLETE", () => {
  it("renders no plan card, and no price, with no saved answers", async () => {
    await renderLanding();

    // The gate's own face is what stands there instead.
    // ⬅️ 2026-09-04: `plan-inherit-line` ("Everything in Lite, plus:") is gone
    // with the owner's ruling (*"so much reiteration … It's so wordy"*); the
    // cards themselves (`plan-card`) are the marker now.
    expect(screen.queryAllByTestId("plan-card")).toHaveLength(0);
    expect(plansSection()).not.toMatch(PRICE_TEXT);
    // ⬅️ THIS USED TO ASSERT THE GATE BAND'S "Take me to the questions" LINK.
    // The band is deleted: the pricing section and the quiz are one section
    // now, so the unfinished FORM is what stands in that space and there is
    // nothing to link ACROSS — reaching the section is reaching the flow.
    //
    // ⚠️ THE OBLIGATION THE LINK EXISTED FOR IS THEREFORE ASSERTED DIRECTLY:
    // the space is not blank, and a visitor who has not answered can actually
    // see the thing they are supposed to answer.
    expect(document.querySelector("[data-flow-screen]")).not.toBeNull();
    expect(flowStage().trim().length).toBeGreaterThan(0);
    // Not hidden — ABSENT. `hidden`/`aria-hidden` would still be in the DOM
    // and still be tab-stopped, which satisfies a screenshot and none of the
    // instruction.
    expect(document.body.textContent).not.toMatch(/Choose (Lite|Pro)/);
  });

  it("renders the cards on load when the answers are already saved", async () => {
    window.localStorage.setItem(
      ANSWERS_KEY,
      // `v: 2` with `needs`: since the plan chapter landed, a `v: 1` payload
      // is an INCOMPLETE run (it predates the plan questions) and readAnswers
      // discards it — so a v1 fixture here would be testing the stale/locked
      // branch, not the "already saved" one.
      JSON.stringify({
        v: 2,
        answers: FLOW_DEFAULTS,
        needs: NEED_DEFAULTS,
        answeredAt: new Date().toISOString(),
      }),
    );

    await renderLanding();

    /*
     * ⛳ 2026-09-04 — THE CARDS ARE A STEP, SO "COMPLETE" IS NO LONGER ENOUGH
     * ON ITS OWN. Owner, on the reveal's top-right button: *"Why is there a
     * button to go to the prices of the plans when, legit, the pricing cards
     * are right under the thing? Either make it a separate page or a separate
     * step after the conclusion where the pricing cards reveal themselves..."*
     * The result chapter is three beats now — the realisation, the plan, then
     * the cards — so a returning visitor with saved answers opens on the
     * REALISATION, and the cards appear when they walk to the third beat.
     *
     * ⛔ THE GATE IS UNCHANGED AND IS STILL WHAT THIS FILE IS ABOUT: the cards
     * never exist before the form is complete. What this case now proves is
     * stronger — complete AND on the beat that shows them.
     */
    expect(
      document.querySelector('[data-flow-screen][data-active="true"]')
        ?.getAttribute("data-flow-result"),
    ).toBe("jump");
    expect(screen.queryAllByTestId("plan-card")).toHaveLength(0);
    expect(plansSection()).not.toMatch(PRICE_TEXT);

    // Two Nexts, and the cards reveal themselves.
    fireEvent.click(screen.getByRole("button", { name: /Which plan fits/i }));
    fireEvent.click(screen.getByRole("button", { name: /See all plans/i }));
    expect(
      document.querySelector('[data-flow-screen][data-active="true"]')
        ?.getAttribute("data-flow-result"),
    ).toBe("cards");

    // All three cards mounted, each with its ACTUAL PRICE as the big number
    // (owner, 2026-09-04: *"just use the actual price"*), and no inheritance
    // preamble anywhere.
    expect(await screen.findAllByTestId("plan-card")).toHaveLength(3);
    expect(plansSection()).toContain(`$${PRICING.lite.monthly}`);
    expect(plansSection()).toContain(`$${PRICING.pro.monthly}`);
    expect(plansSection()).toContain(`$${PRICING.max.monthly}`);
    expect(document.body.textContent).not.toMatch(/Everything in (Lite|Pro)/);
    expect(document.body.textContent).toMatch(/Choose Lite/);

    // ⚠️ THE HALF THAT WAS ACTUALLY BROKEN once: the cards unlocked correctly
    // and the form beside them still opened on QUESTION ONE, so the section
    // showed an unanswered form above a fully priced set of cards.
    //
    // Two legs, because they fail differently:
    //   · the ACTIVE screen is the result chapter — this is what says the flow
    //     did not open on question one;
    //   · "Start over" is a real CONTROL, and it renders only on the chapter —
    //     this is what says the visitor can get back to the form. It sits in
    //     the flow's chrome rather than inside the screen element, which is
    //     why it is queried by role and not read out of `flowStage()`.
    expect(
      document.querySelector('[data-flow-screen][data-active="true"]')
        ?.getAttribute("data-flow-screen"),
    ).toBe("reveal");
    expect(
      screen.getByRole("button", { name: /Start over/i }),
    ).toBeInTheDocument();
  });

  it("⛔ shows NO card on the first two beats, even with the form complete", () => {
    /*
     * The narrow property the step split creates, asserted on its own so a
     * later "just render them under the reveal again" is a red test rather
     * than a quiet revert. Owner: *"a separate step after the conclusion where
     * the pricing cards reveal themselves"* — a step you can be BEFORE.
     */
    window.localStorage.setItem(
      ANSWERS_KEY,
      JSON.stringify({
        v: 2,
        answers: FLOW_DEFAULTS,
        needs: NEED_DEFAULTS,
        answeredAt: new Date().toISOString(),
      }),
    );
    return renderLanding().then(() => {
      expect(screen.queryAllByTestId("plan-card")).toHaveLength(0);
      fireEvent.click(screen.getByRole("button", { name: /Which plan fits/i }));
      expect(screen.queryAllByTestId("plan-card")).toHaveLength(0);
      expect(plansSection()).not.toMatch(PRICE_TEXT);
      fireEvent.click(screen.getByRole("button", { name: /See all plans/i }));
      expect(screen.queryAllByTestId("plan-card")).toHaveLength(3);
    });
  });

  it("does NOT show the cards over an unanswered form when the saved set is STALE", async () => {
    // The stale branch keeps the badges generic, so it must keep the cards
    // locked too — otherwise it rebuilds the exact disagreement above.
    const longAgo = new Date(Date.now() - 400 * 24 * 60 * 60 * 1000);
    window.localStorage.setItem(
      ANSWERS_KEY,
      JSON.stringify({
        v: 2,
        answers: FLOW_DEFAULTS,
        needs: NEED_DEFAULTS,
        answeredAt: longAgo.toISOString(),
      }),
    );

    await renderLanding();

    expect(screen.queryAllByTestId("plan-card")).toHaveLength(0);
    expect(plansSection()).not.toMatch(PRICE_TEXT);
    // ⬅️ THIS USED TO ASSERT THE GATE BAND'S "Take me to the questions" LINK.
    // The band is deleted: the pricing section and the quiz are one section
    // now, so the unfinished FORM is what stands in that space and there is
    // nothing to link ACROSS — reaching the section is reaching the flow.
    //
    // ⚠️ THE OBLIGATION THE LINK EXISTED FOR IS THEREFORE ASSERTED DIRECTLY:
    // the space is not blank, and a visitor who has not answered can actually
    // see the thing they are supposed to answer.
    expect(document.querySelector("[data-flow-screen]")).not.toBeNull();
    expect(flowStage().trim().length).toBeGreaterThan(0);
  });
});
