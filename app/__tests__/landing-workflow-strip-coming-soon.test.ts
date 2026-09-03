/**
 * Landing page workflow strip — the "Coming Soon" label is GONE.
 *
 * ═══ WHY THIS GUARD FLIPPED ════════════════════════════════════════════════
 * This file used to PIN the opposite: "Editing" and "Warming Up Account"
 * carried `automated: true, comingSoon: true` and each of the two renders
 * gated a 9px "Coming Soon" line on that flag (owner-approved small-UI batch,
 * 2026-07-24). Owner directive 2026-08-08, with a screenshot of this exact
 * strip: "in v2 remove commign soon from everything".
 *
 * The rows were self-contradictory: `automated: true` paints the green
 * "Automated" check, so the same row said BOTH "included and automated" and
 * "not available yet". The flag, both render branches, and the label were
 * deleted. The steps stay `automated: true` — that half was the truth.
 *
 * The guard is INVERTED rather than deleted, because the flag was re-added
 * once already and a silent regression here ships the words to the marketing
 * page. A repo-wide version of this (every live surface under app/ +
 * components/) lives in __tests__/design/no-coming-soon.test.ts; this file
 * stays because it also pins the SHAPE of the two duplicate step lists, which
 * must remain in sync.
 *
 * app/page.tsx is a heavy "use client" component (three.js Brain3D, framer-
 * motion, several ssr:false dynamic imports), so a full jsdom render is both
 * slow and fragile. This mirrors the repo's static-source guard convention
 * (app/__tests__/landing-nav-no-marketplace.test.ts, landing-no-ai-feedback.test.ts).
 */
import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
import { stripComments } from "../../__tests__/design/strip-comments";

const raw = readFileSync(new URL("../LandingClient.tsx", import.meta.url), "utf8");
// Comments are stripped for every LIVE-code assertion: the docblock above the
// step list, and this suite's own explanation, legitimately name the retired
// flag while explaining why it is retired. Matching raw text would fail on
// prose — the repo's standing rule for source guards.
const source = stripComments(raw);

describe("landing workflow strip — no 'Coming Soon' anywhere", () => {
  it("the stripper still works on this file (guards the guard)", () => {
    // If stripComments ever returned "" (or ate the whole file), every
    // absence assertion below would pass vacuously.
    expect(raw.length).toBeGreaterThan(50_000);
    expect(source.length).toBe(raw.length);
    expect(source).toContain('{ step: "Filming", icon: Play, automated: false }');
    // Positive control, independent of this page's contents: the matcher DOES
    // fire on live code and does NOT fire on the same words in a comment.
    expect(stripComments('const x = { comingSoon: true };')).toMatch(/comingSoon/);
    expect(stripComments('// comingSoon\n/* Coming Soon */\n')).not.toMatch(
      /coming[^A-Za-z]{0,8}soon/i,
    );
  });

  it("no live code carries a comingSoon flag or a 'Coming Soon' label", () => {
    expect(source).not.toMatch(/comingSoon/);
    expect(source).not.toMatch(/coming[^A-Za-z]{0,8}soon/i);
    expect(source).not.toMatch(/>Coming Soon<\/p>/);
    // The render branches that read the flag are gone too — not just the data.
    expect(source).not.toMatch(/"comingSoon" in item/);
  });

  it("both step lists mark Editing and Warming Up Account automated:true, flagless", () => {
    const editingEntries = source.match(
      /\{ step: "Editing", icon: LayoutGrid, automated: true \}/g,
    );
    const warmupEntries = source.match(
      /\{ step: "Warming Up Account", icon: Zap, automated: true \}/g,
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

  it("Filming stays the sole non-automated ('You') step — matches the '5 of 6 automated' stat copy", () => {
    expect(source).toContain('{ step: "Filming", icon: Play, automated: false }');
    // Exactly one `automated: false` per list (Filming) — Editing/Warming Up
    // Account no longer count against the "5 of 6" figure.
    const falseEntries = source.match(/automated: false/g);
    expect(falseEntries).toHaveLength(2); // desktop list + mobile list, one each
  });
});
