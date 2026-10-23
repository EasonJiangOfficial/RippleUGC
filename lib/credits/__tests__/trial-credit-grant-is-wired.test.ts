/**
 * ═══ THE 2026-08-31 TRIAL REDESIGN IS FINISHED, AND THIS PINS THAT ══════════
 *
 * ⚠️ THIS FILE WAS `trial-credit-grant-is-unwired.test.ts` UNTIL 2026-09-01.
 * It was written the day before to pin the BROKEN half-landed state — a real
 * constant, real arithmetic, real seed data, and no caller. It is RENAMED and
 * REWRITTEN rather than deleted, exactly as its own docblock instructed:
 * *"when that lands, this file should be REWRITTEN to assert the new truth,
 * never deleted to make a half-migration green"*. The three claims it pinned
 * are now inverted one for one, so a regression to the old state fails here.
 *
 * ═══ THE RULING IT NOW PINS (owner, 2026-08-31) ════════════════════════════
 * Verbatim: *"trial is run out of time"* / *"but still issue credits"*. And,
 * on funding it: *"I'm subsidizing the trial credits"* / *"Don't worry about
 * where they came from. Just issue them"* / *"Credit running out during the
 * trial is not a worry for me. That's fine."*
 *
 * So, precisely:
 *   · the trial ENDS on the seven-day clock, and ONLY the clock;
 *   · credits are REAL currency INSIDE that window — granted at trial start,
 *     actually spent, actually shown;
 *   · running out of them ends NOTHING. It only means no more PAID actions.
 *
 * The three legs the old file said were missing, and where they landed:
 *   1. GRANTED — `grantTrialCredits` (lib/credits/activation.ts), called from
 *      every path that stamps a fresh `User.trialEndsAt`.
 *   2. SPENT — `debitCreditsInTx` / `quoteCredits` (lib/credits/debit.ts) no
 *      longer carry a trial bypass; check (0b) is a tombstone comment.
 *   3. SHOWN — `isCreditMeteredUser` (lib/credits/plans.ts) no longer excludes
 *      a trial, so GET /api/credits/balance reports numbers and
 *      `PremiumPostCostSuffix` renders the cost on the Schedule button.
 *
 * ⛔ ALL THREE OR NONE. Turning any ONE of them off alone is the bug the old
 * file guarded and this one still guards from the other side: a granted-but-
 * unspent balance freezes the sidebar bar at 30 forever, and a displayed-but-
 * unspent price puts a real-looking number on a button that debits nothing.
 *
 * ═══ SPEC CHANGED 2026-10-23: THE GRANT LEG IS OFF ═════════════════════════
 * Owner: *"Just offer editing services for Pro and Max. Don't offer any
 * credits."* No trial start grants credits any more — not the claim route,
 * not the admin trialDays control, not the false-positive restore. The trial's
 * edits are bounded by `TRIAL_FREE_EDITS` (lib/editor/trial-subsidy.ts), not
 * by a balance. `grantTrialCredits` itself stays in lib/credits/activation.ts
 * as dead code for the follow-up deletion. The "WIRED" tests below are
 * rewritten to pin that the trial-start paths do NOT call it.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

import { TRIAL_CREDIT_GRANT } from "../trial-grant";
import { isCreditMeteredUser, isCreditMeteredPlan } from "../plans";

const ROOT = process.cwd();

/** Every first-party source file, minus tests and the module under scan. */
function sourceFiles(dirs: readonly string[]): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name === "node_modules" || e.name === "__tests__" || e.name === ".next") continue;
        walk(full);
        continue;
      }
      if (!/\.(ts|tsx|mts)$/.test(e.name)) continue;
      if (/\.test\.(ts|tsx)$/.test(e.name)) continue;
      out.push(full);
    }
  };
  for (const d of dirs) walk(path.join(ROOT, d));
  return out;
}

const GRANT_MODULE = path.join(ROOT, "lib", "credits", "trial-grant.ts");

function read(...parts: string[]): string {
  return fs.readFileSync(path.join(ROOT, ...parts), "utf8");
}

describe("TRIAL_CREDIT_GRANT — derived, and WIRED", () => {
  it("is the derived 20 — five edits (owner, 2026-10-21: trial 20)", () => {
    // 5 x EDIT(4); the boosted-post half ended 2026-10-21. ⛔ Do not type this number into
    // lib/credits/trial-grant.ts; it is computed from the rate table on
    // purpose, so it moves with a new table version by construction.
    expect(TRIAL_CREDIT_GRANT).toBe(20);
  });

  it("the applier still lives in lib/credits/activation.ts, and no trial-start route imports it", () => {
    const importers = sourceFiles(["lib", "app", "worker", "scripts"])
      .filter((f) => f !== GRANT_MODULE)
      // An IMPORT of the module, not a mention of the name. ⚠️ The path is
      // written BOTH ways in the tree — `@/lib/credits/trial-grant` from
      // outside the folder and a bare `./trial-grant` from its siblings — and
      // matching only the first form is what made the original version of this
      // assertion miss the applier sitting next door.
      .filter((f) =>
        /^\s*import\s[^;]*?["'](?:@\/lib\/credits|\.{1,2})\/trial-grant["']/m.test(
          fs.readFileSync(f, "utf8"),
        ),
      )
      .map((f) => path.relative(ROOT, f))
      .sort();

    // The applier is still defined (dead code until the follow-up deletion).
    expect(importers).toContain("lib/credits/activation.ts");
    // SPEC CHANGED 2026-10-23: the balance route no longer reports a trial
    // allotment (monthlyAllotmentCredits is always 0), and the claim route
    // grants nothing.
    expect(importers).not.toContain("app/api/credits/balance/route.ts");
    expect(importers).not.toContain("app/api/pricing/decision/trial/route.ts");

    // And the barrel re-exports it, which is how the rest of the app reaches
    // both the number and the applier. A re-export is not an import, so it is
    // asserted on the text rather than through the scan above.
    expect(read("lib", "credits", "index.ts")).toMatch(
      /export \{[^}]*TRIAL_CREDIT_GRANT[^}]*\} from "\.\/trial-grant";/,
    );
    expect(read("lib", "credits", "index.ts")).toMatch(/grantTrialCredits/);
  });

  it("waits for explicit trial acceptance instead of funding signup", () => {
    for (const source of [read("app", "api", "auth", "register", "route.ts"), read("lib", "auth.ts")]) {
      expect(source).not.toMatch(/grantTrialCredits/);
      expect(source).toMatch(/plan: "FREE"/);
      expect(source).toMatch(/trialEndsAt: null/);
    }
    // SPEC CHANGED 2026-10-23: the claim stamps the clock and grants nothing.
    const claim = read("app", "api", "pricing", "decision", "trial", "route.ts");
    expect(claim).not.toMatch(/postCreditEntryInTx/);
    expect(claim).not.toMatch(/TRIAL_CREDIT_GRANT/);
    expect(claim).not.toMatch(/grantTrialCredits/);
    expect(claim).toMatch(/creatorTrialAcceptedAt: acceptedAt/);
    expect(claim).toMatch(/trialEndsAt,/);
  });

  it("no operator trial path grants credits (spec changed 2026-10-23)", () => {
    // ⛔ This used to pin the OPPOSITE: each path that stamps a fresh
    // `User.trialEndsAt` had to call grantTrialCredits. The owner withdrew
    // trial credits, so each must now stamp the trial and grant nothing.
    // (scripts/migrate-pre-v2-users-to-trial.ts is a one-off V1 sweep outside
    // this change and is not asserted either way.)
    for (const parts of [
      ["app", "api", "admin", "route.ts"], // the operator trialDays control
      ["lib", "connected-account", "trial-restore.ts"], // admin false-positive undo
    ]) {
      expect(read(...parts), parts.join("/")).not.toMatch(/^\s*import[^;]*grantTrialCredits/m);
      expect(read(...parts), parts.join("/")).not.toMatch(/grantTrialCredits\(/);
    }
  });

  it("grants ONCE per account for its whole lifetime — no window in the key", () => {
    const activation = read("lib", "credits", "activation.ts");
    // ⛔ The idempotency key is the credit ACCOUNT id and nothing else. A key
    // carrying a date, a trial window, or a cycle would let an operator mint
    // 30 credits per toggle of the admin trial control.
    expect(activation).toMatch(/idempotencyKey: `credit-trial-grant:\$\{account\.id\}`/);
    // ⛔ AND IT IS NOT A CYCLE GRANT. No cycleKey, no CreditCycleEvent — a
    // cycle grant would claim a billing period the trial has not paid for.
    const fn = activation.slice(activation.indexOf("export async function grantTrialCredits"));
    expect(fn).not.toMatch(/cycleKey/);
    expect(fn).not.toMatch(/creditCycleEvent/);
  });
});

describe("the three legs are all on — grant, spend, display", () => {
  it("NOTHING SPENDS IT is over: debit.ts carries no trial bypass", () => {
    const debit = read("lib", "credits", "debit.ts");
    // The bypass read the trial columns to decide. No executable reference to
    // `isTrialFunded` may remain — only the tombstone comments that explain
    // why it left.
    expect(debit).not.toMatch(/^import .*trial-gate/m);
    expect(debit).not.toMatch(/if \(trialUser && isTrialFunded/);
  });

  it("the USER predicate that gates every credit surface says a trial IS metered", () => {
    const FUTURE = new Date(Date.now() + 5 * 86_400_000);
    const trial = { plan: "MAX" as const, stripeSubscriptionId: null, trialEndsAt: FUTURE };
    // ⚠️ THE INVERSION. This used to be `false`, and that single value is what
    // made a trialing creator credit-INVISIBLE everywhere at once: no balance
    // card, no ledger, and no cost on the Schedule button.
    expect(isCreditMeteredUser(trial)).toBe(true);
    // The TIER was always metered. The gap between the two is what closed.
    expect(isCreditMeteredPlan(trial.plan)).toBe(true);
  });

  it("⛔ ZERO CREDITS IS NOT AN ENDING — only the clock is", () => {
    // The trial's END lives in exactly one predicate and it reads one column.
    // Owner, 2026-08-31: *"trial is run out of time"*. He has reversed himself
    // on this twice; the clock is the current and final ruling.
    const gate = read("lib", "trial-gate.ts");
    const isTrialOver = gate.slice(
      gate.indexOf("export function isTrialOver"),
      gate.indexOf("export function needsTrialDecision"),
    );
    // Resolve the rollout's permanent clock before falling back to a native
    // trial. app/__tests__/trial-copy.test.ts checks both injected boundaries.
    expect(isTrialOver).toContain("creatorRolloutTrialEndsAt(user) ?? user.trialEndsAt");
    expect(isTrialOver).toMatch(/trialEndsAt\.getTime\(\) <= now\.getTime\(\)/);
    // ⛔ Nothing about a balance, a credit, or a post count may appear in it.
    for (const forbidden of [/balance/i, /credit/i, /trialPostsPublished/, /scheduledPosts/]) {
      expect(isTrialOver).not.toMatch(forbidden);
    }
  });

  it("⛔ the nightly cron still grants a trial NOTHING — 30 once, not 190 a month", () => {
    // The single most dangerous consequence of metering the trial: a trialing
    // creator resolves to MAX, so without this skip the cycle driver would hand
    // them MAX's full monthly allotment, every month, permanently — credits
    // roll over and nothing sweeps them.
    const driver = read("lib", "credits", "cycle-driver.ts");
    expect(driver).toMatch(/if \(isTrialFunded\(user, now\)\) \{/);
  });
});

describe("LITE and ADMIN are untouched by any of it", () => {
  it("stay outside the credit system, each for its own reason", () => {
    for (const plan of ["LITE", "FREE", "ADMIN"] as const) {
      expect(isCreditMeteredPlan(plan)).toBe(false);
      expect(
        isCreditMeteredUser({ plan, stripeSubscriptionId: null, trialEndsAt: null }),
      ).toBe(false);
    }
  });

  it("a LITE user on a (nonsensical) trial marker is STILL not metered", () => {
    // Tier wins for a non-metered tier: the trial change may not drag LITE in.
    expect(
      isCreditMeteredUser({
        plan: "LITE",
        stripeSubscriptionId: null,
        trialEndsAt: new Date(Date.now() + 86_400_000),
      }),
    ).toBe(false);
  });

  it("a PAYING MAX subscriber is still metered — nothing regressed upward", () => {
    expect(
      isCreditMeteredUser({
        plan: "MAX",
        stripeSubscriptionId: "sub_live",
        trialEndsAt: new Date(Date.now() + 5 * 86_400_000),
      }),
    ).toBe(true);
  });
});
