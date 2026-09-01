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
const page = read("app/page.tsx");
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
    expect(pageCode).toMatch(/<nav[\s\S]{0,400}?fixed top-0/);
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
    const aligns = (pageCode.match(/scrollSnapAlign/g) ?? []).length;
    expect(aligns).toBe(1); // #plans; the stage carries its own, in the component
  });

  it("the screen transition is written against the reduced-motion token", () => {
    // `prefers-reduced-motion` already zeroes `--duration-state` at the bottom
    // of globals.css, so a 0ms animation with `both` lands straight on the
    // final frame and the 8px rise never happens. That is why the duration is
    // a token here and not a literal.
    expect(cssCode).toMatch(
      /\[data-flow-screen\]\[data-active="true"\]\s*\{\s*animation: flow-screen-in var\(--duration-state\)/,
    );
    expect(cssCode).not.toContain("animation-iteration-count: infinite");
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
    expect(sectionCode).toMatch(
      /<section id="pricing" className="py-\[6vh\] md:py-\[10vh\]">/,
    );
  });

  it("#plans exists, is a real anchor target, and clears the nav", () => {
    // The X and "See what each plan gets you" both point at it.
    expect(sectionCode).toContain('id="plans"');
    expect(sectionCode).toContain("scrollMarginTop: `${NAV_HEIGHT_PX}px`");
  });

  it("every card is addressable, so a clip line points at exactly ONE card", () => {
    // On mobile the cards stack, so "Pro posts 60. Max posts 100." with no
    // href is two suggestions and no action.
    expect(sectionCode).toContain("id={`plan-${card.key}`}");
  });

  it("the bridge line appears only AFTER the flow is complete", () => {
    expect(sectionCode).toContain('t("plan.bridge", { count: flowAnswers.videosPerDay })');
    expect(sectionCode).toMatch(/flowAnswers \? \(\s*<p/);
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
