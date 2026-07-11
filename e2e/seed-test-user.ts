/**
 * Seeds a verified test user directly in the database.
 * Run before E2E tests so login works without email verification.
 *
 * Usage: npx tsx e2e/seed-test-user.ts
 */

import { PrismaClient } from "@prisma/client";
import { boundedDatasourcesFromEnv } from "@/lib/prisma-pool-bound";
import bcrypt from "bcryptjs";

const TEST_EMAIL = process.env.TEST_USER_EMAIL || "e2e-test@example.com";
const TEST_PASSWORD = process.env.TEST_USER_PASSWORD || "TestPassword123!";
const TEST_NAME = process.env.TEST_USER_NAME || "E2E Test User";

async function seed() {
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
      },
      create: {
        email: TEST_EMAIL,
        passwordHash,
        name: TEST_NAME,
        role: "CREATOR",
        emailVerified: true,
        verificationCode: null,
        verificationExpiry: null,
      },
    });

    console.log(`✅ Test user seeded: ${user.email} (id: ${user.id})`);
    console.log(`   Email: ${TEST_EMAIL}`);
    console.log(`   Password: ${TEST_PASSWORD}`);
  } catch (err) {
    console.error("❌ Failed to seed test user:", err);
    process.exit(1);
  } finally {
    await prisma.$disconnect();
  }
}

seed();
