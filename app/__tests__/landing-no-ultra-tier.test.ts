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
 * app/page.tsx is a heavy "use client" component (three.js Brain3D, framer-
 * motion, several ssr:false dynamic imports), so a full jsdom render is both
 * slow and fragile — this mirrors the repo's static-source guard convention
 * (app/__tests__/landing-nav-no-marketplace.test.ts,
 * app/__tests__/landing-no-ai-feedback.test.ts).
 */
import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";

const source = readFileSync(new URL("../page.tsx", import.meta.url), "utf8");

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

  it("the timeline no longer claims Editing/Warming-up are automated with an Ultra caveat", () => {
    expect(source).not.toContain("On the Ultra plan");
    // As of the 2026-07-23 Ultra purge these two steps were plain
    // non-automated steps (matching "Filming"), just with the Ultra caveat
    // text removed. One day later, the 2026-07-24 owner-approved small-UI
    // batch deliberately promoted BOTH to `automated: true` with a
    // `comingSoon: true` flag — a real chip/label change, not an Ultra-tier
    // resurgence. The 2026-08-08 directive ("remove coming soon from
    // everything") then dropped that flag again, leaving a plain
    // `automated: true` (see landing-workflow-strip-coming-soon.test.ts,
    // which owns the flag's absence). This guard only needs to keep
    // confirming the Ultra caveat text itself is gone.
    expect(source).toContain(
      '{ step: "Editing", icon: LayoutGrid, automated: true }',
    );
    expect(source).toContain(
      '{ step: "Warming Up Account", icon: Zap, automated: true }',
    );
  });
});
