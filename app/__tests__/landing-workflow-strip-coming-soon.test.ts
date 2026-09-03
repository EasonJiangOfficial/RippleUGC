/**
 * Landing page workflow strip — "Editing" and "Warming Up Account" switch
 * from the "You" chip to the "Automated" chip with a small "Coming Soon"
 * label underneath (owner-approved small-UI batch, 2026-07-24). A
 * `comingSoon` flag keeps them distinguishable from the genuinely-shipped
 * automated steps (Finding Inspiration, Posting, Tracking Payment), which
 * must NOT carry the flag or the label.
 *
 * ═══ COUNTS ARE 2 AGAIN — THE LANDING PAGE WAS REVERTED ═════════════════
 * The Ripple x Linear redesign rendered ONE responsive `TIMELINE_STEPS` const,
 * so these counts were tightened from 2 to 1. PR #1446 then held the marketing
 * page back at production's version, which restores the two duplicate step
 * lists (the desktop `TIMELINE_STEPS` const and the mobile compact vertical
 * timeline). The guard was not reverted with it, so `main` has been red on
 * this file since — every failure reading "expected 1, got 2".
 *
 * Going back to 2 is NOT the guard getting weaker. With two hand-maintained
 * copies of the same six steps, "both say the same thing" is the only property
 * worth pinning, and it is the exact drift this suite was originally written
 * to catch. When the page next dedupes, tighten these back to 1.
 *
 * Every product fact it pins is unchanged and still checked — which two steps
 * carry `comingSoon`, which three do not, that Filming is the sole "You" step
 * backing the "5 of 6" copy, and that the label is gated on the flag rather
 * than hardcoded. Only the duplication count moved.
 *
 * app/page.tsx is a "use client" component (framer-motion, browser-only nav
 * state), so a full jsdom render is slower and more fragile than reading the
 * source. This mirrors the repo's static-source guard convention
 * (app/__tests__/landing-nav-no-marketplace.test.ts, landing-no-ai-feedback.test.ts).
 */
import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";

const source = readFileSync(new URL("../LandingClient.tsx", import.meta.url), "utf8");

describe("landing workflow strip — 'Coming Soon' Automated steps", () => {
  it("the one step list marks Editing and Warming Up Account automated:true + comingSoon:true", () => {
    const editingEntries = source.match(
      /\{ step: "Editing", icon: LayoutGrid, automated: true, comingSoon: true \}/g,
    );
    const warmupEntries = source.match(
      /\{ step: "Warming Up Account", icon: Zap, automated: true, comingSoon: true \}/g,
    );
    // TWO lists — the desktop const and the mobile compact timeline. Both are
    // pinned so they cannot drift apart; a count of 1 would mean one copy was
    // edited and the other left behind.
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

  it("the render gates its 'Coming Soon' label on the comingSoon flag, never hardcoding it", () => {
    // One guard + one label per list, so two of each.
    const guards = source.match(/\{"comingSoon" in item && item\.comingSoon \? \(/g);
    expect(guards).toHaveLength(2);
    const labels = source.match(/>Coming Soon<\/p>/g);
    expect(labels).toHaveLength(2);
  });

  it("Filming stays the sole non-automated ('You') step — matches the '5 of 6' stat copy", () => {
    expect(source).toContain('{ step: "Filming", icon: Play, automated: false }');
    // One `automated: false` per list (Filming, twice) — Editing and Warming
    // Up Account do not count against the "5 of 6" figure in either copy.
    const falseEntries = source.match(/automated: false/g);
    expect(falseEntries).toHaveLength(2);
    // And the copy those six entries have to agree with is really on the page.
    // The reverted page renders it as an animated counter rather than the
    // redesign's plain `value: "5 of 6"` string — once per list, so twice.
    const fiveOfSix = source.match(/<AnimatedCounter value=\{5\} \/> of 6/g);
    expect(fiveOfSix).toHaveLength(2);
  });
});
