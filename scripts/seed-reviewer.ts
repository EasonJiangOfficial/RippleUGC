/**
 * Seed (or update) the admin-role account given to platform App Review teams
 * (Meta, TikTok, YouTube, etc.). One login works for every platform's
 * reviewer — adminRole bypasses the posting gate.
 *
 * Why this exists:
 *   Posting (instagram_business_content_publish / TikTok video.publish /
 *   future YouTube uploads) is gated behind canPostForUser() — normal users
 *   see "Coming Soon" until the permission is approved. Admin-role users
 *   bypass the gate so a reviewer can record / reproduce the end-to-end
 *   posting flow in production without exposing posting to the public.
 *
 * Idempotent — safe to re-run; it upserts on email.
 *
 * Usage:
 *   npx dotenv -e .env.local -- npx tsx scripts/seed-reviewer.ts
 *
 * Override defaults via env:
 *   REVIEWER_EMAIL=...    (default: reviewer@rippleugc.com)
 *   REVIEWER_PASSWORD=... (default: reviewer123!)
 *   REVIEWER_NAME=...     (default: App Reviewer)
 */
import bcrypt from "bcryptjs";
import { prisma } from "@/lib/prisma";

const DEFAULT_EMAIL = "reviewer@rippleugc.com";
const DEFAULT_PASSWORD = "reviewer123!";
const DEFAULT_NAME = "App Reviewer";

async function main(): Promise<void> {
  const email = (process.env.REVIEWER_EMAIL ?? DEFAULT_EMAIL).toLowerCase();
  const password = process.env.REVIEWER_PASSWORD ?? DEFAULT_PASSWORD;
  const name = process.env.REVIEWER_NAME ?? DEFAULT_NAME;

  if (password.length < 8) {
    throw new Error("REVIEWER_PASSWORD must be at least 8 characters.");
  }

  const passwordHash = await bcrypt.hash(password, 12);

  // Trial dates: give the reviewer a year so nothing expires mid-review.
  const oneYearFromNow = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000);

  // adminRole stays USER so middleware.ts blocks this account from /admin*
  // and /api/admin (no access to platform-wide cost/usage/user data). The
  // posting gate is opened via the REVIEWER_EMAIL_LIST check in
  // canPostForUser(), not via adminRole.
  const user = await prisma.user.upsert({
    where: { email },
    create: {
      email,
      name,
      passwordHash,
      adminRole: "USER",
      plan: "PRO",
      planExpiresAt: oneYearFromNow,
      trialEndsAt: oneYearFromNow,
      emailVerified: true,
      onboardingCompleted: true,
      role: "CREATOR",
    },
    update: {
      // Always re-set the password (lets you rotate by re-running the script).
      passwordHash,
      adminRole: "USER",
      plan: "PRO",
      planExpiresAt: oneYearFromNow,
      emailVerified: true,
      onboardingCompleted: true,
    },
    select: {
      id: true,
      email: true,
      adminRole: true,
      plan: true,
      emailVerified: true,
    },
  });

  console.log("[seed-reviewer] ✓ reviewer account ready");
  console.log("  email      :", user.email);
  console.log("  adminRole  :", user.adminRole, "(USER — no /admin access)");
  console.log("  plan       :", user.plan);
  console.log("  userId     :", user.id);
  console.log("");
  console.log("Password: set via REVIEWER_PASSWORD env (not printed for safety).");
  console.log("Posting bypass: granted because this email is in REVIEWER_EMAILS.");
  console.log("Give the email + password (whatever you set) to App Review.");
}

main()
  .catch((err: unknown) => {
    console.error("[seed-reviewer] failed:", err);
    process.exit(1);
  })
  .finally(() => {
    void prisma.$disconnect();
  });
