/**
 * Trial copy must not drift from the constants that actually enforce it.
 *
 * The defect this guards: `app/page.tsx` used to say "Not a countdown" while
 * `app/pricing/page.tsx` said "7-day free trial" while `lib/trial-gate.ts`
 * cut people off on day 7. Three hand-typed numbers, three different facts.
 * `app/trial-copy.ts` is now the one place the number is read from; this test
 * proves both pages actually consume it (rather than a fresh hardcoded literal)
 * and that its own number still matches the real enforcing constant.
 *
 * ═══ THE 7-DAY BOUND IS GONE (owner ruling, 2026-08-15) ════════════════════
 * Verbatim: *"for trial contradctions fix them it should be 5 free psots"*.
 * The assertions that used to pin `TRIAL_DAYS` against `TRIAL_DURATION_MS` are
 * INVERTED, not deleted: `TRIAL_DURATION_MS` still exists and still sets
 * `trialEndsAt` (now purely a "this account HAS a trial" marker), so the thing
 * worth pinning is that no copy surface renders a day count DERIVED from it.
 */
import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
import {
  TRIAL_FREE_POSTS,
  TRIAL_LIMIT_SENTENCE,
  trialPostsRemaining,
  trialRemainingSentence,
} from "../trial-copy";
import { TRIAL_FREE_POSTS as GATE_TRIAL_FREE_POSTS } from "@/lib/trial-gate";
// SERVER-SIDE ONLY IMPORT — see the "NOT IMPORTED" note in trial-copy.ts for
// why the page copy itself can't pull this in. Tests run in Node, never in a
// browser bundle, so importing it here is exactly the safe half of that split.
import { TRIAL_DURATION_MS } from "@/lib/stripe";

const MS_PER_DAY = 24 * 60 * 60 * 1000;

describe("app/trial-copy.ts matches the real enforcing constants", () => {
  it("TRIAL_FREE_POSTS is read from lib/trial-gate.ts, not retyped", () => {
    expect(TRIAL_FREE_POSTS).toBe(GATE_TRIAL_FREE_POSTS);
  });

  it("the shared sentence states the post bound, DERIVED not retyped", () => {
    expect(TRIAL_LIMIT_SENTENCE).toContain(String(TRIAL_FREE_POSTS));
  });

  // ⚠️ INVERTED, NOT DELETED. Was "TRIAL_DAYS matches lib/stripe.ts's
  // TRIAL_DURATION_MS" and "the shared sentence states BOTH bounds and the
  // first-to-hit rule". Both were correct for a trial with a clock. There
  // isn't one, so the same facts now have to be asserted the other way round.
  it("the sentence claims NO day bound and no first-to-hit rule", () => {
    expect(TRIAL_LIMIT_SENTENCE).not.toMatch(/whichever comes first/i);
    expect(TRIAL_LIMIT_SENTENCE).not.toMatch(/\d+[\s-]days?\b/i);
    expect(TRIAL_LIMIT_SENTENCE).not.toMatch(/\bweeks?\b|\bexpires?\b/i);
  });

  it("no copy surface renders a day count derived from TRIAL_DURATION_MS", () => {
    // `TRIAL_DURATION_MS` still exists and still stamps `trialEndsAt` — that is
    // deliberate (the column is the "has a trial" marker). What must never
    // return is a page turning it back into user-facing days.
    const days = TRIAL_DURATION_MS / MS_PER_DAY;
    expect(days).toBeGreaterThan(0); // it is still a real duration…
    expect(TRIAL_LIMIT_SENTENCE).not.toContain(String(days)); // …and still unsaid.
    // Stripped: the docblock legitimately NAMES `TRIAL_DURATION_MS` to explain
    // why it is deliberately not consumed here. Only live source counts.
    const copySource = stripComments(
      readFileSync(new URL("../trial-copy.ts", import.meta.url), "utf8"),
    );
    expect(copySource).not.toMatch(/TRIAL_DURATION_MS/);
    expect(copySource).not.toMatch(/TRIAL_DAYS/);
  });
});

describe("the remaining-posts counter that replaced the countdown", () => {
  it("counts down VIDEOS, derived from the constant", () => {
    expect(trialPostsRemaining(0)).toBe(TRIAL_FREE_POSTS);
    expect(trialPostsRemaining(3)).toBe(TRIAL_FREE_POSTS - 3);
  });

  it("clamps at zero — a racing double-post must not render a negative", () => {
    expect(trialPostsRemaining(TRIAL_FREE_POSTS)).toBe(0);
    expect(trialPostsRemaining(TRIAL_FREE_POSTS + 4)).toBe(0);
  });

  it("renders the owner's shape: 'N of your 5 free videos left'", () => {
    expect(trialRemainingSentence(3)).toBe(`2 of your ${TRIAL_FREE_POSTS} free videos left`);
  });

  it("says something honest at zero rather than '0 left'", () => {
    expect(trialRemainingSentence(TRIAL_FREE_POSTS)).toMatch(/posted all/i);
    expect(trialRemainingSentence(99)).toMatch(/posted all/i);
  });

  it("never mentions days, at any value", () => {
    for (let used = 0; used <= TRIAL_FREE_POSTS + 2; used++) {
      expect(trialRemainingSentence(used)).not.toMatch(/day|week|expire/i);
    }
  });
});

/**
 * A literal `\d+-day` / `\d+ days` / `\d+ videos` in one of these two page
 * sources is exactly how the original defect happened: a number typed by
 * hand instead of interpolated from `app/trial-copy.ts`. These regexes only
 * match digit LITERALS in the source text — `{TRIAL_FREE_POSTS}` is an
 * identifier, not a digit, so a page that correctly interpolates the shared
 * constant passes untouched.
 */
// Comments discuss the trial's numbers at length (by design — see the
// docblocks in app/page.tsx and app/trial-copy.ts) and must not trip this
// scan; only rendered/live source counts. Mirrors the stripper in
// lib/editor/__tests__/tax-form-privacy.test.ts.
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

describe("no page hardcodes a trial number that could disagree with the constants", () => {
  const pages = [
    ["app/page.tsx", readFileSync(new URL("../page.tsx", import.meta.url), "utf8")],
    [
      "app/pricing/page.tsx",
      readFileSync(new URL("../pricing/page.tsx", import.meta.url), "utf8"),
    ],
  ] as const;

  const DAY_LITERAL = /\d+[\s-]day/i;
  const VIDEO_COUNT_LITERAL = /\b\d+\s+(?:free\s+)?(?:posted\s+)?videos?\b/i;

  it.each(pages)("%s has no hardcoded '<N>-day' / '<N> days' claim", (name, source) => {
    expect(stripComments(source)).not.toMatch(DAY_LITERAL);
  });

  it.each(pages)("%s has no hardcoded '<N> videos' trial claim", (name, source) => {
    expect(stripComments(source)).not.toMatch(VIDEO_COUNT_LITERAL);
  });

  it.each(pages)("%s imports the shared trial-copy constants", (name, source) => {
    expect(source).toMatch(/from "@\/app\/trial-copy"/);
  });

  it.each(pages)("%s renders the shared TRIAL_LIMIT_SENTENCE", (name, source) => {
    expect(source).toMatch(/\{TRIAL_LIMIT_SENTENCE\}/);
  });

  // ⚠️ INVERTED, NOT DELETED. Was "app/page.tsx no longer claims the trial is
  // not a countdown" — true while there WAS a clock. There isn't one now, so
  // the claim is honest and the assertion that matters is the opposite: no
  // trial-copy surface may reintroduce a countdown promise.
  it.each(pages)("%s makes no day-bound or countdown claim at all", (name, source) => {
    const live = stripComments(source);
    expect(live).not.toMatch(/whichever comes first/i);
    expect(live).not.toMatch(/days? (?:left|remaining)/i);
    expect(live).not.toMatch(/trial (?:expires|ends) in\b/i);
  });
});
