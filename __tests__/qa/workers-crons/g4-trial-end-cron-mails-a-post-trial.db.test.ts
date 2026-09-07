/**
 * workers-crons G4 — MOVED TO THE RULING (2026-09-06). Was RED; the FINDING was
 * wrong, the cron was right, and this file now pins the rule the code actually
 * implements plus the new half the owner added today.
 *
 * ═══ WHY THE FINDING WAS REFUTED — THE PREMISE WAS A SUPERSEDED RULING ═════
 * G4 was filed as: "the trial is FIVE POSTS with no clock (lib/trial-gate.ts
 * TRIAL_FREE_POSTS), but worker/index.ts trial-end-alerts still selects on a
 * `trialEndsAt` window, so on day 6/7 every trial creator with posts left is
 * told their trial is over." Every fact in that sentence is checkable, and the
 * first one is FALSE as of two weeks before the finding was filed.
 *
 * The owner moved the trial rule THREE times, and the finding quoted revision
 * two as if it were current. All three are recorded verbatim in the module
 * header of lib/trial-gate.ts:
 *
 *   1. 2026-08-15 — *"for trial contradctions fix them it should be 5 free
 *      psots"*. The clock was DELETED. This is the ruling the finding cites.
 *   2. 2026-08-31 (earlier) — *"When I said there was no clock, I didn't think
 *      about the system enough back then. Override that and implement the
 *      seven-day trial thing again"*. Clock back, budget kept, briefly BOTH.
 *   3. 2026-08-31 (later, CURRENT) — *"what do you mean whichever one comes
 *      first, it should be 7 days, theres no 5 posts and the trial is over, the
 *      person can use normal api posting, they have enough credits for 5
 *      boosted posts"*. THE CLOCK ALONE.
 *
 * ⛳ THE AUTHORITY, WITH THE LINE: **lib/trial-gate.ts:366 `isTrialOver`** is
 * the one predicate the trial ends on, and its whole body is
 * `user.trialEndsAt && user.trialEndsAt.getTime() <= now.getTime()`. It reads
 * NO post count. `TRIAL_FREE_POSTS` (lib/trial-gate.ts:94) survives as a
 * DESCRIPTION of what the credit grant buys — its own docblock says "⛔ FIVE
 * POSTS ENDS NOTHING" — and `needsTrialDecision` (:407), `isTrialFunded` and
 * `unpaidTrialOverAt` (:507) all route through `isTrialOver`.
 *
 * So POSTS DO NOT END THE TRIAL, THE CLOCK DOES, AND ONLY THE CLOCK. Given
 * that, the cron's `trialEndsAt` window is not a bug — it is the rule — and a
 * creator with 2 of 5 posts used and `trialEndsAt` yesterday IS in a finished
 * trial and SHOULD be told so. G4's option 3 ("keep the 7-day clock as a real
 * deadline… then the cron is correct as it stands and the FINDING is wrong")
 * is the one that holds, and the owner had already said it out loud on
 * 2026-08-31. He said it again on 2026-09-06 in temporal words: *"when the
 * trial ends"*, *"outside of their trial period"*.
 *
 * ⚠️ THE TWO ARTEFACTS G4 CITED AS CONTRARY EVIDENCE ARE STALE, NOT AUTHORITY.
 * docs/V2-DEPLOY-RUNBOOK.md's "There is no day-6–7 trial-end burst" and the
 * memory note "Trial is 5 posts — SHIPPED" both date from the 08-15 ruling and
 * were never revised when it was superseded twice on 08-31. Prose does not
 * outrank the owner's own later words or the predicate they were written into.
 *
 * ═══ WHAT THIS FILE PINS NOW, AND WHY NOTHING WAS WEAKENED ═════════════════
 * The old assertions REQUIRED the shape the finding called defective —
 * `trialEndsAt: { not: null }` and `if (left > 1) continue;` in the cron,
 * `trialEndsAt = +7 days` in lib/auth.ts — and its last assertion required
 * `sendTrialEndingEmail` to write NO `EmailOutbox` row. Under the current
 * ruling that last assertion asserts a BUG: it demanded silence from a
 * correct, wanted email.
 *
 * Every one of those four assertions is still here. Three are UNCHANGED (the
 * shape is correct, so pinning it is now a guard rather than a complaint) and
 * the fourth is INVERTED to demand the email actually lands, which is a
 * strictly stronger claim than "no row exists". Then two whole cases are ADDED
 * for the owner's 2026-09-06 ruling. The file asserts more than it did.
 */
import { afterAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { prisma } from "@/lib/prisma";
import { sendTrialEndingEmail } from "@/lib/notifications";
import {
  TRIAL_FREE_POSTS,
  isTrialOver,
  unpaidTrialOverAt,
} from "@/lib/trial-gate";
import { trialLapsedHoldReason } from "@/lib/posts/trial-hold";

const RUN = `g4-${Date.now().toString(36)}`;
const email = `${RUN}@qa.ripple.local`;
afterAll(async () => {
  await prisma.emailOutbox.deleteMany({ where: { to: email } });
  await prisma.user.deleteMany({ where: { email } });
  await prisma.$disconnect();
});

describe("G4 the trial ends on the clock, and only the clock", () => {
  it("isTrialOver reads the date and never the post count", () => {
    const day = 24 * 3600 * 1000;
    const now = new Date("2026-09-06T12:00:00.000Z");
    const base = { plan: "MAX", stripeSubscriptionId: null } as const;

    // The finding's own scenario: posts spent, days left. STILL TRIALING.
    // Under the 08-15 ruling this would have been "over"; it is not.
    expect(
      isTrialOver(
        {
          ...base,
          trialEndsAt: new Date(now.getTime() + day),
          trialPostsPublished: TRIAL_FREE_POSTS,
        },
        now,
      ),
    ).toBe(false);

    // The mirror: no posts spent, days up. OVER.
    expect(
      isTrialOver(
        {
          ...base,
          trialEndsAt: new Date(now.getTime() - day),
          trialPostsPublished: 0,
        },
        now,
      ),
    ).toBe(true);

    // And the count is inert across its whole range at a fixed instant.
    for (let used = 0; used <= TRIAL_FREE_POSTS + 3; used++) {
      expect(
        isTrialOver(
          {
            ...base,
            trialEndsAt: new Date(now.getTime() + day),
            trialPostsPublished: used,
          },
          now,
        ),
      ).toBe(false);
    }
  });

  it("a MAX trial creator with 2 of 5 posts used and trialEndsAt yesterday is selected and correctly told the trial ended", async () => {
    // ── The three shape assertions, UNCHANGED from the red version. They now
    // guard the correct implementation instead of pinning a defect: the cron
    // must keep keying on the clock, and signup must keep stamping it.
    const src = readFileSync(path.resolve(process.cwd(), "worker/index.ts"), "utf8");
    const i = src.indexOf('safeWithCronLock("trial-end-alerts"');
    const block = src.slice(i, src.indexOf("cron.schedule(", i + 1));
    expect(block).toMatch(/trialEndsAt: \{ not: null \}/);
    expect(block).toMatch(/if \(left > 1\) continue;/);
    expect(readFileSync(path.resolve(process.cwd(), "lib/auth.ts"), "utf8")).toMatch(/trialEndsAt: new Date\(Date\.now\(\) \+ 7 \* 24 \* 60 \* 60 \* 1000\)/);

    const u = await prisma.user.create({ data: { email, name: "QA G4", plan: "MAX", emailVerified: true, trialEndsAt: new Date(Date.now() - 24 * 3600 * 1000), trialDecisionMade: false, stripeSubscriptionId: null } });
    // Exactly the cron's query (worker/index.ts trial-end-alerts).
    const selected = await prisma.user.findMany({ where: { plan: "MAX", stripeSubscriptionId: null, trialDecisionMade: false, trialEndsAt: { not: null }, id: u.id }, select: { email: true, trialEndsAt: true } });
    expect(selected.length).toBe(1);
    const left = Math.max(0, Math.ceil((selected[0].trialEndsAt!.getTime() - Date.now()) / 86_400_000));
    expect(left).toBe(0); // the cron mails this user

    await sendTrialEndingEmail(email, left);
    const row = await prisma.emailOutbox.findFirst({ where: { to: email }, select: { subject: true, messageKey: true } });

    // ── THE INVERTED ASSERTION. The red version demanded `subject: undefined`
    // on the grounds that "a creator with posts left in a post-counted trial
    // must never be told it ended". The trial is not post-counted, so that
    // invariant does not exist and its test was demanding silence from a
    // correct email. The creator's trial HAS ended and telling them is the
    // entire purpose of this cron — the alternative is a silent lockout at
    // /pricing/decide with no warning.
    const postsLeft = TRIAL_FREE_POSTS - 2;
    expect(postsLeft).toBe(3); // posts genuinely remain, and it changes nothing
    expect(row?.subject).toBe("Your RippleUGC free trial has ended");
    expect(row?.messageKey).toBe(`trial-days:${email}:0`);
  }, 30_000);

  it("ruling (A): that same creator's leftover posts are PAUSED, not published", async () => {
    // Owner, 2026-09-06: *"for the trial ending the posts that are leftover
    // when the trial ends shuoldnt go up and should be paused"*. Read the REAL
    // row back and ask the predicate the publish worker asks.
    const owner = await prisma.user.findUnique({
      where: { email },
      select: {
        plan: true,
        trialEndsAt: true,
        stripeSubscriptionId: true,
      },
    });
    expect(owner).not.toBeNull();
    expect(trialLapsedHoldReason({ user: owner }, new Date())).toMatch(/^Paused:/);

    // ⛳ AND IT IS RECOVERABLE. The single write a Stripe checkout makes clears
    // the hold with no backfill and no per-post bookkeeping.
    expect(
      trialLapsedHoldReason(
        { user: { ...owner!, stripeSubscriptionId: "sub_paid" } },
        new Date(),
      ),
    ).toBeNull();
  }, 30_000);

  it("ruling (B): the same creator cannot book a boosted post past the trial", async () => {
    // Owner, 2026-09-06: *"for boosted posting it should know if a person is
    // scheudlign a post outside of their trial period and prevent them from
    // doing that"*. Same predicate, asked at the proposed slot instead of now.
    const owner = (await prisma.user.findUnique({
      where: { email },
      select: { plan: true, trialEndsAt: true, stripeSubscriptionId: true },
    }))!;
    const endsAt = owner.trialEndsAt!;
    expect(unpaidTrialOverAt(owner, new Date(endsAt.getTime() - 1))).toBe(false);
    expect(unpaidTrialOverAt(owner, endsAt)).toBe(true);
    expect(unpaidTrialOverAt(owner, new Date(endsAt.getTime() + 86_400_000))).toBe(true);
  }, 30_000);
});
