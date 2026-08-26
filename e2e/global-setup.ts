/**
 * Playwright global setup — runs once before all tests.
 * Seeds a verified test user so login-dependent tests work.
 */

import dotenv from "dotenv";
import { envLocalPath } from "./env-local-path";

// Load .env.local so DATABASE_URL is available. Resolved via `envLocalPath()`
// rather than plain `process.cwd()` because a git worktree has no `.env.local`
// of its own — see that module.
dotenv.config({ path: envLocalPath() });

// ⛔ Refuse a non-local database BEFORE any client is constructed. This file
// WRITES (user.upsert, campaign.create), and envLocalPath() can resolve to the
// main checkout whose DATABASE_URL points at PRODUCTION — so a Playwright run
// started from there would seed rows into the live customer database.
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
