/**
 * workers-crons G4 — the trial is FIVE POSTS with no clock (lib/trial-gate.ts
 * TRIAL_FREE_POSTS; docs/V2-DEPLOY-RUNBOOK.md ~:1377 "There is no day-6–7
 * trial-end burst"), but worker/index.ts "30 9 * * *" trial-end-alerts still
 * selects on a `trialEndsAt` window and mails "Your RippleUGC free trial has
 * ended" / "ends in 1 day". Signup (lib/auth.ts) still stamps trialEndsAt =
 * +7 days, so on day 6/7 every trial creator with posts left is told their
 * trial is over. Lane DB. Expected: RED (SERIOUS: wrong status told).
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
