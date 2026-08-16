/**
 * Trial copy must not drift from the constants that actually enforce it.
 *
 * The defect this guards: `app/page.tsx` used to say "Not a countdown" while
 * `app/pricing/page.tsx` said "7-day free trial" while `lib/trial-gate.ts`
 * actually enforces `trialPostsPublished >= TRIAL_FREE_POSTS` OR
 * `trialEndsAt <= now` — whichever comes first. Three hand-typed numbers,
 * three different facts. `app/trial-copy.ts` is now the one place those
 * numbers are read from; this test proves both pages actually consume it
 * (rather than a fresh hardcoded literal) and that its own numbers still
 * match the real enforcing constants.
 */
import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
import { TRIAL_FREE_POSTS, TRIAL_DAYS, TRIAL_LIMIT_SENTENCE } from "../trial-copy";
import { TRIAL_FREE_POSTS as GATE_TRIAL_FREE_POSTS } from "@/lib/trial-gate";
// SERVER-SIDE ONLY IMPORT — see the "NOT IMPORTED" note in trial-copy.ts for
// why the page copy itself can't pull this in. Tests run in Node, never in a
// browser bundle, so importing it here is exactly the safe half of that
// split: it can still catch drift even though the client code can't read it.
import { TRIAL_DURATION_MS } from "@/lib/stripe";

const MS_PER_DAY = 24 * 60 * 60 * 1000;

describe("app/trial-copy.ts matches the real enforcing constants", () => {
  it("TRIAL_FREE_POSTS is read from lib/trial-gate.ts, not retyped", () => {
    expect(TRIAL_FREE_POSTS).toBe(GATE_TRIAL_FREE_POSTS);
  });

  it("TRIAL_DAYS matches lib/stripe.ts's TRIAL_DURATION_MS", () => {
    // If someone changes the real trial length in lib/stripe.ts and forgets
    // this file, this is the assertion that fails instead of the pages
    // silently going stale.
    expect(TRIAL_DAYS * MS_PER_DAY).toBe(TRIAL_DURATION_MS);
  });

  it("the shared sentence states both bounds and the first-to-hit rule", () => {
    expect(TRIAL_LIMIT_SENTENCE).toContain(String(TRIAL_FREE_POSTS));
    expect(TRIAL_LIMIT_SENTENCE).toContain(String(TRIAL_DAYS));
    expect(TRIAL_LIMIT_SENTENCE).toMatch(/whichever comes first/i);
  });
});

/**
 * A literal `\d+-day` / `\d+ days` / `\d+ videos` in one of these two page
 * sources is exactly how the original defect happened: a number typed by
 * hand instead of interpolated from `app/trial-copy.ts`. These regexes only
 * match digit LITERALS in the source text — `{TRIAL_DAYS}` and
 * `{TRIAL_FREE_POSTS}` are identifiers, not digits, so a page that correctly
 * interpolates the shared constants passes untouched.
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

  it("app/page.tsx no longer claims the trial is not a countdown", () => {
    // Stripped: the docblock explaining THIS fix legitimately quotes the old
    // claim to say why it's gone (same convention as
    // app/__tests__/landing-pricing-lite-tier.test.ts's "makes NO seven-day
    // claim" case) — only the rendered copy must not say it.
    expect(stripComments(pages[0][1])).not.toMatch(/not a countdown/i);
  });

  it("both surfaces render the shared TRIAL_LIMIT_SENTENCE (which states the first-to-hit rule)", () => {
    expect(pages[0][1]).toMatch(/\{TRIAL_LIMIT_SENTENCE\}/);
    expect(pages[1][1]).toMatch(/\{TRIAL_LIMIT_SENTENCE\}/);
  });
});
