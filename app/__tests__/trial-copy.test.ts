/**
 * THE TRIAL IS SEVEN DAYS ON PRODUCTION, AND NO SURFACE MAY RETYPE THE NUMBER.
 *
 * ═══ RULING HISTORY — BOTH ENTRIES ARE LOAD-BEARING ════════════════════════
 *
 * 2026-08-15 — FIVE POSTED VIDEOS, NO CLOCK. Owner, verbatim: *"for trial
 *   contradctions fix them it should be 5 free psots"*. Shipped as `a83aec3d4`
 *   / PR #1423, which pinned that rule with
 *   `lib/__tests__/trial-is-five-posts.test.ts`.
 *
 * 2026-08-29 — REVERTED TO SEVEN DAYS, PRODUCTION ONLY. Owner, verbatim:
 *   *"revert production free trial to what it was bfeore for production"* and
 *   *"the free trial for v2 is the 5 post thing, for the production right now
 *   its should still be the 7 day thing"*. `lib/__tests__/trial-is-five-posts.test.ts`
 *   was DELETED with the rule it pinned — this file replaces it as the thing
 *   that pins the trial rule on `main`.
 *
 * ⚠️ `v2/catchup` KEEPS the five-post trial and has `a83aec3d4` as an ancestor,
 * so a `v2/catchup` → `main` merge will most likely take V2's side and silently
 * undo the revert. If this file starts failing after such a merge, the merge
 * resolved the trial rule wrong — do not "fix" the test. See the hazard list in
 * `app/trial-copy.ts`.
 *
 * The property this file enforces: every user-facing trial string comes from
 * `app/trial-copy.ts`, whose number comes from `TRIAL_DAYS` in
 * `lib/trial-gate.ts`, which is the same constant `lib/stripe.ts` derives
 * `TRIAL_DURATION_MS` from and the gate enforces. Copy cannot promise a
 * different trial than the code gives.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  TRIAL_DAYS,
  TRIAL_ENDED_HEADLINE,
  TRIAL_INCLUDES_SENTENCE,
  TRIAL_LIMIT_SENTENCE,
  TRIAL_SHORT_LABEL,
  trialDaysRemaining,
  trialRemainingSentence,
} from "@/app/trial-copy";

const ROOT = join(__dirname, "..", "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

/** Every file that states the trial's bound to a user. */
const COPY_SURFACES = [
  "app/page.tsx",
  // The landing copy moved OUT of app/page.tsx when it was split into a thin
  // server component plus a client body (see app/page.tsx's own note). Without
  // this entry the guard below reads a file with no trial copy in it and passes
  // vacuously.
  "app/LandingClient.tsx",
  "app/pricing/page.tsx",
  "app/pricing/decide/page.tsx",
  "components/layout/Sidebar.tsx",
  "components/CompetitorComparisonTable.tsx",
  "lib/help/system-prompt.ts",
  "lib/notifications.ts",
];

describe("the trial's copy states one number, and it is a day count", () => {
  it("the trial is seven days", () => {
    expect(TRIAL_DAYS).toBe(7);
  });

  it("every user-facing string names the same day count", () => {
    for (const s of [
      TRIAL_SHORT_LABEL,
      TRIAL_LIMIT_SENTENCE,
      TRIAL_INCLUDES_SENTENCE,
      TRIAL_ENDED_HEADLINE,
    ]) {
      expect(s).toContain(String(TRIAL_DAYS));
    }
  });

  it("no user-facing string promises a post budget — that rule is V2's, not production's", () => {
    for (const s of [
      TRIAL_SHORT_LABEL,
      TRIAL_LIMIT_SENTENCE,
      TRIAL_INCLUDES_SENTENCE,
      TRIAL_ENDED_HEADLINE,
      trialRemainingSentence(0),
      trialRemainingSentence(TRIAL_DAYS),
    ]) {
      expect(s.toLowerCase()).not.toMatch(/\bfree (posts|videos)\b/);
      expect(s.toLowerCase()).not.toMatch(/no time limit/);
    }
  });

  it("the countdown is clamped at both ends, so it never renders a negative or an over-count", () => {
    expect(trialDaysRemaining(TRIAL_DAYS)).toBe(TRIAL_DAYS);
    expect(trialDaysRemaining(0)).toBe(0);
    expect(trialDaysRemaining(-3)).toBe(0);
    expect(trialDaysRemaining(TRIAL_DAYS + 3)).toBe(TRIAL_DAYS);
    expect(trialRemainingSentence(0)).toBe("Your free trial has ended.");
    expect(trialRemainingSentence(1)).toBe("1 day left in your free trial");
    expect(trialRemainingSentence(2)).toBe("2 days left in your free trial");
  });
});

describe("no trial surface has retyped the trial's bound", () => {
  it.each(COPY_SURFACES)("%s never claims a post budget", (file) => {
    const src = read(file);
    expect(src).not.toMatch(/\b5 free posts?\b/i);
    expect(src).not.toMatch(/five (free )?(posted )?videos/i);
    expect(src).not.toMatch(/trial ends after \d+ posted/i);
  });
});

describe("the enforcement module and the copy cannot disagree", () => {
  it("app/trial-copy.ts re-exports the SAME constant lib/trial-gate.ts holds", async () => {
    const gate = await import("@/lib/trial-gate");
    expect(TRIAL_DAYS).toBe(gate.TRIAL_DAYS);
  });

  it("lib/stripe.ts derives TRIAL_DURATION_MS from TRIAL_DAYS, so the stamp matches the gate", async () => {
    const src = read("lib/stripe.ts");
    expect(src).toMatch(/TRIAL_DURATION_MS\s*=\s*TRIAL_DAYS\s*\*/);
    // No hardcoded day count may reappear alongside it.
    expect(src).not.toMatch(/TRIAL_DURATION_MS\s*=\s*\d+\s*\*/);
  });

  it("lib/trial-gate.ts DOES compare the trial date to now — that is the reverted rule", () => {
    const src = read("lib/trial-gate.ts");
    expect(src).toMatch(/trialEndsAt[\s\S]{0,60}getTime\(\)/);
    expect(src).not.toMatch(/TRIAL_FREE_POSTS/);
  });
});
