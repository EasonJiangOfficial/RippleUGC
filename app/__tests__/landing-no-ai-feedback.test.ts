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
  it("the raw source still contains the commented-out section (preserved for restore)", () => {
    // Sanity: prove the copy wasn't deleted — it must remain, commented, so
    // this guard is meaningful and the removal is restorable.
    //
    // RIPPLE x LINEAR redesign: what remains is the RESTORE NOTE block at the
    // top of app/page.tsx rather than 130 commented-out lines of JSX. The
    // markup was written in the design language that commit deleted, so
    // pasting it back would be wrong; the note carries the copy, the CTA and
    // the entry points, and `git log -p app/page.tsx` carries the rest. What
    // this leg actually protects is unchanged: nobody can quietly forget that
    // these three removals were deliberate.
    expect(source).toContain("AI Video Feedback");
    expect(source).toContain("Try AI Video Feedback");
    expect(source).toContain("Free creator portfolio website");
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
