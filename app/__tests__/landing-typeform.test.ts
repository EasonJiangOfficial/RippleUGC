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
     * ⬅️ THE SLICE ENDS AT THE WATER BLOCK NOW (2026-09-04), AND IT GOT
     * STRICTER RATHER THAN LOOSER. It used to stop at the first direction
     * fence, and the three direction blocks past it were held to a separate
     * rule because one of them LOOPED — an infinite animation at 0ms is not a
     * defined stop. The owner cut all three (*"For this typeform can you get
     * rid of these weird graphs?"*), so there is no looping CSS in the flow at
     * all any more, and the exemption they needed went with them.
     *
     * ⛔ NOTHING WAS RELAXED FOR THE SHARED FLOW. Every rule that was inside
     * this slice is still inside it, and still bans a literal.
     */
    const flow = cssCode.slice(
      cssCode.indexOf('[data-flow-screen][data-active="true"]'),
      cssCode.indexOf("[data-flow-ground] {"),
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

  it("⛳ THE GROUND CYCLE IS ON THE SAME TOKEN, AND THE CANVAS IS STOPPED BY NAME", () => {
    /*
     * ⬅️ REPLACES "THE THREE DIRECTIONS' AMBIENT MOTION IS STOPPED OUTRIGHT"
     * (2026-09-04). That test policed an exemption the three ambience skins
     * needed because one of them looped; the owner cut all three, so the
     * exemption is gone and the block that follows the shared flow is now held
     * to the SAME no-literal rule as the rest of it (see the test above, whose
     * slice was extended to cover this block's neighbours).
     *
     * What still needs its own assertion is the half CSS cannot do: the water
     * is a `requestAnimationFrame` loop inside a canvas, so a zeroed
     * `--duration-state` does not stop it. The component reads the media query
     * itself and draws exactly one frame — asserted in
     * `components/pricing/__tests__/EarningsFlow.test.tsx`. This is the CSS
     * half: the ground stops crossfading, and no compositor layer is retained.
     */
    const water = cssCode.slice(
      cssCode.indexOf("[data-flow-ground] {"),
      cssCode.indexOf("@media (prefers-reduced-motion: reduce)"),
    );
    expect(water.length).toBeGreaterThan(500);

    // ⛔ ALL FOUR QUESTION GROUNDS ARE DECLARED, none inherited. Klein blue,
    // then the owner's "darker blue, a lighter blue, or white". Index 0 used
    // to declare nothing and inherit the mount's plate, which made steps 0 and
    // 1 the same colour on /pricing/decide (measured: `rgb(2, 9, 58)` twice).
    // Only the REVEAL inherits, through `home`, which declares nothing so each
    // surface keeps its own plate where the money is.
    expect(water).toContain('[data-flow-ground="0"]');
    expect(water).toContain('[data-flow-ground="1"]');
    expect(water).toContain('[data-flow-ground="2"]');
    expect(water).toContain('[data-flow-ground="3"]');
    expect(water).not.toContain('[data-flow-ground="home"]');
    // Each ground re-declares the ink with the plate, because two of the four
    // are LIGHT and white text on them is under 2:1. A ground that moved
    // `--loud` without moving `--loud-text` would ship unreadable questions.
    for (const g of ["0", "1", "2", "3"]) {
      const block = water.slice(
        water.indexOf(`[data-flow-ground="${g}"]`),
        water.indexOf("}", water.indexOf(`[data-flow-ground="${g}"]`)),
      );
      expect(block, `ground ${g} repaints the plate`).toContain("--loud:");
      expect(block, `ground ${g} repaints the ink`).toContain("--loud-text:");
      expect(block, `ground ${g} repaints the muted rung`).toContain("--loud-muted:");
      expect(block, `ground ${g} repaints the accent`).toContain("--loud-link:");
    }

    /*
     * ⛳ THE STICKY BACK/NEXT BAR IS PAINTED FROM THE SAME RING AS THE PLATE.
     *
     * ⬅️ ADDED 2026-09-04 AFTER A MEASURED SEAM, REWRITTEN THE SAME DAY. The
     * bar was painted from `--loud`, which each `[data-flow-ground="N"]`
     * re-declares — and a custom property is NOT interpolated, so the bar
     * resolved the destination colour in one frame while the section behind
     * it crossfaded. On /pricing/decide, sampled: t=53ms bar rgb(2, 9, 58) /
     * section rgb(0, 47, 167); the section did not arrive until t=752ms.
     *
     * The plate no longer crossfades: the next colour arrives as ONE ring
     * (`[data-flow-ring]`) expanding from the chosen answer. So the bar's
     * `::after` is that ring's colour, `clip-path`-ed to the ring's own circle
     * in the bar's coordinates and animated on the SAME token and the SAME
     * keyframe percentages. ⛔ DERIVED, NOT COPIED: a literal here is how the
     * bar's circle and the plate's drift apart again.
     */
    expect(water).toContain("[data-flow-bar]");
    expect(water).toContain("[data-flow-ring] {");
    expect(water).toContain("[data-flow-plate] {");
    const bar = water.slice(
      water.indexOf("[data-flow-run] [data-flow-bar]::after {"),
      water.indexOf("}", water.indexOf("[data-flow-run] [data-flow-bar]::after {")),
    );
    expect(bar).toContain("animation: flow-bar-ring-in");
    expect(bar).toContain("var(--duration-state)");
    expect(bar).not.toMatch(/\d+m?s\b/);
    expect(water).toMatch(/@keyframes flow-bar-ring-in \{[\s\S]*?clip-path: circle\(/);
    // ⛔ And no `background-color` transition on the ground: the colour is the
    // ring, or it is two clocks again.
    expect(water).not.toMatch(/transition:[^;]*background-color/);

    const reduced = cssCode.slice(
      cssCode.indexOf("@media (prefers-reduced-motion: reduce)"),
    );
    expect(reduced).toContain("[data-flow-ground]");
    // The bar stops crossfading with the ground it belongs to, not a beat after.
    expect(reduced).toContain("[data-flow-bar]");
    expect(reduced).toContain("[data-flow-water]");
    expect(reduced).toContain("will-change: auto !important");

    // ⛔ THE DELETED DIRECTIONS STAY DELETED. Their selectors reappearing means
    // a skin came back without the loop-cancelling rules it needs.
    expect(cssCode).not.toContain("[data-flow-direction");
    expect(cssCode).not.toContain("[data-morph-rank]");
    expect(cssCode).not.toContain("[data-flow-field]");
    expect(cssCode).not.toContain("[data-flow-graphic]");

    // ⛔ AND NOTHING LAYOUT-TRIGGERING IS ANIMATED. `filter` is banned from
    // every transition and keyframe here (an animated blur is a per-frame
    // raster, which is the jank the discipline forbids).
    for (const decl of water.match(/(?:transition|animation):[^;]+;/g) ?? []) {
      for (const banned of ["width", "height", "top:", "left:", "padding", "margin", "filter"]) {
        expect(decl, `animates ${banned}: ${decl}`).not.toContain(banned);
      }
    }
  });

  it("the transition is DIRECTIONAL: Back drains the ring it filled", () => {
    // Owner: *"go crazy artistic on animatoins ... for transitions to the next
    // question"*. Direction is the half that carries meaning. ⬅️ It USED to be
    // a horizontal slide whose sign RTL flipped; the move is vertical now (the
    // screens surface from below, where the water is, in both directions) and
    // has no physical side to flip, so the `[dir="rtl"]` rule went with it.
    // What Back reverses is the ring: it drains into the button instead of
    // flooding out of the answer.
    expect(cssCode).toContain('[data-flow-dir="back"] [data-flow-ring]');
    expect(cssCode).toContain("@keyframes flow-ring-out");
    expect(cssCode).toContain('[data-flow-run][data-flow-dir="back"] [data-flow-bar]::after');
    expect(cssCode).not.toContain("translate3d(var(--flow-shift");
    // ⛔ The reveal never moves: it is all numbers, and a figure must never be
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
   * ⬅️ MOVED TO THE NEW RULING (2026-09-10). It read "has no earnings-profile
   * model, route or migration" and forbade ANY server-side record, on the
   * strength of the owner's 2026-09-03 decision: *"I want to store it
   * locally, like the answers... if the user has filled it out, that should be
   * on local storage."*
   *
   * ⚠️ WHY IT MOVED, AND IT IS A BUG, NOT A PREFERENCE. That key was UNSCOPED.
   * `clearAnswers()` had zero production callers and sign-out did not call it.
   * So on a shared browser, creator B — who had never filled the form out —
   * silently skipped it and was shown CREATOR A'S EARNINGS PROJECTION under a
   * line reading "Based on the numbers you gave us". A fact about a BROWSER was
   * being used as a fact about a PERSON. `User.earningsAnsweredAt` is that fact
   * about a person, and it is one nullable timestamp.
   *
   * ⛳ THE HALF THAT STAYS TRUE IS THE HALF THAT WAS ACTUALLY RULED ON, and it
   * is asserted HARDER than before: the ANSWERS are still not stored
   * server-side. No profile model, no route, and — new here — none of the four
   * answer fields may appear in the schema. What crossed the wire is a
   * timestamp saying THAT they finished, never WHAT they said.
   */
  it("stores THAT they answered, and still none of WHAT they answered", () => {
    const schema = read("prisma/schema.prisma");

    // The fact about the person. One nullable column, nothing more.
    expect(schema).toContain("earningsAnsweredAt DateTime?");

    // ⛔ THE ANSWER SET IS STILL CLIENT-ONLY — the surviving half of the ruling.
    // The declined model, its route, and every field of the payload itself.
    expect(schema).not.toContain("CreatorEarningsProfile");
    expect(page).not.toContain("/api/creator/earnings-profile");
    for (const answerField of [
      "videosPerDay",
      "basePayPerVideo",
      "minutesPerLeg",
    ]) {
      expect(schema, answerField).not.toContain(answerField);
    }
  });

  it("the stamp is written on COMPLETE and never on skip", () => {
    // The X on the flow is an exit (`onExit`), and a creator who exited has
    // answered nothing. A stamp on that path would record a completion that
    // never happened — and then, forever after, tell that person they have
    // "answered these before".
    const decide = stripComments(read("app/pricing/decide/page.tsx"));
    const stamp = 'fetch("/api/user/plan", { method: "POST" })';
    expect(decide).toContain(stamp);
    // Exactly one call site, and it is inside the completion handler.
    expect(decide.split(stamp)).toHaveLength(2);
    const handler = decide.indexOf("const handleComplete");
    const exit = decide.indexOf("onExit={() => setGate(");
    expect(handler).toBeGreaterThan(-1);
    expect(decide.indexOf(stamp)).toBeGreaterThan(handler);
    expect(decide.indexOf(stamp)).toBeLessThan(exit);
  });

  // MOVED TO THE NEW RULING (2026-09-10), not weakened. Both of this test's
  // original guarantees survive verbatim below — the read is still after mount
  // and stale answers are still not shown as current. What changed is the
  // "ONE key" half: the store is now SCOPED PER CREATOR, because the single
  // shared key meant that on a shared browser the next account to sign in
  // adopted the previous creator's income projection. /pricing/decide adopts an
  // anonymous set into a per-user key and deletes the original, so this page
  // must pass an identity or it would show a creator who HAS answered the
  // generic ceilings — their answers intact but invisible to this surface.
  it("reads after mount and never during render, now scoped to the signed-in creator", () => {
    // Reading storage during render is a hydration mismatch. Still an effect.
    expect(pageCode).toMatch(/useEffect\(\(\) => \{[\s\S]{0,400}?const saved = readAnswers\(/);
    // The read is IDENTITY-AWARE — not the bare anonymous key it used to be.
    expect(pageCode).toMatch(/const saved = readAnswers\(landingUserId\);/);
    // ⚠️ AND IT WAITS FOR THE SESSION. Reading while `status === "loading"`
    // would race an unresolved id to a false "no answers" and boot the form at
    // question one for somebody who already answered.
    expect(pageCode).toContain('if (landingSessionStatus === "loading") return;');
    // ⛔ STALE ANSWERS ARE NOT SHOWN AS CURRENT.
    expect(pageCode).toContain("if (saved && !isStale(saved.answeredAt))");
  });
});
