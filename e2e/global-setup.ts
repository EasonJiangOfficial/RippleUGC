/**
 * Playwright global setup — runs once before all tests.
 * Seeds a verified test user so login-dependent tests work.
 */

import dotenv from "dotenv";
import path from "path";

// Load .env.local so DATABASE_URL is available
dotenv.config({ path: path.resolve(process.cwd(), ".env.local") });

// Refuse a non-local database BEFORE any client exists. This file WRITES
// (user.upsert, campaign.create), and the repo-root .env.local points at
// PRODUCTION, so a Playwright run started from the main checkout would seed
// rows into the live customer database.
import { assertLocalDatabase } from "./assert-local-database";
assertLocalDatabase();

import { PrismaClient } from "@prisma/client";
import { boundedDatasourcesFromEnv } from "@/lib/prisma-pool-bound";
import bcrypt from "bcryptjs";
import { seedBrandPlatform } from "./seed-brand-platform";
import { resetLoginRateLimit } from "./reset-login-rate-limit";

const TEST_EMAIL = process.env.TEST_USER_EMAIL || "e2e-test@example.com";
const TEST_PASSWORD = process.env.TEST_USER_PASSWORD || "TestPassword123!";
const TEST_NAME = process.env.TEST_USER_NAME || "E2E Test User";

/**
 * The seeded creator's linked Discord snowflake.
 *
 * ⚠️ WITHOUT THIS THE ACCOUNTS SURFACE IS LOCKED AND SIX SPECS CANNOT RUN.
 * `NAV_RULES` gates `ACCOUNTS_SURFACE_PATH` ("/posts/create?accounts=1") on
 * ["discord", "campaign"], so the accounts MODAL renders the "Join the Ripple
 * Discord first" panel instead of the connect UI until the `discord` roadmap
 * step is satisfied. That step is `completed` from CONFIRMED GUILD MEMBERSHIP
 * (`assertCreatorDiscordJoin` → `discordJoined`), never from a stored flag —
 * and `checkDiscordMembershipForUser` short-circuits to `not_linked`, WITHOUT
 * asking Discord anything, while `User.discordUserId` is null. A definitive
 * `not_linked` is one of the only two reasons that BLOCK
 * (`discordJoinBlocks`), so it does not get the indeterminate escape valve
 * that makes the step `optional`.
 *
 * Measured on the sealed QA lane: e2e/accounts.spec.ts (3) and the
 * e2e/youtube.spec.ts accounts block (3) all timed out waiting for a
 * "Connect account" trigger that the locked panel never renders. Linking this
 * one column turned all six green with no product change — the bounce and the
 * lock are both deliberate, and the fixture was the thing that was wrong.
 *
 * The membership call itself goes to `discordApiBase()`, which the QA lane
 * points at its Discord stub (scripts/qa/infra/env.sh: DISCORD_API_BASE), and
 * that stub answers GET /guilds/:g/members/:u with a member object. On a
 * deployment with no Discord membership config the step is `skipped` and this
 * column is simply inert, so seeding it unconditionally is safe.
 *
 * Any snowflake-shaped literal works; it is `@unique`, so it is written out
 * once here rather than generated.
 */
const TEST_DISCORD_USER_ID =
  process.env.TEST_USER_DISCORD_ID || "900000000000000900";

async function globalSetup() {
  const prisma = new PrismaClient(boundedDatasourcesFromEnv());

  try {
    const passwordHash = await bcrypt.hash(TEST_PASSWORD, 12);

    const user = await prisma.user.upsert({
      where: { email: TEST_EMAIL },
      update: {
        passwordHash,
        name: TEST_NAME,
        emailVerified: true,
        verificationCode: null,
        verificationExpiry: null,
        plan: "PRO", // PRO so plan limits don't block E2E tests
        // See TEST_DISCORD_USER_ID — this is what unlocks the accounts modal.
        discordUserId: TEST_DISCORD_USER_ID,
        discordLinkedAt: new Date(),
      },
      create: {
        email: TEST_EMAIL,
        passwordHash,
        name: TEST_NAME,
        role: "CREATOR",
        plan: "PRO",
        emailVerified: true,
        verificationCode: null,
        verificationExpiry: null,
        discordUserId: TEST_DISCORD_USER_ID,
        discordLinkedAt: new Date(),
      },
    });

    // Ensure at least one campaign exists so the app doesn't redirect to /onboarding
    const existingCampaign = await prisma.campaign.findFirst({
      where: { userId: user.id },
    });
    if (!existingCampaign) {
      await prisma.campaign.create({
        data: {
          userId: user.id,
          name: "E2E Test Campaign",
          color: "#2563eb",
          dailyVideos: 3,
          paymentPerVideo: 25,
        },
      });
      console.log("✅ Seeded test campaign");
    }

    // Brand + creator identities for e2e/brand/** and e2e/creator/**. Safe in
    // GLOBAL setup precisely because — unlike a ConnectedAccount on the shared
    // creator — these are disjoint users that no other spec can observe. See
    // the header of e2e/seed-brand-platform.ts.
    await seedBrandPlatform(prisma);
    console.log("✅ Brand platform users ready");

    const adminEmail = process.env.TEST_ADMIN_EMAIL?.trim().toLowerCase();
    const adminPassword = process.env.TEST_ADMIN_PASSWORD || process.env.ADMIN_PASSWORD;
    if (adminEmail && adminPassword) {
      const adminData = {
        passwordHash: await bcrypt.hash(adminPassword, 12),
        name: "E2E Admin", role: "CREATOR" as const,
        adminRole: "ADMIN" as const, emailVerified: true,
      };
      await prisma.user.upsert({ where: { email: adminEmail },
        create: { email: adminEmail, ...adminData }, update: adminData });
      const admin = await prisma.user.findUniqueOrThrow({ where: { email: adminEmail },
        select: { role: true, adminRole: true, emailVerified: true } });
      if (admin.role !== "CREATOR" || admin.adminRole !== "ADMIN" || !admin.emailVerified)
        throw new Error("Local admin fixture readback failed");
      console.log("✅ Local admin fixture verified");
    }

    // Give the run a clean login budget. Without this a second run inside
    // fifteen minutes is refused as "Invalid email or password" with correct
    // credentials — see e2e/reset-login-rate-limit.ts.
    await resetLoginRateLimit(TEST_EMAIL);
    console.log("✅ Login rate limit reset for seeded users");

    console.log(`\n✅ Test user ready: ${user.email}\n`);
  } catch (err) {
    console.error("❌ Failed to seed test user:", err);
    throw err;
  } finally {
    await prisma.$disconnect();
  }
}

export default globalSetup;
