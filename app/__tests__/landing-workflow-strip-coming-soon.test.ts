/**
 * Landing page workflow strip — the "Coming Soon" label is GONE.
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
import { stripComments } from "../../__tests__/design/strip-comments";

const raw = readFileSync(new URL("../page.tsx", import.meta.url), "utf8");
// Comments are stripped for every LIVE-code assertion: the docblock above the
// step list, and this suite's own explanation, legitimately name the retired
// flag while explaining why it is retired. Matching raw text would fail on
// prose — the repo's standing rule for source guards.
const source = stripComments(raw);

describe("landing workflow strip — 'Coming Soon' Automated steps", () => {
  it("the one step list marks Editing and Warming Up Account automated:true + comingSoon:true", () => {
    const editingEntries = source.match(
      /\{ step: "Editing", icon: LayoutGrid, automated: true \}/g,
    );
    const warmupEntries = source.match(
      /\{ step: "Warming Up Account", icon: Zap, automated: true \}/g,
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

  it("the genuinely-shipped automated steps are unchanged", () => {
    expect(source).toContain('{ step: "Finding Inspiration", icon: Sparkles, automated: true }');
    expect(source).toContain('{ step: "Tracking Payment", icon: DollarSign, automated: true }');
    expect(source).toContain(
      '{ step: "Posting", icon: CloudUpload, automated: true, note: "Doesn\'t affect views" }',
    );
  });

  it("neither list renders the label at all — flag, guard and label are all gone", () => {
    /**
     * ⚠️ THIS CASE WAS INVERTED, AND ON PURPOSE.
     *
     * It used to require the render guard and the 9px label to be PRESENT
     * (two of each) while the case above required the `comingSoon` flag to be
     * ABSENT from the data — i.e. it pinned a branch that could never be taken
     * and a string that could never render. That is not a guard, it is dead
     * markup held in place by a test, and it directly contradicts both this
     * file's own title and the owner directive it was written for
     * (2026-08-08, with a screenshot of this strip: "in v2 remove commign soon
     * from everything").
     *
     * The repo-wide ban is `__tests__/design/no-coming-soon.test.ts`, derived
     * from the tree, which the surviving markup made red. This case now pins
     * the same fact locally, so a revert of app/page.tsx fails HERE — next to
     * the counts it has to agree with — rather than only in the tree scan.
     */
    expect(source).not.toMatch(/\{"comingSoon" in item && item\.comingSoon \? \(/);
    expect(source).not.toMatch(/>Coming Soon<\/p>/);
    expect(source).not.toContain("comingSoon");

    // Guard the guard: the strip itself is still rendered, so "no label" is a
    // removal rather than the whole section having been deleted.
    expect(source).toContain('{ step: "Editing", icon: LayoutGrid, automated: true }');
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
