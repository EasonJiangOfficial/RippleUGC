/**
 * Create (or reset) a LOCAL creator account that is mid-TRIAL, so the owner can
 * test the 5-free-post rule end to end.
 *
 * Owner, 2026-08-27: *"also create an account thats on trial on local so I can
 * test the 5 post thing too"*.
 *
 * ─── WHAT MAKES AN ACCOUNT "ON TRIAL" ──────────────────────────────────────
 * `trialEndsAt !== null` is a MARKER, not an expiry (lib/trial-gate.ts:17), and
 * `trialDecisionMade === false` means they have not yet chosen a paid plan. A
 * trialing account resolves to MAX. The five free posts are DERIVED by counting
 * `ScheduledPost` rows in trial-counted statuses — there is no counter to set,
 * so this seeds ZERO posts and the budget is genuinely untouched.
 *
 * LOCAL ONLY — refuses any non-localhost DATABASE_URL.
 *
 * Run:
 *   node --env-file=.env.local --import tsx scripts/seed-trial-account.mts
 *
 * Options (env):
 *   TRIAL_EMAIL=trial@ripple.local     the account to create/reset
 *   TRIAL_PASSWORD=ripple123           its password
 */
import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";

const db = new PrismaClient();
const url = process.env.DATABASE_URL ?? "";
if (!/localhost|127\.0\.0\.1/.test(url)) {
  console.error("REFUSING: DATABASE_URL is not local ->", url.slice(0, 40));
  process.exit(1);
}

const email = process.env.TRIAL_EMAIL ?? "trial@ripple.local";
const password = process.env.TRIAL_PASSWORD ?? "ripple123";
const passwordHash = await bcrypt.hash(password, 10);

const existing = await db.user.findUnique({ where: { email }, select: { id: true } });

// A trial that has NOT been decided. `trialEndsAt` in the future keeps it
// obviously live; the gate reads the marker, not the clock.
const trialFields = {
  plan: "MAX" as const,
  trialEndsAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
  trialDecisionMade: false,
  stripeSubscriptionId: null,
  stripeCustomerId: null,
  emailVerified: true,
  role: "CREATOR" as const,
  adminRole: "USER" as const,
};

const user = existing
  ? await db.user.update({ where: { email }, data: { ...trialFields, passwordHash } })
  : await db.user.create({
      data: { email, name: "Trial Tester", passwordHash, ...trialFields },
    });

// The budget is DERIVED from posts, so clear them rather than setting a counter.
const wiped = await db.scheduledPost.deleteMany({ where: { userId: user.id } });

const posts = await db.scheduledPost.count({ where: { userId: user.id } });
console.log(`${existing ? "reset" : "created"} ${email}`);
console.log(`  password:          ${password}`);
console.log(`  plan:              ${user.plan} (a trial resolves to MAX)`);
console.log(`  trialEndsAt:       ${user.trialEndsAt?.toISOString()}`);
console.log(`  trialDecisionMade: ${user.trialDecisionMade}`);
console.log(`  posts removed:     ${wiped.count}`);
console.log(`  posts now:         ${posts}  -> all 5 free posts available`);

await db.$disconnect();
