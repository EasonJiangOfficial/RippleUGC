/**
 * Landing page — AI Video Feedback section disabled (UI cleanup batch 2).
 *
 * The AI Video Feedback feature's UI entry points are temporarily closed, so
 * the landing page (app/page.tsx) must not render ANY "AI Video Feedback"
 * copy: the dark flagship section (incl. the "Try AI Video Feedback" CTA) and
 * the Max feature-list entry are commented out, NOT deleted. Same for the
 * portfolio-generation feature-list entry ("Free creator portfolio website").
 *
 * app/page.tsx is a "use client" component (framer-motion, browser-only nav
 * state), so a full jsdom render is slower and more fragile than reading the
 * source — this mirrors the repo's static-source guard convention
 * (app/__tests__/landing-nav-no-marketplace.test.ts): assert no ACTIVE
 * (uncommented) copy survives in the page source, while the raw source still
 * carries the commented-out blocks so re-enabling is a revert.
 */
import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";

import { PLAN_CARD_LINES, PLAN_LANDING_INCLUDED } from "@/lib/pricing-display";

/** Strip JSX comments {/* … *​/}, block comments, and // line comments. */
function stripComments(src: string): string {
  return src
    .replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, "") // {/* … */} JSX comments
    .replace(/\/\*[\s\S]*?\*\//g, "") // /* … */ block comments
    .replace(/(^|[^:])\/\/[^\n]*/g, "$1"); // // line comments (skip URLs' `://`)
}

const source = readFileSync(new URL("../LandingClient.tsx", import.meta.url), "utf8");
const active = stripComments(source);

describe("landing page renders no AI Video Feedback copy (feature UI disabled)", () => {
  it("the raw source still records the two DISABLED-FEATURE bullets (restorable)", () => {
    // Sanity: prove these two bullets were suppressed on purpose rather than
    // forgotten. They must remain in the file, in a comment, so this guard is
    // meaningful and re-enabling either feature is a revert.
    //
    // They live in the tombstone beside the plan cards in
    // `app/LandingClient.tsx`, verbatim, next to the note that they are ABSENT
    // from `PLAN_LANDING_INCLUDED.max` (which is what actually renders).
    expect(source).toContain("AI Video Feedback");
    expect(source).toContain("Free creator portfolio website");
  });

  it("the AI Video Feedback SECTION is gone outright, CTA included", () => {
    /**
     * ⬅️ THIS LEG REPLACES A `toContain("Try AI Video Feedback")` SANITY
     * CHECK, AND THE REPLACEMENT IS STRICTLY STRONGER, NOT A RELAXATION.
     *
     * That check required the dark flagship section's CTA string to still sit
     * in this file, commented, so the removal stayed restorable. On
     * 2026-09-03 the owner deleted the whole middle of the landing page —
     * *"lowkey get rid of everything ... except for the new sections im
     * telling you to make"* — and the already-commented `#ai-feedback` block
     * went with the live sections around it.
     *
     * ⛔ SO THE STRING IS NOW REQUIRED TO BE ABSENT rather than present. The
     * fact the old leg protected (nobody forgets the removal was deliberate)
     * is carried by the case above and by the tombstone it reads. The copy
     * itself is in `git log -p app/LandingClient.tsx`, which is where a
     * deleted section belongs — a commented-out island silently rots against
     * the current tokens and would be wrong to paste back anyway.
     */
    expect(source).not.toContain("Try AI Video Feedback");
    expect(source).not.toContain('id="ai-feedback"');
    expect(source).not.toContain('href="#ai-feedback"');
  });

  it("no ACTIVE 'AI Video Feedback' copy survives (section, CTA, feature-list entry)", () => {
    expect(active).not.toContain("AI Video Feedback");
    expect(active).not.toContain("Try AI Video Feedback");
    expect(active).not.toContain('id="ai-feedback"');
  });

  it("no ACTIVE portfolio-generation copy survives in the feature list", () => {
    expect(active).not.toContain("Free creator portfolio website");
    expect(active.toLowerCase()).not.toContain("portfolio");
  });
});

/**
 * ── EXTENDED 2026-08 (PRO/MAX feature-parity pass) ────────────────────────
 *
 * The Max card's bullet list used to be a hand-written array INSIDE
 * app/page.tsx, which is why scanning the page source was sufficient. It now
 * reads `PLAN_LANDING_INCLUDED.max` — the same record the Pro card beside it
 * has always read — so the copy that actually renders no longer lives in this
 * file at all, and the source scan above would miss a re-added bullet.
 *
 * These assertions close that hole, and they close it for BOTH cards: the Pro
 * card was rendering from the shared list the whole time and was never covered.
 * Strictly stronger than what it replaces, not a relaxation.
 */
describe("the shared landing bullet lists carry no disabled-feature copy", () => {
  const TIERS_ON_THE_LANDING_PAGE = ["pro", "max"] as const;

  /** Lower-cased so a re-worded bullet ("AI video feedback") is still caught. */
  const DISABLED_FEATURE_PHRASES = [
    "ai video feedback",
    "brain-response",
    "portfolio",
    "auto-warmup",
    "auto warmup",
  ] as const;

  it("both tiers still have bullets (precondition — this cannot pass vacuously)", () => {
    for (const tier of TIERS_ON_THE_LANDING_PAGE) {
      expect(PLAN_LANDING_INCLUDED[tier].length).toBeGreaterThan(3);
    }
  });

  it.each(TIERS_ON_THE_LANDING_PAGE)(
    "PLAN_LANDING_INCLUDED.%s advertises no feature whose UI is disabled",
    (tier) => {
      const bullets = PLAN_LANDING_INCLUDED[tier].join(" | ").toLowerCase();
      for (const phrase of DISABLED_FEATURE_PHRASES) {
        expect(bullets, `${tier} bullets must not mention "${phrase}"`).not.toContain(
          phrase,
        );
      }
    },
  );

  it.each(TIERS_ON_THE_LANDING_PAGE)(
    "PLAN_CARD_LINES.%s (what the cards render since 2026-09-04) advertises no disabled feature",
    (tier) => {
      const lines = PLAN_CARD_LINES[tier].get.join(" | ").toLowerCase();
      for (const phrase of DISABLED_FEATURE_PHRASES) {
        expect(lines, `${tier} lines must not mention "${phrase}"`).not.toContain(phrase);
      }
    },
  );

  it("every card renders from the shared list rather than a second literal", () => {
    // ⬅️ 2026-09-04: the cards map `planLines` (the short PLAN_CARD_LINES)
    // instead of `planIncludedDelta` (the long PLAN_LANDING_INCLUDED). Owner:
    // *"there's just so much reiteration of everything. There are so many
    // fucking words. It's so wordy."* The property is unchanged: one shared
    // list per tier, never a per-tier literal in this file.
    // The consolidation itself. If someone re-inlines a literal here, the
    // assertions above stop covering what renders — so pin the wiring.
    //
    // ⬅️ TIGHTENED 2026-08-10. This used to name `.pro.map` and `.max.map`
    // separately, which is exactly the per-tier wiring that let the two cards
    // drift in the first place. The landing page now maps ONE card body over
    // the tier list, so there is a single indexed read and it necessarily
    // covers every tier — including LITE, which got its card back that day and
    // which the old two-literal assertion would not have covered at all.
    //
    // ⬅️ 2026-08-31: the landing page was translated, so the shared record is
    // read through `planIncluded(t, tier)` (lib/i18n/en/landing/pricing.ts),
    // which resolves the SAME per-tier list through the reader's catalogue.
    // The wiring this pins is unchanged: one indexed call over the mapped
    // tier list, and no per-tier literal beside it.
    // ⬅️ 2026-09-03: `planIncludedDelta` — Pro and Max print only what differs
    // from the tier below. Still ONE indexed read for all three cards, which
    // is the property this pins.
    expect(active).toContain("planLines(t, card.key).map");
    expect(active).not.toContain('planLines(t, "max")');
    expect(active).not.toContain('planLines(t, "pro")');
    expect(active).not.toContain("PLAN_LANDING_INCLUDED.max.map");
    expect(active).not.toContain("PLAN_LANDING_INCLUDED.pro.map");
  });
});
