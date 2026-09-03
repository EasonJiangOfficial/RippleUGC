/**
 * Landing page — Ultra tier user-facing purge (owner directive 2026-07-23).
 *
 * "There should no longer be an 'Upgrade to Ultra Boost tier' button. Every
 * mention of Ultra tier should be deleted from the frontend and the user
 * side." Unlike the AI Video Feedback / Marketplace precedents (commented
 * out, restorable), the Ultra sections were DELETED outright: the "Ripple
 * Ultra" apply band, the Pro/Max "Not included — Ultra only" call-outs, the
 * "On the Ultra plan" timeline notes (desktop + mobile), and the
 * MAX_ULTRA_WAITLIST_PRIORITY copy are all gone, not commented.
 *
 * app/page.tsx is a "use client" component (framer-motion, browser-only nav
 * state), so a full jsdom render is slower and more fragile than reading the
 * source — this mirrors the repo's static-source guard convention
 * (app/__tests__/landing-nav-no-marketplace.test.ts,
 * app/__tests__/landing-no-ai-feedback.test.ts).
 */
import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";

const source = readFileSync(new URL("../LandingClient.tsx", import.meta.url), "utf8");

describe("landing page has no Ultra tier content at all (2026-07-23 purge)", () => {
  it("no mention of 'Ultra' survives anywhere in the source (case-insensitive)", () => {
    // A hard delete, not a comment-out — so unlike the AI-feedback/marketplace
    // guards there is no "still in the raw source, just inactive" sanity leg:
    // the word must not appear at all, active or commented.
    expect(source).not.toMatch(/ultra/i);
  });

  it("no 'Apply for Ultra' CTA and no import of the removed UltraApplyButton", () => {
    expect(source).not.toContain("Apply for Ultra");
    expect(source).not.toContain("UltraApplyButton");
  });

  it("no Ultra caveat text survives, and the guard still has a page to read", () => {
    expect(source).not.toContain("On the Ultra plan");

    /**
     * ⬅️ THE TWO `toContain` LEGS THAT USED TO SIT HERE ARE GONE, AND WHY.
     *
     * They pinned the workflow timeline's Editing / Warming Up Account step
     * literals. Their only job was GUARDING THE GUARD: the absence checks
     * above pass vacuously on an empty file, so something that was still
     * true had to be asserted alongside them. They were never about Ultra.
     *
     * On 2026-09-03 the owner deleted the timeline with the rest of the
     * page's middle — *"get rid of this section"*, then *"lowkey get rid of
     * everything ... except for the new sections im telling you to make"* —
     * so those literals no longer exist to assert. The guard-the-guard job is
     * unchanged and is done below against sections that DID survive; the step
     * literals' absence is owned by
     * `app/__tests__/landing-workflow-strip-coming-soon.test.ts`.
     */
    expect(source.length).toBeGreaterThan(20_000);
    expect(source).toContain("<HeroRivers />");
    expect(source).toContain('id="pricing"');
  });
});
