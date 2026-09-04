/**
 * THE TYPEFORM'S PAGE-LEVEL CONTRACT — the three facts that live in three
 * different files and would otherwise drift apart silently.
 *
 * `app/page.tsx` is a heavy "use client" component (three.js Brain3D,
 * framer-motion, several `ssr:false` dynamic imports), so a full jsdom render
 * is slow and fragile. This follows the repo's static-source guard convention
 * for that file; the component's own behaviour is covered by
 * `components/pricing/__tests__/EarningsFlow.test.tsx`, which renders it.
 *
 * Paths resolve from `process.cwd()`, never `import.meta.url`: this repo's
 * checkout path contains spaces and a file:// URL mangles them.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect } from "vitest";

import { NAV_HEIGHT_PX } from "@/components/pricing/EarningsFlow";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
const page = read("app/LandingClient.tsx");
const css = read("app/globals.css");

const stripComments = (s: string) =>
  s
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^[ \t]*\/\/.*$/gm, "");

const pageCode = stripComments(page);
const cssCode = stripComments(css);

describe("THE FIXED NAV'S HEIGHT IS ONE NUMBER IN THREE PLACES", () => {
  /**
   * The nav is `fixed top-0 inset-x-0 z-50 h-14` — 56px, always on top. A
   * `100svh` stage whose own progress/exit bar is also 56px puts the step
   * counter and the way out UNDERNEATH it at the exact moment a scroll-snap
   * succeeds, which is the worst possible moment for them to disappear.
   *
   * So the stage is `100svh` MINUS the nav, with a matching `scroll-margin-top`
   * and `scroll-padding-top`. Three files have to agree about one number, and
   * nothing else makes them.
   */
  it("agrees across the constant, the nav's own class, and the CSS token", () => {
    expect(NAV_HEIGHT_PX).toBe(56);
    // Tailwind's `h-14` is 3.5rem = 56px.
    expect(pageCode).toMatch(/<nav[\s\S]{0,400}?h-14/);
    // 2026-09-03: the nav is a floating glass pill (owner: "a big round
    // glass morphism pill"), fixed 12px down rather than flush to the top.
    expect(pageCode).toMatch(/<nav[\s\S]{0,400}?fixed top-3/);
    expect(cssCode).toContain("--nav-height: 56px;");
  });

  it("the stage subtracts it from 100svh rather than typing 56 twice", () => {
    const flow = stripComments(read("components/pricing/EarningsFlow.tsx"));
    expect(flow).toContain("calc(100svh - ${NAV_HEIGHT_PX}px - var(--kb-inset, 0px))");
  });
});

describe("⛔ NO SCROLL-JACKING, at the page level", () => {
  it("snaps by PROXIMITY, on the real scroll container, and never mandatory", () => {
    expect(cssCode).toContain("scroll-snap-type: y proximity");
    // ⚠️ `html` ALONE IS DEAD in Firefox and on any page whose `body` has
    // `overflow-x: hidden`, where the root scroller is `body`.
    expect(cssCode).toMatch(/html,\s*\n?\s*body\s*\{[^}]*scroll-snap-type/);
    // Mandatory is a trap, and `scroll-snap-stop: always` is a scroll-jack by
    // another name — it forces a stop at the stage.
    expect(cssCode).not.toContain("scroll-snap-type: y mandatory");
    expect(cssCode).not.toContain("scroll-snap-stop: always");
    expect(cssCode).toContain("scroll-padding-top: var(--nav-height)");
  });

  it("scopes the snap by ALIGNMENT, so no other section on the page snaps", () => {
    // `html` is now a snap container for the whole document. Only the two
    // children that opt in with `scroll-snap-align` actually snap.
    // ⬅️ WAS 1 — the `#plans` block opted in as well. The pricing section and
    // the quiz became one section (owner: *"I told you the pricing section and
    // quiz section should be combined"*), and the cards lost their wrapper's
    // snap point with their id. That is a fix, not a loss: the page's snap
    // belongs to the TYPEFORM STAGE, and a second opt-in on the cards made the
    // two compete for the same gesture — the fight the word stack's docblock
    // explicitly declines to join for the same reason.
    const aligns = (pageCode.match(/scrollSnapAlign/g) ?? []).length;
    expect(aligns).toBe(0); // the stage carries its own, inside the component
  });

  it("EVERY flow duration and delay is a multiple of the reduced-motion token", () => {
    /*
     * ⬅️ WIDENED 2026-09-01. It used to pin one rule's literal text; the
     * transition is now several rules (a directional slide, a three-beat child
     * stagger, the graphic, the rail, the chip pop), and pinning one string
     * would have left the other five free to hard-code a duration.
     *
     * ⚠️ THIS IS THE WHOLE REDUCED-MOTION GUARANTEE. `prefers-reduced-motion`
     * zeroes `--duration-state` at the bottom of globals.css, and a 0ms
     * animation with `both` lands straight on its final frame. That only holds
     * while EVERY timing in the flow block derives from that token — one
     * literal `240ms` and a visitor who asked for no motion gets motion, with
     * nothing else in the app to catch it.
     */
    /*
     * ⬅️ THE SLICE NOW ENDS AT THE DIRECTION FENCE (2026-09-03), and the
     * blocks past it are held to a DIFFERENT and equally explicit rule — see
     * the test below. The three visual directions the owner asked to compare
     * side by side include an ambient loop, and a LOOP cannot honour this
     * rule: an infinite animation at 0ms is not a defined stop, so it needs a
     * real `animation: none` rather than a zeroed duration.
     *
     * ⛔ NOTHING WAS RELAXED FOR THE SHARED FLOW. Every rule that was inside
     * this slice yesterday is still inside it, and still bans a literal.
     */
    const flow = cssCode.slice(
      cssCode.indexOf('[data-flow-screen][data-active="true"]'),
      cssCode.indexOf('[data-flow-direction="signal"]'),
    );
    expect(flow.length).toBeGreaterThan(500); // the slice itself is real
    expect(flow).toMatch(
      /\[data-flow-screen\]\[data-active="true"\]\s*\{[^}]*animation: flow-screen-in/,
    );
    // ⛔ No literal time anywhere in the flow block.
    expect(flow).not.toMatch(/\d+m?s\b/);
    for (const decl of flow.match(/animation(-delay)?:[^;]+;/g) ?? []) {
      expect(decl).toContain("--duration-state");
    }
    expect(cssCode).not.toContain("animation-iteration-count: infinite");
  });

  it("⛳ THE THREE DIRECTIONS' AMBIENT MOTION IS STOPPED OUTRIGHT, NOT ZEROED", () => {
    /*
     * The direction blocks may carry a literal duration, because the one
     * animation among them LOOPS and a looping animation is not stopped by a
     * 0ms duration. The price of that permission is that their motion must be
     * cancelled EXPLICITLY in the reduced-motion block, by selector, with
     * `!important` — which is what this asserts. If a direction ever adds a
     * timing without adding its stop, this fails.
     *
     * ⚠️ TWO OF THE THREE DIRECTIONS DO NOT APPEAR HERE AT ALL, and that is
     * correct: their motion is a `requestAnimationFrame` loop inside a canvas,
     * so CSS cannot stop it. Each reads `prefers-reduced-motion` itself and
     * draws exactly one frame — asserted in
     * `components/pricing/__tests__/EarningsFlow.test.tsx`.
     */
    const directions = cssCode.slice(
      cssCode.indexOf('[data-flow-direction="signal"]'),
      cssCode.indexOf("@media (prefers-reduced-motion: reduce)"),
    );
    expect(directions.length).toBeGreaterThan(500);

    const reduced = cssCode.slice(
      cssCode.indexOf("@media (prefers-reduced-motion: reduce)"),
    );
    for (const selector of ["[data-flow-field]", "[data-morph-rank]"]) {
      expect(directions, `${selector} must exist to be stopped`).toContain(
        selector,
      );
      expect(reduced, `${selector} must be stopped explicitly`).toContain(
        selector,
      );
    }
    expect(reduced).toContain("animation: none !important");
    expect(reduced).toContain("will-change: auto !important");
    // The shared-element morph is a page-wide capture, i.e. motion too.
    expect(reduced).toContain("view-transition-name: none !important");

    // ⛔ AND NOTHING LAYOUT-TRIGGERING IS ANIMATED IN ANY OF THEM. `filter` is
    // legal as a STATIC value here (the blur-stack is painted once) and
    // banned from every transition and keyframe.
    for (const decl of directions.match(/(?:transition|animation):[^;]+;/g) ??
      []) {
      for (const banned of ["width", "height", "top:", "left:", "padding", "margin", "filter"]) {
        expect(decl, `animates ${banned}: ${decl}`).not.toContain(banned);
      }
    }
  });

  it("the transition is DIRECTIONAL, and logical rather than physical", () => {
    // Owner: *"go crazy artistic on animatoins ... for transitions to the next
    // question"*. Direction is the half that carries meaning: forward enters
    // from the trailing edge, Back from the leading one. ⚠️ RTL flips the
    // sign, so "forward" is leftward in Urdu, which is where forward is.
    expect(cssCode).toContain('[data-flow-dir="back"]');
    expect(cssCode).toContain('[dir="rtl"] [data-flow-screen]');
    // ⛔ The reveal never slides: it is all numbers, and a figure must never be
    // mid-transition while someone reads it.
    expect(cssCode).toMatch(
      /\[data-flow-screen="reveal"\]\[data-active="true"\]\s*\{[^}]*--flow-shift:\s*0/,
    );
  });
});

describe("the stage is FULL BLEED and the price block is not behind it", () => {
  const section = page.slice(
    page.indexOf('<section id="pricing"'),
    page.indexOf('{/* (removed: "How we stack up"'),
  );
  const sectionCode = stripComments(section);

  it("extracted a non-trivial section (guards the slice itself)", () => {
    expect(section.length).toBeGreaterThan(1000);
  });

  it("the section itself no longer carries the 1200px column", () => {
    // "Full viewport" was false HORIZONTALLY while the stage sat inside
    // `w-[90vw] max-w-[1200px]`, and nobody had noticed. The clamp moved down
    // onto the heading and the plans block, which still want it.
    //
    // ⚠️ THIS USED TO PIN THE SECTION'S EXACT `className` STRING, which made
    // it fail on any edit to the section tag rather than on the thing it
    // cares about. The RULE is that the section must not re-impose a column
    // on the full-bleed stage, so that is what is asserted now — and the
    // column the two children DO want is `.landing-container`, the page's one
    // gutter/max-width pair (audit D4), not a fourth hand-rolled `max-w`.
    expect(sectionCode).toMatch(/<section id="pricing"[^>]*>/);
    const openTag = sectionCode.slice(
      sectionCode.indexOf('<section id="pricing"'),
      sectionCode.indexOf(">", sectionCode.indexOf('<section id="pricing"')) + 1,
    );
    expect(openTag).not.toMatch(/max-w-|w-\[\d/);
    expect(sectionCode).toContain("landing-container");
  });

  it("ONE anchor for the whole section, and it clears the nav", () => {
    // ⬅️ WAS "#plans exists, is a real anchor target". `#plans` and
    // `#plan-questions` were two ids on two halves of one idea, and having two
    // is what made this read as a separate pricing section — owner: *"I told
    // you the pricing section and quiz section should be combined, where is
    // there a separate section for pricing?"*. There is one anchor now,
    // `#pricing`, and the nav's Pricing link points at it.
    //
    // ⚠️ THE INTENT IS UNCHANGED AND IS WHAT IS ASSERTED: a real, addressable
    // target that does not land under the fixed nav.
    expect(sectionCode).toContain('<section id="pricing" data-landing-anchor>');
    expect(sectionCode).not.toContain('id="plans"');
    expect(sectionCode).not.toContain('id="plan-questions"');
    // ⚠️ THE OFFSET MOVED FROM AN INLINE STYLE TO CSS (2026-09-03, audit E4),
    // and it moved because the inline version was only HALF the fix. The page
    // also sets `scroll-padding-top` on the scroll container — but inside
    // `@media (min-width: 768px) and (min-height: 640px)`, so at 375 NEITHER
    // applied to targets that lacked their own inline style, and anchor jumps
    // parked their target under the 56px nav. `[data-landing-anchor]` in
    // app/globals.css is unconditional and reads the same `--nav-height`
    // token, so this asserts the ATTRIBUTE plus the rule that gives it meaning
    // — an attribute with no CSS behind it would be a silent no-op.
    const css = readFileSync(join(process.cwd(), "app/globals.css"), "utf8");
    expect(css).toMatch(
      // The token OR the pill's 68px clearance, whichever is larger —
      // `--nav-height` is 0 on the landing since the pill (2026-09-03).
      /\[data-landing-anchor\]\s*\{[^}]*scroll-margin-top:\s*max\(var\(--nav-height\),\s*68px\)/,
    );
  });

  it("every card is addressable, so a clip line points at exactly ONE card", () => {
    // On mobile the cards stack, so "Pro posts 60. Max posts 100." with no
    // href is two suggestions and no action.
    expect(sectionCode).toContain("id={`plan-${card.key}`}");
  });

  it("does NOT restate the volume above the cards, and the billing toggle is gone too", () => {
    // ⬅️ INVERTED 2026-09-01: the bridge line above the grid ("You'd post 5 a
    // day…") went — owner: *"get rid of this sectoin since the teypform is
    // covering it"*. The toggle was kept then as the functional half.
    expect(sectionCode).not.toContain("plan.bridge");
    // ⬅️ 2026-09-04. The toggle and the per-card earnings badge went with the
    // owner's ruling on the cards: *"instead of framing it as charging per UGC
    // video, just use the actual price because if they filled out the form
    // they can see the potential earnings they have. They can easily just
    // compare the potential earnings to the cost of the subscription."* Every
    // card prints its monthly price as the big number and its yearly price on
    // the line under it, so nothing is left for a toggle to switch.
    expect(sectionCode).not.toContain("pricing.toggleAria");
    expect(sectionCode).not.toContain('t("pricing.yearly")');
    expect(sectionCode).not.toContain("<PlanEarningsBadge");
    expect(sectionCode).toContain('t("pricing.yearlyBilling"');
  });

  it("the three cards span the section's content width — no max-w on the grid", () => {
    // Owner: *"make them simpler and wider as well"*. The grid is inside
    // .landing-container and is that wide: three equal columns, gap-6.
    const grid = sectionCode.match(/className="[^"]*md:grid-cols-3[^"]*"/)![0];
    expect(grid).toContain("grid-cols-1 md:grid-cols-3 gap-6");
    expect(grid).not.toMatch(/max-w-|mx-auto/);
  });
});

describe("localStorage is the store, and nothing server-side crept back in", () => {
  /**
   * ⚠️ AN OWNER DECISION, NOT AN OVERSIGHT. The plan for this feature
   * recommended a `CreatorEarningsProfile` Prisma model so answers would
   * survive a device change. The owner declined it: *"I want to store it
   * locally, like the answers... if the user has filled it out, that should be
   * on local storage."*
   *
   * The accepted cost is that a creator who answers on a laptop and signs up
   * on a phone is asked again. This test exists so the "fix" for that is a
   * conversation with the owner rather than a quiet refactor.
   */
  it("has no earnings-profile model, route or migration", () => {
    const schema = read("prisma/schema.prisma");
    expect(schema).not.toContain("CreatorEarningsProfile");
    expect(page).not.toContain("/api/creator/earnings-profile");
  });

  it("reads the ONE key, after mount, and never during render", () => {
    // Reading storage during render is a hydration mismatch.
    expect(pageCode).toMatch(/useEffect\(\(\) => \{\s*const saved = readAnswers\(\);/);
    // ⛔ STALE ANSWERS ARE NOT SHOWN AS CURRENT.
    expect(pageCode).toContain("if (saved && !isStale(saved.answeredAt))");
  });
});
