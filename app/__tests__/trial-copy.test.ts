/**
 * NO SURFACE MAY RETYPE THE TRIAL'S NUMBER, AND NONE MAY MENTION DAYS.
 *
 * This is the guard that stops the 2026-08-15 contradictions coming back: five
 * pages each hand-typed their own claim about when the trial ends, and the code
 * enforced a sixth. Every user-facing trial string now comes from
 * `app/trial-copy.ts`, and this file fails if one drifts back out.
 */
import { readFileSync } from "node:fs";
import { stripComments } from "../../__tests__/design/strip-comments";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  TRIAL_ENDED_HEADLINE,
  TRIAL_FREE_POSTS,
  TRIAL_INCLUDES_SENTENCE,
  TRIAL_LIMIT_SENTENCE,
  TRIAL_SHORT_LABEL,
  TRIAL_TOTAL_DAYS,
  trialClosestBound,
  trialDaysLeft,
  trialDaysSentence,
  trialPostsRemaining,
  trialRemainingSentence,
} from "@/app/trial-copy";
import { TRIAL_DURATION_MS } from "@/lib/trial-gate";

const ROOT = join(__dirname, "..", "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

/** Every file that states the trial's bound to a user. */
const COPY_SURFACES = [
  "app/page.tsx",
  "app/pricing/page.tsx",
  "app/pricing/decide/page.tsx",
  "components/layout/Sidebar.tsx",
  "components/CompetitorComparisonTable.tsx",
  "lib/help/system-prompt.ts",
  "lib/notifications.ts",
];

// ⚠️ REWRITTEN 2026-08-31 — THE COPY MOVED, SO THE ASSERTIONS MOVED WITH IT.
//
// The previous pass left a note here saying `TRIAL_LIMIT_SENTENCE` was known
// stale ("There is no time limit") and could not be fixed because another
// agent owned lib/i18n. It is fixed now: the owner put the seven-day bound
// back on 2026-08-31, `isTrialOver` (lib/trial-gate.ts) enforces BOTH bounds,
// and the sentence says so — in English and in all four translations, which
// moved in the same commit.
//
// ⛔ THESE ARE NOT WEAKENED CHECKS. The old pair asserted "says there is no
// clock" and "no user-facing string promises days". Both are inverted rather
// than deleted: the sentence must now name BOTH bounds, and every OTHER
// user-facing trial string must still promise no days, because only this one
// sentence carries the day bound.
describe("the trial's copy states both bounds and which one wins", () => {
  it("the sentence names the post budget AND the day bound", () => {
    expect(TRIAL_LIMIT_SENTENCE).toContain(String(TRIAL_FREE_POSTS));
    expect(TRIAL_LIMIT_SENTENCE).toContain(String(TRIAL_TOTAL_DAYS));
    // "whichever comes first" is the load-bearing half: five videos OR seven
    // days on its own reads as a promise of the other one.
    expect(TRIAL_LIMIT_SENTENCE.toLowerCase()).toContain("whichever comes first");
    expect(TRIAL_LIMIT_SENTENCE.toLowerCase()).not.toContain("no time limit");
  });

  it("the day bound is derived, never typed", () => {
    // A literal 7 in the sentence would keep reading 7 after somebody moved
    // the trial to 14 — the exact class of bug app/trial-copy.ts exists for.
    expect(TRIAL_TOTAL_DAYS).toBe(Math.round(TRIAL_DURATION_MS / 86_400_000));
  });

  it("no OTHER user-facing string promises days", () => {
    for (const s of [
      TRIAL_SHORT_LABEL,
      TRIAL_INCLUDES_SENTENCE,
      TRIAL_ENDED_HEADLINE,
      trialRemainingSentence(0),
      trialRemainingSentence(TRIAL_FREE_POSTS),
    ]) {
      expect(s.toLowerCase()).not.toMatch(/\bdays?\b/);
    }
  });

  it("the remaining counter is clamped, so a racing double-post never renders a negative", () => {
    expect(trialPostsRemaining(0)).toBe(TRIAL_FREE_POSTS);
    expect(trialPostsRemaining(TRIAL_FREE_POSTS)).toBe(0);
    expect(trialPostsRemaining(TRIAL_FREE_POSTS + 3)).toBe(0);
    expect(trialRemainingSentence(TRIAL_FREE_POSTS - 2)).toBe(
      `2 of your ${TRIAL_FREE_POSTS} free videos left`,
    );
  });
});

/**
 * ═══ REWRITTEN AT THE v2/catchup <- main MERGE (2026-08-31) ════════════════
 *
 * This guard used to ban ANY mention of days on a trial surface, because under
 * the 2026-08-15 ruling the trial had NO clock and a day count was therefore
 * always a lie. The owner has since overridden that ruling himself — *"When I
 * said there was no clock, I didn't think about the system enough back then.
 * Override that and implement the seven-day trial thing again"* — so the trial
 * DOES end on a seven-day clock and naming days is honest again. Two of its
 * patterns (`/days? of full Max access/`, `/7-day trial/`) had become
 * assertions that the copy must NOT say something true.
 *
 * ⚠️ NARROWED, NOT WEAKENED. The property it really protects is unchanged and
 * is the whole reason `app/trial-copy.ts` exists: no surface may HARDCODE the
 * trial's numbers. Five pages once hand-typed five different claims while the
 * code enforced a sixth. A bare literal typed into a page is still a failure;
 * the same sentence built from `TRIAL_TOTAL_DAYS` / `TRIAL_FREE_POSTS` is fine,
 * because changing the constant changes the copy with it.
 *
 * ⚠️ IT ANCHORS ON *OUR* NUMBERS, NOT ON `\d+`, AND THAT IS DELIBERATE — it is
 * also how the original was built. `components/CompetitorComparisonTable.tsx`
 * legitimately hardcodes OTHER products' trials ("14-day trial only"); those
 * are facts about Later and Buffer, not claims about Ripple, and a `\d+`
 * pattern flags them as violations. Interpolating the real constants keeps the
 * guard pointed at Ripple's own promise, and it self-updates if the trial ever
 * moves to 14 days — at which point a hardcoded "14-day free trial" on one of
 * OUR surfaces correctly becomes a failure.
 *
 * ⚠️ COMMENTS ARE STRIPPED, same convention as __tests__/design/*: several of
 * these files explain the rule in prose that names the numbers, and matching
 * raw text would punish exactly the comments that keep the decision from being
 * quietly reversed.
 */
describe("no trial surface has retyped the trial's numbers as literals", () => {
  const D = String(TRIAL_TOTAL_DAYS);
  const P = String(TRIAL_FREE_POSTS);

  it.each(COPY_SURFACES)("%s builds its trial copy from the constants", (file) => {
    const src = stripComments(read(file));
    // Ripple's own day count, typed out.
    expect(src).not.toMatch(new RegExp(`\\b${D}[\\s-]?day free trial`, "i"));
    expect(src).not.toMatch(new RegExp(`\\b${D}[\\s-]?days? of full Max access`, "i"));
    expect(src).not.toMatch(new RegExp(`free trial (expires|ends) in ${D}`, "i"));
    // Ripple's own post budget, typed out.
    expect(src).not.toMatch(new RegExp(`\\b${P} free (posts?|videos?)\\b`, "i"));
    expect(src).not.toMatch(new RegExp(`trial ends after ${P} posted`, "i"));
  });
});

describe("the enforcement module and the copy cannot disagree", () => {
  it("app/trial-copy.ts re-exports the SAME constant lib/trial-gate.ts enforces", async () => {
    const gate = await import("@/lib/trial-gate");
    expect(TRIAL_FREE_POSTS).toBe(gate.TRIAL_FREE_POSTS);
  });

  // ⚠️ INVERTED, NOT DELETED (2026-08-31). It asserted the enforcement module
  // held NO date comparison at all. The owner reversed that himself: *"When I
  // said there was no clock, I didn't think about the system enough back then.
  // Override that and implement the seven-day trial thing again"*. What must
  // still never come back is the wall-clock read — `Date.now()` inside a pure
  // module — because that is what makes the gate untestable at a chosen instant.
  it("lib/trial-gate.ts compares the trial date to an INJECTED now, never Date.now()", () => {
    const src = read("lib/trial-gate.ts");
    const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    expect(code).toMatch(/trialEndsAt\.getTime\(\) <= now\.getTime\(\)/);
    expect(code).not.toMatch(/Date\.now\s*\(/);
  });
});

/**
 * ═══ THE DAY BOUND'S COPY HELPERS (owner, 2026-08-31) ══════════════════════
 * *"it should show the bar counting down seven days as well"*. The rail reads
 * these; they are pure, so the arithmetic is pinned here rather than through a
 * component render.
 */
describe("the trial's day bound", () => {
  const NOW = new Date("2026-09-01T12:00:00.000Z");
  const day = 24 * 60 * 60 * 1000;

  it("derives the total from TRIAL_DURATION_MS — never a typed 7", () => {
    expect(TRIAL_TOTAL_DAYS).toBe(Math.round(TRIAL_DURATION_MS / day));
    expect(TRIAL_TOTAL_DAYS).toBe(7);
  });

  it("rounds UP, so the last part-day still reads as a day", () => {
    expect(trialDaysLeft(new Date(NOW.getTime() + day * 3), NOW)).toBe(3);
    expect(trialDaysLeft(new Date(NOW.getTime() + day * 2.1), NOW)).toBe(3);
    expect(trialDaysLeft(new Date(NOW.getTime() + 1), NOW)).toBe(1);
  });

  // ⛔ THE ONE THAT MATTERS. `trialEndsAt` is in the past for every walled
  // account, which is a large cohort — "-2 days left" would be the most-seen
  // wrong string in the product.
  it("NEVER renders a negative — an expired trial reads as ended", () => {
    expect(trialDaysLeft(new Date(NOW.getTime() - day * 90), NOW)).toBe(0);
    expect(trialDaysLeft(NOW, NOW)).toBe(0);
    expect(trialDaysSentence(trialDaysLeft(new Date(NOW.getTime() - day), NOW))).toBe(
      "Trial ended",
    );
  });

  it("treats an absent or unparseable date as ended, never as NaN", () => {
    expect(trialDaysLeft(null, NOW)).toBe(0);
    expect(trialDaysLeft(undefined, NOW)).toBe(0);
    expect(trialDaysLeft("not-a-date", NOW)).toBe(0);
  });

  it("accepts the ISO string the plan payload actually sends", () => {
    expect(trialDaysLeft(new Date(NOW.getTime() + day * 4).toISOString(), NOW)).toBe(4);
  });

  it("says 'day' for one and 'days' for the rest", () => {
    expect(trialDaysSentence(1)).toBe("1 day left");
    expect(trialDaysSentence(5)).toBe("5 days left");
  });
});

/**
 * The copy side of `isTrialOver` — the bar must plot the bound that will end
 * the trial, or it promises runway the gate will not honour.
 */
describe("trialClosestBound — the bar shows whichever comes first", () => {
  it("draws DAYS when the clock is nearer", () => {
    const r = trialClosestBound({ daysLeft: 1, postsUsed: 0 });
    expect(r.bound).toBe("days");
    expect(r.fraction).toBeCloseTo(1 / TRIAL_TOTAL_DAYS);
  });

  it("draws POSTS when the budget is nearer", () => {
    const r = trialClosestBound({ daysLeft: TRIAL_TOTAL_DAYS, postsUsed: 4 });
    expect(r.bound).toBe("posts");
    expect(r.fraction).toBeCloseTo(1 / TRIAL_FREE_POSTS);
  });

  it("a fresh trial is full, and either bound landing empties it", () => {
    expect(trialClosestBound({ daysLeft: TRIAL_TOTAL_DAYS, postsUsed: 0 }).fraction).toBe(1);
    expect(trialClosestBound({ daysLeft: 0, postsUsed: 0 }).fraction).toBe(0);
    expect(
      trialClosestBound({ daysLeft: TRIAL_TOTAL_DAYS, postsUsed: TRIAL_FREE_POSTS })
        .fraction,
    ).toBe(0);
  });

  it("clamps — an over-spent budget or a stale clock cannot go past the ends", () => {
    expect(trialClosestBound({ daysLeft: 99, postsUsed: 0 }).fraction).toBe(1);
    expect(trialClosestBound({ daysLeft: 3, postsUsed: 99 }).fraction).toBe(0);
  });
});

/**
 * ═══ KEPT FROM `main` AT THE v2/catchup <- main MERGE (2026-08-31) ══════════
 *
 * `main` carried a guard that `lib/stripe.ts` DERIVED `TRIAL_DURATION_MS` from
 * the gate's own day constant, so "the stamp matches the gate". It was written
 * as a source regex against a layout this branch does not have: here the
 * constant LIVES in `lib/trial-gate.ts` and `lib/stripe.ts` only re-exports it,
 * so there is ONE number rather than two that must be kept equal.
 *
 * The guard is REWRITTEN, not dropped — its property is stronger on this branch
 * and still worth pinning, because the reason the constant moved (keeping the
 * Stripe SDK out of the client bundle) makes re-inlining a tempting "fix".
 */
describe("the stamp and the gate are ONE constant (kept from main, rewritten)", () => {
  it("lib/stripe.ts RE-EXPORTS TRIAL_DURATION_MS instead of redefining it", () => {
    // ⚠️ THE OWNING MODULE IS NOT ASSERTED BY PATH, ON PURPOSE. It has already
    // moved twice — lib/stripe.ts -> lib/trial-gate.ts (to keep the Stripe SDK
    // out of the client bundle) -> lib/trial-duration.ts (a leaf, to break an
    // import cycle). Pinning today's path would fail the next legitimate move
    // while catching nothing. The PROPERTY that matters is that `lib/stripe.ts`
    // forwards the constant rather than declaring a second copy of the number.
    const src = read("lib/stripe.ts");
    expect(src).toMatch(/export\s*\{\s*TRIAL_DURATION_MS\s*\}\s*from\s*"@\//);
    // No second definition anywhere in the module.
    expect(src).not.toMatch(/const\s+TRIAL_DURATION_MS\s*=/);
  });

  it("the value Stripe stamps IS the value the gate enforces", async () => {
    // Whatever module owns it, these three must be the same number: what
    // registration stamps, what `isTrialOver` compares against, and what the
    // copy renders.
    const gate = await import("@/lib/trial-gate");
    const stripeMod = await import("@/lib/stripe");
    expect(stripeMod.TRIAL_DURATION_MS).toBe(gate.TRIAL_DURATION_MS);
    // ...and the copy's day total is derived from that same number.
    expect(TRIAL_TOTAL_DAYS).toBe(Math.round(gate.TRIAL_DURATION_MS / 86_400_000));
  });
});
