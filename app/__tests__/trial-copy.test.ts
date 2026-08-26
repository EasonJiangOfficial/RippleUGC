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
  trialPostsRemaining,
  trialRemainingSentence,
} from "@/app/trial-copy";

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

describe("the trial's copy states one number and no deadline", () => {
  it("the sentence names five posts and says out loud that there is no clock", () => {
    expect(TRIAL_LIMIT_SENTENCE).toContain(String(TRIAL_FREE_POSTS));
    expect(TRIAL_LIMIT_SENTENCE.toLowerCase()).toContain("no time limit");
  });

  it("no user-facing string promises days", () => {
    for (const s of [
      TRIAL_LIMIT_SENTENCE,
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

  it("lib/trial-gate.ts contains no comparison of a trial date to now", () => {
    const src = read("lib/trial-gate.ts");
    // The whole class of bug: `trialEndsAt.getTime() > Date.now()`.
    expect(src).not.toMatch(/trialEndsAt[\s\S]{0,40}(getTime\(\)\s*[<>]|Date\.now)/);
  });
});
