/**
 * Landing page workflow strip — "Editing" and "Warming Up Account" switch
 * from the "You" chip to the "Automated" chip with a small "Coming Soon"
 * label underneath (owner-approved small-UI batch, 2026-07-24). A
 * `comingSoon` flag keeps them distinguishable from the genuinely-shipped
 * automated steps (Finding Inspiration, Posting, Tracking Payment), which
 * must NOT carry the flag or the label.
 *
 * ═══ UPDATED BY THE RIPPLE x LINEAR REDESIGN ══════════════════════════════
 * docs/design/RIPPLE-LINEAR-SPEC.md. The counts below went from 2 to 1, and
 * that is the guard getting STRONGER, not weaker.
 *
 * This suite used to say: "Two duplicate step lists exist on this page
 * (desktop TIMELINE_STEPS + ScrollTimeline, and the mobile compact vertical
 * timeline) and must stay in sync — this suite pins both." Pinning both was
 * the only defence against a drift that was possible ONLY because the same six
 * steps were written out twice. The redesign renders one `TIMELINE_STEPS`
 * const responsively, so there is no second list to drift from: the property
 * this file existed to protect is now structural rather than asserted.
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

const source = readFileSync(new URL("../page.tsx", import.meta.url), "utf8");

describe("landing workflow strip — 'Coming Soon' Automated steps", () => {
  it("the one step list marks Editing and Warming Up Account automated:true + comingSoon:true", () => {
    const editingEntries = source.match(
      /\{ step: "Editing", icon: LayoutGrid, automated: true, comingSoon: true \}/g,
    );
    const warmupEntries = source.match(
      /\{ step: "Warming Up Account", icon: Zap, automated: true, comingSoon: true \}/g,
    );
    // ONE list now — the mobile copy is gone, so a second match would mean a
    // duplicate list has crept back in.
    expect(editingEntries).toHaveLength(1);
    expect(warmupEntries).toHaveLength(1);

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
    const guards = source.match(/\{"comingSoon" in item && item\.comingSoon \? \(/g);
    expect(guards).toHaveLength(1);
    const labels = source.match(/>Coming Soon<\/p>/g);
    expect(labels).toHaveLength(1);
  });

  it("Filming stays the sole non-automated ('You') step — matches the '5 of 6' stat copy", () => {
    expect(source).toContain('{ step: "Filming", icon: Play, automated: false }');
    // Exactly one `automated: false` in the whole file (Filming) — Editing and
    // Warming Up Account no longer count against the "5 of 6" figure.
    const falseEntries = source.match(/automated: false/g);
    expect(falseEntries).toHaveLength(1);
    // And the copy those six entries have to agree with is really on the page.
    expect(source).toContain('value: "5 of 6"');
  });
});
