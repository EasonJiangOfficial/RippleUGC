/**
 * workers-crons G4 — the trial is FIVE POSTS with no clock (lib/trial-gate.ts
 * TRIAL_FREE_POSTS; docs/V2-DEPLOY-RUNBOOK.md ~:1377 "There is no day-6–7
 * trial-end burst"), but worker/index.ts "30 9 * * *" trial-end-alerts still
 * selects on a `trialEndsAt` window and mails "Your RippleUGC free trial has
 * ended" / "ends in 1 day". Signup (lib/auth.ts) still stamps trialEndsAt =
 * +7 days, so on day 6/7 every trial creator with posts left is told their
 * trial is over. Lane DB. Expected: RED (SERIOUS: wrong status told).
 *
 * ═══ LEFT RED ON PURPOSE — THIS NEEDS AN OWNER RULING (2026-09-06) ═════════
 * The defect is confirmed. The fix is not, and the test as written cannot be
 * made green by any change to the files this unit owns (worker/**, lib/queue,
 * lib/cron-lock, lib/alerts/**, lib/worker*):
 *
 *   · its first three assertions REQUIRE the current shape to still be there
 *     — `trialEndsAt: { not: null }` and `if (left > 1) continue;` inside the
 *     `trial-end-alerts` block, and `trialEndsAt = +7 days` in lib/auth.ts —
 *     so deleting or re-keying the cron makes the test fail earlier, not pass;
 *   · its final assertion calls `sendTrialEndingEmail` DIRECTLY and requires
 *     it to write no `EmailOutbox` row. That is lib/notifications.ts, and
 *     lib/auth.ts is the other half. Neither is this unit's to edit.
 *
 * THE THREE OPTIONS, for the owner to pick:
 *
 *   1. DELETE the cron and the email. The trial is five posts with no clock
 *      (lib/trial-gate.ts TRIAL_FREE_POSTS), so a day-6/7 "your trial ended"
 *      mail is false for every creator with posts left. Smallest, and matches
 *      the shipped product. Cost: no trial-end nudge exists at all.
 *   2. RE-KEY it to the posts counter. Mail when the creator has ONE free post
 *      left, and again at zero; drop `trialEndsAt` from the WHERE entirely and
 *      stop stamping it at signup. Keeps the nudge, tells the truth, and is
 *      the largest change (auth, notifications, copy, and this test).
 *   3. KEEP the 7-day clock as a real deadline — i.e. rule that the trial is
 *      five posts OR seven days, whichever ends first. Then the cron is
 *      correct as it stands and the FINDING is wrong. This contradicts
 *      docs/V2-DEPLOY-RUNBOOK.md ~:1377 ("There is no day-6-7 trial-end
 *      burst") and memory's "Trial is 5 posts - SHIPPED", so it needs the
 *      owner to say it out loud.
 *
 * Whichever is picked, this file's assertions have to be rewritten with it —
 * they currently pin the defective shape in place. Nothing was weakened,
 * skipped or deleted here; the red is the finding, still standing.
 */
import { afterAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { prisma } from "@/lib/prisma";
import { sendTrialEndingEmail } from "@/lib/notifications";
import { TRIAL_FREE_POSTS } from "@/lib/trial-gate";

const RUN = `g4-${Date.now().toString(36)}`;
const email = `${RUN}@qa.ripple.local`;
afterAll(async () => {
  await prisma.emailOutbox.deleteMany({ where: { to: email } });
  await prisma.user.deleteMany({ where: { email } });
  await prisma.$disconnect();
});

describe("G4 trial-end-alerts keys on a clock the trial no longer has", () => {
  it("a MAX trial creator with 2 of 5 posts used and trialEndsAt yesterday is selected and told the trial ended", async () => {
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
    expect(left).toBe(0); // the cron would mail this user
    await sendTrialEndingEmail(email, left);
    const row = await prisma.emailOutbox.findFirst({ where: { to: email }, select: { subject: true, messageKey: true } });
    const postsLeft = TRIAL_FREE_POSTS - 2;
    // Invariant: a creator with posts left in a post-counted trial must never be told it ended.
    expect({ postsLeft, subject: row?.subject }).toEqual({ postsLeft, subject: undefined });
  }, 30_000);
});
