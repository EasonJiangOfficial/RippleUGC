/**
 * Landing page workflow strip — "Editing" and "Warming Up Account" switch
 * from the "You" chip to the "Automated" chip with a small "Coming Soon"
 * label underneath (owner-approved small-UI batch, 2026-07-24). A
 * `comingSoon` flag keeps them distinguishable from the genuinely-shipped
 * automated steps (Finding Inspiration, Posting, Tracking Payment), which
 * must NOT carry the flag or the label.
 *
 * Two duplicate step lists exist on this page (desktop TIMELINE_STEPS +
 * ScrollTimeline, and the mobile compact vertical timeline) and must stay in
 * sync — this suite pins both.
 *
 * app/page.tsx is a heavy "use client" component (three.js Brain3D, framer-
 * motion, several ssr:false dynamic imports), so a full jsdom render is both
 * slow and fragile. This mirrors the repo's static-source guard convention
 * (app/__tests__/landing-nav-no-marketplace.test.ts, landing-no-ai-feedback.test.ts).
 */
import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";

const source = readFileSync(new URL("../page.tsx", import.meta.url), "utf8");

describe("landing workflow strip — 'Coming Soon' Automated steps", () => {
  it("both step lists mark Editing and Warming Up Account automated:true + comingSoon:true", () => {
    const editingEntries = source.match(
      /\{ step: "Editing", icon: LayoutGrid, automated: true, comingSoon: true \}/g,
    );
    const warmupEntries = source.match(
      /\{ step: "Warming Up Account", icon: Zap, automated: true, comingSoon: true \}/g,
    );
    // One in the desktop TIMELINE_STEPS const, one in the mobile inline array.
    expect(editingEntries).toHaveLength(2);
    expect(warmupEntries).toHaveLength(2);

    // No stale `automated: false` entry for either step survives anywhere.
    expect(source).not.toContain('{ step: "Editing", icon: LayoutGrid, automated: false }');
    expect(source).not.toContain(
      '{ step: "Warming Up Account", icon: Zap, automated: false }',
    );
  });

  it("genuinely-shipped automated steps do NOT carry comingSoon", () => {
    expect(source).toContain('{ step: "Finding Inspiration", icon: Sparkles, automated: true }');
    expect(source).toContain('{ step: "Tracking Payment", icon: DollarSign, automated: true }');
    expect(source).toContain(
      '{ step: "Posting", icon: CloudUpload, automated: true, note: "Doesn\'t affect views" }',
    );
  });

  it("both renders (desktop ScrollTimeline + mobile compact timeline) gate a 'Coming Soon' label on the comingSoon flag", () => {
    const guards = source.match(/\{"comingSoon" in item && item\.comingSoon \? \(/g);
    expect(guards).toHaveLength(2);
    const labels = source.match(/>Coming Soon<\/p>/g);
    expect(labels).toHaveLength(2);
  });

  it("Filming stays the sole non-automated ('You') step — matches the '5 of 6 automated' stat copy", () => {
    expect(source).toContain('{ step: "Filming", icon: Play, automated: false }');
    // Exactly one `automated: false` per list (Filming) — Editing/Warming Up
    // Account no longer count against the "5 of 6" figure.
    const falseEntries = source.match(/automated: false/g);
    expect(falseEntries).toHaveLength(2); // desktop list + mobile list, one each
  });
});
