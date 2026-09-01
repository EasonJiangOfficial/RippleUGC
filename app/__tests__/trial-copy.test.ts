/**
 * NO SURFACE MAY RETYPE THE TRIAL'S NUMBER, AND NONE MAY MENTION DAYS.
 *
 * This is the guard that stops the 2026-08-15 contradictions coming back: five
 * pages each hand-typed their own claim about when the trial ends, and the code
 * enforced a sixth. Every user-facing trial string now comes from
 * `app/trial-copy.ts`, and this file fails if one drifts back out.
 */
import { readFileSync } from "node:fs";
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

describe("no trial surface has retyped a day count", () => {
  it.each(COPY_SURFACES)("%s never says '7-day trial' or 'N days ... trial'", (file) => {
    const src = read(file);
    expect(src).not.toMatch(/7[\s-]?day free trial/i);
    expect(src).not.toMatch(/7[\s-]?day trial/i);
    expect(src).not.toMatch(/free trial (expires|ends) in/i);
    expect(src).not.toMatch(/days? of full Max access/i);
    expect(src).not.toMatch(/left in free trial/i);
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
