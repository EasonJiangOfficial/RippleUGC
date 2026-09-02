/**
 * ═══ THE 2026-08-31 TRIAL REDESIGN IS HALF-LANDED, AND THIS PINS WHICH HALF ══
 *
 * Owner, 2026-08-31, verbatim: *"theres no 5 posts and the trial is over, the
 * person can use normal api posting, **they have enough credits for 5 boosted
 * posts**"*. And earlier the same day, on the sidebar widget: *"It should be a
 * credits bar not like a videos left bar."*
 *
 * Read together, those sentences describe a trial that HOLDS credits and SPENDS
 * them on the boosted rail. Three pieces of that shipped:
 *
 *   1. `TRIAL_CREDIT_GRANT` — 27.5, DERIVED from the rate table
 *      (lib/credits/trial-grant.ts), sized to 5 edits + 15 boosted platform
 *      posts.
 *   2. The sidebar credits bar — `trial.creditsRemaining` on GET
 *      /api/user/plan, read from `getCreditBalance` (lib/plan.ts).
 *   3. `scripts/seed-trial-owner-testing.mts`, which puts the 27.5 on
 *      `trial@ripple.local` so the owner can test against it.
 *
 * TWO DID NOT, and both are silent:
 *
 *   · NOTHING GRANTS IT IN PRODUCTION. `app/api/auth/register/route.ts` still
 *     carries the 2026-08-13 "NO CREDIT GRANT HERE, AND THAT IS THE DESIGN"
 *     block. A real signup gets no `CreditAccount` at all.
 *   · NOTHING SPENDS IT. `debitCreditsInTx` check (0b) and `quoteCredits` both
 *     return NOT_CREDIT_METERED for a trial-funded user before any balance is
 *     read (pinned behaviourally in ./trial-debit-not-metered.test.ts).
 *
 * ═══ WHY THIS TEST EXISTS RATHER THAN A COMMENT ═══════════════════════════
 * The owner has now reported the missing credit figure on the Schedule button
 * THREE times, and the reason it survived twice is that the code READS as
 * finished: a real constant, real arithmetic, a real docblock quoting the
 * owner, real seed data on the machine he tests from — and no caller. A
 * constant with no production caller looks identical to a shipped feature from
 * every angle except this one.
 *
 * ⚠️ THIS TEST DOES NOT ENDORSE EITHER STATE. It pins the CURRENT one so the
 * next change is deliberate. Finishing the 2026-08-31 ruling means turning on
 * the grant, the debit AND the display in ONE change; when that lands, this
 * file should be REWRITTEN to assert the new truth, never deleted to make a
 * half-migration green. Turning on any ONE of the three alone is the bug this
 * guards: a granted-but-unspent balance freezes the sidebar bar at 27.5
 * forever, and a displayed-but-unspent price puts a real-looking number on a
 * button that debits nothing.
 *
 * Verified against the local dev DB on 2026-09-01: `trial@ripple.local` (MAX,
 * trialEndsAt 2026-09-08, no subscription) held exactly 27.5 credits, and
 * `newtest@ripple.local` — the same cohort, registered through the real route —
 * held no `CreditAccount` at all. That pair IS the finding.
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

describe("TRIAL_CREDIT_GRANT — defined, documented, and unwired", () => {
  it("is still the derived 27.5, so the finding is about wiring and not arithmetic", () => {
    expect(TRIAL_CREDIT_GRANT).toBe(27.5);
  });

  it("has no production caller: only a local seed script imports it", () => {
    const importers = sourceFiles(["lib", "app", "worker", "scripts"])
      .filter((f) => f !== GRANT_MODULE)
      // An IMPORT of the module, not a mention of the name — four production
      // files (lib/plan.ts, lib/trial-gate.ts, lib/editor/creator-session.ts
      // and the balance route) DISCUSS the grant in prose and none of them
      // consumes it, which is the whole shape of this finding.
      .filter((f) =>
        /^\s*import\s[^;]*?["']@?[./\w-]*credits\/trial-grant["']/m.test(
          fs.readFileSync(f, "utf8"),
        ),
      )
      .map((f) => path.relative(ROOT, f))
      .sort();

    // ⚠️ If this list ever grows a `lib/` or `app/` entry, the grant has been
    // wired and the whole docblock above is stale — rewrite it, and rewrite
    // app/api/credits/balance/route.ts's trial branch in the SAME change.
    expect(importers).toEqual(["scripts/seed-trial-owner-testing.mts"]);
  });

  it("is not granted at registration — the 2026-08-13 block still stands", () => {
    const register = fs.readFileSync(
      path.join(ROOT, "app", "api", "auth", "register", "route.ts"),
      "utf8",
    );
    expect(register).toMatch(/NO CREDIT GRANT HERE/);
    // The route may still DESCRIBE the deleted `grantTrialCredits` in that
    // block — it does, at length — so the pin is on the IMPORTS, which is
    // where a re-wiring would actually have to show up.
    expect(register).not.toMatch(/^import .*credits\/trial-grant/m);
    expect(register).not.toMatch(/^import .*credits\/cycle/m);
  });
});

describe("display and charging agree about a trial — there is no asymmetry", () => {
  const FUTURE = new Date(Date.now() + 5 * 86_400_000);
  const trial = { plan: "MAX" as const, stripeSubscriptionId: null, trialEndsAt: FUTURE };

  it("the USER predicate that gates every credit surface says a trial is not metered", () => {
    // `isCreditMeteredUser` is what `GET /api/credits/balance` answers on
    // (via `requireCreatorWithPlan`), so `{ metered: false }` for a trial —
    // which is why `PremiumPostCostSuffix` renders nothing on the Schedule
    // button. That is CONSISTENT with the charge path, not a display bug.
    expect(isCreditMeteredUser(trial)).toBe(false);
    // The TIER is metered. The user is not. That gap is the whole subject.
    expect(isCreditMeteredPlan(trial.plan)).toBe(true);
  });

  it("LITE and ADMIN are outside the credit system for their own reasons, untouched", () => {
    for (const plan of ["LITE", "FREE", "ADMIN"] as const) {
      expect(isCreditMeteredPlan(plan)).toBe(false);
      expect(
        isCreditMeteredUser({ plan, stripeSubscriptionId: null, trialEndsAt: null }),
      ).toBe(false);
    }
  });

  it("a PAYING MAX subscriber is still metered — the exemption is trial-only", () => {
    expect(
      isCreditMeteredUser({
        plan: "MAX",
        stripeSubscriptionId: "sub_live",
        trialEndsAt: FUTURE,
      }),
    ).toBe(true);
  });
});
