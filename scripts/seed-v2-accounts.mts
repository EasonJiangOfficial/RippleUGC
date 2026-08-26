/**
 * Seed one local login per plan, plus a marketplace editor.
 *
 * LOCAL DATABASE ONLY — refuses to run against anything but localhost, because
 * `.env.local` in this repo normally points at PRODUCTION.
 *
 * Idempotent: every user is an upsert keyed on email, so re-running only
 * re-asserts plan/credits and never duplicates a row.
 *
 * Run:
 *   node --env-file=.env.local --import tsx scripts/seed-v2-accounts.mts
 */
import { PrismaClient, type Plan } from "@prisma/client";
import bcrypt from "bcryptjs";
import { provisionMarketplaceEditor } from "../lib/editor/provisioning";

const p = new PrismaClient();
const url = process.env.DATABASE_URL ?? "";
if (!/localhost|127\.0\.0\.1/.test(url)) {
  console.error("REFUSING: DATABASE_URL is not local:", url.slice(0, 40));
  process.exit(1);
}

const PASSWORD = "ripple123";
const hash = await bcrypt.hash(PASSWORD, 10);

// ULTRA is deliberately absent: the owner has ruled the tier must not exist.
const ACCOUNTS: Array<{ email: string; name: string; plan: Plan; admin?: boolean }> = [
  { email: "free@ripple.local",  name: "Free Creator",  plan: "FREE" },
  { email: "lite@ripple.local",  name: "Lite Creator",  plan: "LITE" },
  { email: "pro@ripple.local",   name: "Pro Creator",   plan: "PRO" },
  { email: "max@ripple.local",   name: "Max Creator",   plan: "MAX" },
  { email: "admin@ripple.local", name: "Admin",         plan: "ADMIN", admin: true },
  { email: "editor@ripple.local", name: "Ed the Editor", plan: "FREE" },
];

const made: Array<{ email: string; plan: string; note: string }> = [];

for (const a of ACCOUNTS) {
  const u = await p.user.upsert({
    where: { email: a.email },
    update: { plan: a.plan, emailVerified: true, onboardingCompleted: true },
    create: {
      email: a.email,
      name: a.name,
      passwordHash: hash,
      plan: a.plan,
      emailVerified: true,
      onboardingCompleted: true,
      adminRole: a.admin ? "ADMIN" : "USER",
    },
    select: { id: true, email: true, plan: true },
  });

  let note = "";
  // Credits are metered on PRO and MAX only; give them a visible balance so the
  // credit UI has something to render.
  if (a.plan === "PRO" || a.plan === "MAX") {
    const grant = a.plan === "MAX" ? 500 : 250;
    await p.creditAccount.upsert({
      where: { userId: u.id },
      update: { balanceCredits: grant },
      create: { userId: u.id, balanceCredits: grant, lifetimeGrantedCredits: grant },
    });
    note = `${grant} credits`;
  }
  made.push({ email: u.email, plan: String(u.plan), note });
}

// The editor seat. Granting it is an ADMIN-only path by design, so we act as
// the seeded admin rather than writing BrandTeamMember rows by hand — that way
// the seed exercises the same code the product uses.
const admin = await p.user.findUniqueOrThrow({ where: { email: "admin@ripple.local" }, select: { id: true } });
const ed = await p.user.findUniqueOrThrow({ where: { email: "editor@ripple.local" }, select: { id: true } });
const res = await provisionMarketplaceEditor({
  actorUserId: admin.id,
  targetUserId: ed.id,
  source: "ADMIN_DIRECT",
  globalScope: true,
});
console.log("editor provisioning:", res.ok ? "OK" : `FAILED ${res.reason}: ${res.message}`);

console.table(made);
console.log(`\nAll passwords: ${PASSWORD}`);
await p.$disconnect();
