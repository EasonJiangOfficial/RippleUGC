/**
 * G4 cited the superseded August 15 no-clock trial. The August 31 ruling
 * restored a seven-day deadline: exhausting credits does not end a trial.
 * September 7 moves the fresh creator's start to explicit Decide acceptance.
 * Keep real query/email/outbox proof for legacy trials and accepted FREE users;
 * neither signup nor remaining post count starts or extends that clock.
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
import { TRIAL_END_REMINDER_WHERE, trialEndReminderDaysLeft } from "@/lib/plan/trial-end-reminder";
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
    // Reminders follow the clock; September 7 moves its start from signup
    // to explicit acceptance, while retaining legacy native trial support.
    const src = readFileSync(path.resolve(process.cwd(), "worker/index.ts"), "utf8");
    const i = src.indexOf('safeWithCronLock("trial-end-alerts"');
    const block = src.slice(i, src.indexOf("cron.schedule(", i + 1));
    expect(block).toContain("where: TRIAL_END_REMINDER_WHERE");
    expect(block).toContain("trialEndReminderDaysLeft(user, now)");
    expect(readFileSync(path.resolve(process.cwd(), "lib/auth.ts"), "utf8")).toMatch(/trialEndsAt: null/);

    const u = await prisma.user.create({ data: { email, name: "QA G4", plan: "MAX", emailVerified: true, trialEndsAt: new Date(Date.now() - 24 * 3600 * 1000), trialDecisionMade: false, stripeSubscriptionId: null } });
    // Exactly the cron's query (worker/index.ts trial-end-alerts).
    const selected = await prisma.user.findMany({ where: { ...TRIAL_END_REMINDER_WHERE, id: u.id }, select: { email: true, trialEndsAt: true } });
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

 it("selects a fresh FREE creator only after acceptance and excludes billed/completed choices", async () => {
  const user = await prisma.user.create({ data: { email: `${RUN}-fresh@qa.ripple.local`, plan: "FREE", emailVerified: true, creatorTrialOfferAt: new Date() } });
  const selected = () => prisma.user.count({ where: { ...TRIAL_END_REMINDER_WHERE, id: user.id } });
  try {
   expect(await selected()).toBe(0);
   const now = new Date();
   const accepted = new Date(now.getTime() - 7 * 86_400_000);
   await prisma.user.update({ where: { id: user.id }, data: { creatorTrialAcceptedAt: accepted, trialEndsAt: now, trialDecisionMade: false } });
   expect(await selected()).toBe(1);
   expect(trialEndReminderDaysLeft({ creatorTrialAcceptedAt: accepted, trialEndsAt: now }, now)).toBe(0);
   await prisma.user.update({ where: { id: user.id }, data: { stripeSubscriptionId: `sub_${RUN}` } });
   expect(await selected()).toBe(0);
   await prisma.user.update({ where: { id: user.id }, data: { stripeSubscriptionId: null, creatorTrialCompletedAt: now } });
   expect(await selected()).toBe(0);
  } finally { await prisma.user.delete({ where: { id: user.id } }); }
 });
