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
  it("names auto-posting, auto-warmup and editing, in that order", () => {
    // ⚠️ THE ORDER IS THE OWNER'S SENTENCE, not alphabetical and not the order
    // the words land in the stack. He listed them "auto-posting, auto-warm-up,
    // editing"; the run reads left to right in the same order.
    expect(WORD_STACK_NAV_ANCHORS.map((a) => a.id)).toEqual([
      "auto-posting",
      "auto-warmup",
      "editing",
    ]);
    expect(WORD_STACK_NAV_ANCHORS.map((a) => a.labelKey)).toEqual([
      "autoPosting",
      "autoWarmup",
      "editing",
    ]);
  });

  it("every link's target is an interlude that actually exists", () => {
    for (const a of WORD_STACK_NAV_ANCHORS) {
      expect(WORD_STACK_INTERLUDES[a.interlude]).toBeDefined();
    }
    // Editing has its own paragraph; warmup and posting share the third one,
    // which is headed "Ripple Auto Warmup + Posting" and explains both. That
    // sharing is deliberate — see the block in word-stack-motion.ts — so it is
    // asserted rather than left to look like a copy-paste slip.
    const byId = Object.fromEntries(
      WORD_STACK_NAV_ANCHORS.map((a) => [a.id, WORD_STACK_INTERLUDES[a.interlude].key]),
    );
    expect(byId["editing"]).toBe("editing");
    expect(byId["auto-warmup"]).toBe("warmupPosting");
    expect(byId["auto-posting"]).toBe("warmupPosting");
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
    // ⚠️ `lg`, NOT `md`. Five section links plus two account actions plus the
    // mark do not fit inside the pill below 1024 — measured at 1440 (last
    // element right edge 1328 of 1340) and at 1024 (966 of 978). A width where
    // the run is hidden AND the button is hidden is a nav with no links in it.
    expect(nav).toContain("lg:flex");
    expect(nav).toContain("lg:hidden");
    expect(nav).not.toContain("md:flex");
    expect(nav).not.toContain("md:hidden");
    expect(sheet.slice(0, 400)).toContain("lg:hidden");
  });

  it("the sheet carries all seven links, because below 1024 it is the only nav", () => {
    for (const key of ["nav.pricing", "nav.forEditors", "nav.signIn", "nav.getStarted"]) {
      expect(sheet).toContain(key);
    }
    expect(sheet).toMatch(/WORD_STACK_NAV_ANCHORS\.map/);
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

  it("the two links that share interlude 2 land at DIFFERENT offsets", () => {
    // Two anchors cannot share one id, and two links landing on the same pixel
    // would make the active mark ambiguous. They sit at two beats of the same
    // plateau instead — far enough apart to hand off, close enough that both
    // show the same paragraph at full strength.
    const shared = WORD_STACK_NAV_ANCHORS.filter((a) => a.interlude === 2);
    expect(shared).toHaveLength(2);
    const [x, y] = shared.map((a) => interludeAnchorVh(a.interlude, a.q));
    expect(Math.abs(x - y)).toBeGreaterThan(1);
    expect(Math.abs(x - y)).toBeLessThan(WORD_STACK_TRACK_VH * 0.02);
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
    expect(landingPage["nav.autoWarmup"]).toBe("Auto-warmup");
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
