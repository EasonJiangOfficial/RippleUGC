/**
 * THE NAV LISTS THE MAIN FEATURES, AND EVERY ONE OF THEM POINTS SOMEWHERE REAL.
 *
 * Owner, 2026-09-04: *"For the nav bar why is pricing The only item on there
 * should be all the different main features on there too. Like auto-posting,
 * auto-warm-up, editing"*.
 *
 * ═══ WHY THIS FILE EXISTS ═══════════════════════════════════════════════════
 * A nav link to a dead `#` anchor is the one defect on this surface that
 * cannot be seen in review: it scrolls nowhere and reports success. It has
 * already happened once here — Features / How It Works outlived the sections
 * they pointed at and had to be deleted on 2026-09-03. The three new links are
 * worse than those two were, because their targets are not sections at all:
 * they are zero-size anchors at COMPUTED OFFSETS inside 1100svh of pinned
 * track, so the link can be alive, the anchor can exist, and the jump can
 * still land on blank water.
 *
 * So this suite pins the whole chain, end to end:
 *   1. one source array owns the ids (`WORD_STACK_NAV_ANCHORS`),
 *   2. the nav and the sheet both spend that array rather than typing ids,
 *   3. WordStack renders an anchor for every entry, in both of its branches,
 *   4. the computed offset lands where the paragraph is fully readable,
 *   5. the labels exist in all five catalogues.
 *
 * Paths resolve from `process.cwd()`, never `import.meta.url`: this repo's
 * checkout path contains spaces and a file:// URL mangles them.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect } from "vitest";

import {
  WORD_STACK_INTERLUDE,
  WORD_STACK_INTERLUDES,
  WORD_STACK_NAV_ANCHORS,
  WORD_STACK_TRACK_VH,
  activeInterlude,
  interludeAnchorVh,
  interludeProgress,
  interludeTextOpacity,
  interludeWater,
} from "@/components/landing/word-stack-motion";
import { landingPage } from "@/lib/i18n/en/landing/page";
import { landing as landingHi } from "@/lib/i18n/hi/landing";
import { landing as landingId } from "@/lib/i18n/id/landing";
import { landing as landingTl } from "@/lib/i18n/tl/landing";
import { landing as landingUr } from "@/lib/i18n/ur/landing";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
const page = read("app/LandingClient.tsx");
const wordStack = read("components/landing/WordStack.tsx");
const css = read("app/globals.css");

const stripComments = (s: string) =>
  s
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^[ \t]*\/\/.*$/gm, "");

const pageCode = stripComments(page);
const wordStackCode = stripComments(wordStack);
const nav = pageCode.slice(pageCode.indexOf("<nav "), pageCode.indexOf("</nav>"));
const sheet = pageCode.slice(pageCode.indexOf("landing-nav-sheet"));

describe("the nav's feature links", () => {
  // ⬅️ SPEC CHANGE 2026-10-21. Auto-warmup WAS boosted posting (partner
  // phones), which ended (owner: "turn off boosted posting across the board"),
  // so its link went. The owner's order is kept around the gap: posting first,
  // editing last, and Inspiration — a real, shipped interlude — in the middle.
  it("names auto-posting, inspiration and editing, in that order", () => {
    expect(WORD_STACK_NAV_ANCHORS.map((a) => a.id)).toEqual([
      "auto-posting",
      "inspiration",
      "editing",
    ]);
    expect(WORD_STACK_NAV_ANCHORS.map((a) => a.labelKey)).toEqual([
      "autoPosting",
      "inspiration",
      "editing",
    ]);
  });

  it("every link's target is an interlude that actually exists", () => {
    for (const a of WORD_STACK_NAV_ANCHORS) {
      expect(WORD_STACK_INTERLUDES[a.interlude]).toBeDefined();
    }
    // ⬅️ 2026-10-21: the third paragraph is plain posting now (it was the
    // shared "Ripple Auto Warmup + Posting"), and every link has its own.
    const byId = Object.fromEntries(
      WORD_STACK_NAV_ANCHORS.map((a) => [a.id, WORD_STACK_INTERLUDES[a.interlude].key]),
    );
    expect(byId["editing"]).toBe("editing");
    expect(byId["inspiration"]).toBe("ideation");
    expect(byId["auto-posting"]).toBe("posting");
  });

  it("the ids are typed ONCE, and the nav and the sheet both spend that array", () => {
    // ⛔ THE POINT OF THE ARRAY. A literal `href="#auto-warmup"` in the nav
    // would survive a rename of the anchor and go on reporting success.
    expect(pageCode).toContain("WORD_STACK_NAV_ANCHORS");
    expect(wordStackCode).toContain("WORD_STACK_NAV_ANCHORS");
    for (const a of WORD_STACK_NAV_ANCHORS) {
      expect(nav, `${a.id} hard-coded in the nav`).not.toContain(`#${a.id}"`);
      expect(wordStackCode, `${a.id} hard-coded in WordStack`).not.toContain(`id="${a.id}"`);
    }
    // Both runs are generated from it: the pill and the sheet.
    expect(nav).toMatch(/WORD_STACK_NAV_ANCHORS\.map/);
    expect(sheet).toMatch(/WORD_STACK_NAV_ANCHORS\.map/);
  });

  it("Pricing still points at the pricing section, and For Editors at the pitch", () => {
    expect(nav).toContain('href="#pricing"');
    expect(pageCode).toContain('<section id="pricing" data-landing-anchor>');
    // `/editors` is the pitch. Never `/become-editor` (the form), never
    // `/editor` (middleware confines it to accounts holding a seat).
    expect(nav).toContain('href="/editors"');
    expect(nav).not.toContain('href="/become-editor"');
  });

  it("the run and the hamburger share ONE breakpoint, so no width has neither", () => {
    // A width where the run is hidden AND the button is hidden is a nav with
    // no links in it. Read the token off the run and require the other two to
    // spend the SAME one, rather than asserting a literal in three places.
    const run = nav.match(/className="ms-2 hidden items-center gap-0\.5 (\w+):flex"/);
    const burger = nav.match(/className="landing-nav-link p-2 (\w+):hidden"/);
    expect(run).not.toBeNull();
    expect(burger).not.toBeNull();
    expect(burger![1]).toBe(run![1]);
    expect(sheet.slice(0, 400)).toContain(`${run![1]}:hidden`);
    expect(nav).not.toContain("md:flex");
    expect(nav).not.toContain("md:hidden");
  });

  it("the run's breakpoint is sized by the LONGEST locale, not by English", () => {
    // ⬅️ IT WAS `lg` (1024) FOR ONE ROUND AND TAGALOG COLLIDED THERE. The run
    // wants 723px inside the 655px the pill offers at 1024, and `min-w-0` lets
    // a flex row shrink under its content without clipping, so "Para sa mga
    // editor" painted straight through "Mag-sign in". Measured every 25px: over
    // its box from 1024 to 1099, clean from 1100. Indonesian had 78px left at
    // 1024, i.e. the next one over. `/editing` and `/become-editor` write
    // `ripple.editor.locale` and this page reads it, so a real visitor is there.
    //
    // ⛔ DO NOT LOWER THIS BACK TO `lg` ON AN ENGLISH MEASUREMENT. English
    // cleared 1024 by 12px, which is a budget with no room for a language.
    const run = nav.match(/className="ms-2 hidden items-center gap-0\.5 (\w+):flex"/);
    expect(run![1]).toBe("xl");
  });

  it("the sheet carries all seven links, because below 1280 it is the only run", () => {
    for (const key of ["nav.pricing", "nav.forEditors", "nav.signIn", "nav.getStarted"]) {
      expect(sheet).toContain(key);
    }
    expect(sheet).toMatch(/WORD_STACK_NAV_ANCHORS\.map/);
  });

  it("the sheet's own Sign In and Get Started stand down once the pill has them", () => {
    // The pill keeps the account pair from `lg` while the run folds at `xl`,
    // so between 1024 and 1279 both are on screen — and two Get Started
    // buttons at once read as a bug rather than as a menu.
    expect(nav).toContain('<div className="hidden items-center gap-1 lg:flex">');
    for (const m of [/nav\.signIn/, /nav\.getStarted/]) {
      const line = sheet.split("\n").find((l) => m.test(l))!;
      expect(line).toContain("lg:hidden");
    }
    // The five section links have no twin in the pill at that band and stay.
    const editors = sheet.split("\n").find((l) => /nav\.forEditors/.test(l))!;
    expect(editors).not.toContain("lg:hidden");
  });
});

describe("the anchors the links point at", () => {
  it("WordStack renders one for every entry, in BOTH of its branches", () => {
    // The animated branch places them in the track at a computed offset; the
    // reduced-motion branch has no track, so they sit on the static panels.
    expect(wordStackCode).toContain("interludeAnchorVh(a.interlude, a.q)");
    expect(wordStackCode).toContain("WORD_STACK_NAV_ANCHORS.filter((a) => a.interlude === k)");
    // Two call sites, one per branch.
    expect(wordStackCode.match(/id=\{a\.id\}/g)?.length).toBe(2);
    expect(wordStackCode.match(/data-landing-anchor/g)?.length).toBe(2);
  });

  it("the still branch separates the two that share a paragraph, or the mark lies", () => {
    // ⬅️ THEY WERE BOTH `top-0` FOR ONE ROUND. Auto-posting and Auto-warmup
    // point at the same paragraph; the animated branch tells them apart by the
    // 58px of track between their two `q` beats, and the reduced-motion branch
    // has no track at all. Coincident, the nav's observer — which marks the
    // target nearest its own `scroll-margin-top` — could only ever pick the
    // first in array order, so clicking Auto-warmup lit Auto-posting. An index
    // pixel is the smallest thing that makes them distinguishable, and it is
    // right in both directions: the one you clicked is the one resting at
    // exactly its margin.
    const still = wordStackCode.slice(
      wordStackCode.indexOf("WORD_STACK_NAV_ANCHORS.filter((a) => a.interlude === k)"),
    );
    const block = still.slice(0, still.indexOf("landing-container"));
    expect(block).toContain("(a, i)");
    expect(block).toContain("top: `${i}px`");
    expect(block).not.toContain("top-0");
  });

  it("is zero-size, absolute and creates NO stacking context", () => {
    // ⛔ THE PINNED-SECTION CONTRACT (DESIGN.md). The word stack's flood is
    // `z-10` and its word panel `z-20` inside the section's own `isolate`; a
    // positioned anchor carrying a z-index would join that competition and
    // repaint over the hand-off to the ribbon below. Verified in the browser
    // too (zIndex "auto", isolation "auto", transform "none", 0x0).
    const anchors = wordStackCode.slice(wordStackCode.indexOf("function InterludeAnchors"));
    const block = anchors.slice(0, anchors.indexOf("</>"));
    expect(block).toContain("h-0 w-0");
    expect(block).toContain("pointer-events-none");
    expect(block).toContain("absolute");
    expect(block).not.toMatch(/\bz-\d/);
    expect(block).not.toContain("isolate");
    expect(block).not.toContain("transform");
    expect(block).not.toContain("filter");
  });

  it("adds the nav clearance back in CSS, reading the same token as the rule", () => {
    // `interludeAnchorVh` deliberately excludes the `scroll-margin-top`, so
    // the 68px lives in exactly one place: `[data-landing-anchor]`.
    expect(wordStackCode).toContain("max(var(--nav-height), 68px)");
    expect(css).toMatch(
      /\[data-landing-anchor\]\s*\{[^}]*scroll-margin-top:\s*max\(var\(--nav-height\),\s*68px\)/,
    );
  });
});

describe("interludeAnchorVh", () => {
  const N = WORD_STACK_INTERLUDES.length;

  it("lands inside its own interlude, with the paragraph at FULL opacity", () => {
    // ⛔ THE WHOLE POINT. An offset a few svh out puts the jump on the water's
    // rise or drain, where the paragraph is mid-fade or absent — a link that
    // scrolls somewhere and shows nothing.
    for (const a of WORD_STACK_NAV_ANCHORS) {
      // The anchor's offset is in svh of TRACK; turn it back into the raw
      // 0..1 the section runs on. (The track spends `TRACK_VH - 100` of
      // scroll: `["start start", "end end"]`.)
      const p = interludeAnchorVh(a.interlude, a.q) / (WORD_STACK_TRACK_VH - 100);
      expect(activeInterlude(p), a.id).toBe(a.interlude);
      const q = interludeProgress(p, a.interlude);
      expect(q, a.id).toBeCloseTo(a.q, 6);
      expect(interludeTextOpacity(q), a.id).toBe(1);
      expect(interludeWater(q), a.id).toBe(1);
    }
  });

  it("every q sits on the readable plateau, not merely inside the window", () => {
    const I = WORD_STACK_INTERLUDE;
    for (const a of WORD_STACK_NAV_ANCHORS) {
      expect(a.q, a.id).toBeGreaterThanOrEqual(I.textIn[1]);
      expect(a.q, a.id).toBeLessThanOrEqual(I.textOut[0]);
    }
  });

  // ⬅️ Was "the two links that share interlude 2 land at DIFFERENT offsets".
  // Auto-warmup left with boosted posting (2026-10-21), so no two links share
  // an interlude any more — and two links on one pixel would still make the
  // active mark ambiguous, so distinct offsets stay pinned.
  it("every link lands on its own interlude, at its own offset", () => {
    const interludes = WORD_STACK_NAV_ANCHORS.map((a) => a.interlude);
    expect(new Set(interludes).size).toBe(interludes.length);
    const offsets = WORD_STACK_NAV_ANCHORS.map((a) => interludeAnchorVh(a.interlude, a.q));
    expect(new Set(offsets).size).toBe(offsets.length);
  });

  it("is monotone in q and ordered across the interludes", () => {
    for (let k = 0; k < N; k++) {
      expect(interludeAnchorVh(k, 0.6)).toBeGreaterThan(interludeAnchorVh(k, 0.4));
      if (k > 0) expect(interludeAnchorVh(k, 0.5)).toBeGreaterThan(interludeAnchorVh(k - 1, 0.5));
    }
  });

  it("never runs past the track's scrollable range", () => {
    for (let k = 0; k < N; k++) {
      expect(interludeAnchorVh(k, 0)).toBeGreaterThan(0);
      expect(interludeAnchorVh(k, 1)).toBeLessThan(WORD_STACK_TRACK_VH - 100);
    }
  });
});

describe("the active mark", () => {
  it("is an attribute written by an observer, never a conditional className", () => {
    // `landing-nav-one-plate.test.ts` bans a conditional class in the nav and a
    // scroll listener in this file. This satisfies both by construction.
    expect(pageCode).toContain("data-nav-target");
    expect(pageCode).toContain('toggleAttribute("data-nav-active"');
    expect(pageCode).not.toMatch(/addEventListener\(\s*["']scroll["']/);
    expect(nav).not.toMatch(/className=\{[^}]*\?/);
  });

  it("is re-established after the reduced-motion branch swap, not once at mount", () => {
    // ⬅️ THE DEP WAS `[]` FOR ONE ROUND AND THE MARK WAS DEAD UNDER
    // `prefers-reduced-motion: reduce`. WordStack swaps to its static branch on
    // the first client frame, which destroys the three anchors this observer
    // holds and mounts three new ones; the observer went on watching detached
    // nodes, so all three links landed correctly and none ever lit. `#pricing`
    // survives the swap, so `byTarget.size === 0` could not catch it either.
    expect(pageCode).toMatch(/io\.disconnect\(\);\s*\},\s*\[mounted\]\)/);
  });

  it("watches a band at the TOP of the viewport, where a hash jump lands", () => {
    // ⬅️ A MIDDLE BAND (`-45% 0px -45%`) WAS MEASURED AND REJECTED: a clicked
    // link parks its own anchor 68px down the viewport, so the middle band
    // never saw it and clicking Editing lit nothing.
    expect(pageCode).toContain('rootMargin: "0px 0px -80% 0px"');
    expect(pageCode).toContain("scrollMarginTop");
  });

  it("has a CSS rule on BOTH grounds, the dark one after its base", () => {
    // Over the hero, `.landing-nav[data-at-top] .landing-nav-link` outranks a
    // bare `.landing-nav-link[data-nav-active]`, so the dark ground needs its
    // own two-attribute selector or the mark silently does nothing there.
    const base = css.indexOf(".landing-nav-link[data-nav-active]");
    const dark = css.indexOf('.landing-nav[data-at-top="true"] .landing-nav-link[data-nav-active]');
    expect(base).toBeGreaterThan(-1);
    expect(dark).toBeGreaterThan(base);
  });
});

describe("the labels", () => {
  const keys = WORD_STACK_NAV_ANCHORS.map((a) => `nav.${a.labelKey}`);

  it("exist in English", () => {
    for (const k of keys) {
      expect(landingPage[k as keyof typeof landingPage], k).toBeTruthy();
    }
    expect(landingPage["nav.autoPosting"]).toBe("Auto-posting");
    expect(landingPage["nav.inspiration"]).toBeTruthy();
    // Retired with boosted posting (2026-10-21), and deleted from every
    // locale rather than left as an unrendered key.
    expect("nav.autoWarmup" in landingPage).toBe(false);
    expect(landingPage["nav.editing"]).toBe("Editing");
  });

  it("exist in all four other locales — the landing catalogue may never fall back", () => {
    // ⛔ `PENDING_TRANSLATION.landing` is empty and must stay empty. Owner:
    // *"I shouldn't have to go through and tell you what's not translated."*
    for (const [name, cat] of [
      ["hi", landingHi],
      ["id", landingId],
      ["tl", landingTl],
      ["ur", landingUr],
    ] as const) {
      for (const k of keys) {
        const v = (cat as Record<string, string>)[k];
        expect(v, `${name} is missing ${k}`).toBeTruthy();
        expect(v, `${name} ${k} has an em dash`).not.toContain("—");
      }
    }
  });
});
