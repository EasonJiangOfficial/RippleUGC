/**
 * Manual Wise sandbox payout smoke script.
 *
 * End-to-end test that:
 *   1. Seeds a test Brand (User), Creator (User), Campaign
 *   2. Seeds a PaymentIntegration (WISE, sandbox) with real encrypted token
 *      and the real sandbox profileId
 *   3. Seeds a Payment (APPROVED) and CreatorPayoutInfo
 *   4. Calls sendWisePayout() — hits the real Wise sandbox for the full
 *      4-step flow: recipient → quote → transfer → fund
 *   5. Cleans up all seeded records (even on failure)
 *
 * Wise sandbox does NOT move real money; the 4 API calls should all succeed
 * against the sandbox endpoints.
 *
 * Prerequisites:
 *   - A Wise sandbox account at https://sandbox.transferwise.tech
 *   - An API token with "Full access" under Settings → API tokens
 *
 * Required env vars:
 *   DATABASE_URL                   — Prisma DB URL (use a NON-PROD database)
 *   ENCRYPTION_KEY                 — AES-256-GCM key for lib/encrypt.ts
 *   WISE_SANDBOX_API_TOKEN
 *   WISE_SANDBOX_PROFILE_ID        — numeric profile ID to use
 *   WISE_SANDBOX_RECIPIENT_EMAIL   — test recipient email, any value accepted in sandbox
 *   WISE_SANDBOX_RECIPIENT_NAME    — test recipient name
 *   SMOKE_TEST_DB=true             — explicit opt-in safeguard
 *
 * Run:
 *   export DATABASE_URL=postgres://...
 *   export ENCRYPTION_KEY=...
 *   export WISE_SANDBOX_API_TOKEN=zzz
 *   export WISE_SANDBOX_PROFILE_ID=12345678
 *   export WISE_SANDBOX_RECIPIENT_EMAIL=sandbox-recipient@example.com
 *   export WISE_SANDBOX_RECIPIENT_NAME="Jane Doe"
 *   export SMOKE_TEST_DB=true
 *   npx tsx scripts/smoke-wise-payout.ts
 *
 * If you don't know your sandbox profileId, run the wise-sandbox-smoke
 * vitest suite first — it prints the profile that would be chosen.
 */
import { prisma } from "@/lib/prisma";
import { encrypt } from "@/lib/encrypt";
import { sendWisePayout } from "@/lib/payout/wise-payouts";

const REQUIRED_ENV = [
  "DATABASE_URL",
  "ENCRYPTION_KEY",
  "WISE_SANDBOX_API_TOKEN",
  "WISE_SANDBOX_PROFILE_ID",
  "WISE_SANDBOX_RECIPIENT_EMAIL",
  "WISE_SANDBOX_RECIPIENT_NAME",
];

function assertEnv(): void {
  const missing = REQUIRED_ENV.filter((k) => !process.env[k]);
  if (missing.length > 0) {
    console.error(
      `[smoke-wise] Missing required env vars: ${missing.join(", ")}`,
    );
    process.exit(1);
  }
  if (process.env.SMOKE_TEST_DB !== "true") {
    console.error(
      "[smoke-wise] Refusing to run without SMOKE_TEST_DB=true opt-in.",
    );
    process.exit(1);
  }
  const pid = Number(process.env.WISE_SANDBOX_PROFILE_ID);
  if (!Number.isFinite(pid) || pid <= 0) {
    console.error("[smoke-wise] WISE_SANDBOX_PROFILE_ID must be a positive integer.");
    process.exit(1);
  }
  process.env.PAYMENT_MODE = "sandbox";
}

async function main(): Promise<void> {
  assertEnv();

  const suffix = `${Date.now()}`;
  const prefix = `smoke-wise-${suffix}`;

  const brandId = `${prefix}-brand`;
  const creatorId = `${prefix}-creator`;
  const campaignId = `${prefix}-campaign`;
  const paymentId = `${prefix}-payment`;

  console.log(`[smoke-wise] Seeding records with prefix=${prefix}`);

  try {
    await prisma.user.create({
      data: {
        id: brandId,
        email: `${prefix}-brand@example.com`,
        name: "Smoke Brand",
        plan: "PRO",
      },
    });
    await prisma.user.create({
      data: {
        id: creatorId,
        email: `${prefix}-creator@example.com`,
        name: "Smoke Creator",
        plan: "FREE",
      },
    });
    await prisma.campaign.create({
      data: {
        id: campaignId,
        userId: brandId,
        brandId,
        name: `${prefix} campaign`,
      },
    });

    await prisma.paymentIntegration.create({
      data: {
        brandId,
        provider: "WISE",
        status: "CONNECTED",
        wiseApiToken: encrypt(process.env.WISE_SANDBOX_API_TOKEN as string),
        wiseProfileId: Number(process.env.WISE_SANDBOX_PROFILE_ID),
        wiseLive: false,
        connectedAt: new Date(),
      },
    });

    await prisma.creatorPayoutInfo.create({
      data: {
        creatorId,
        brandId,
        method: "WISE",
        details: encrypt(
          JSON.stringify({
            wiseEmail: process.env.WISE_SANDBOX_RECIPIENT_EMAIL,
          }),
        ),
      },
    });

    await prisma.payment.create({
      data: {
        id: paymentId,
        brandId,
        creatorId,
        campaignId,
        amount: 0.01,
        currency: "USD",
        method: "WISE",
        provider: "WISE",
        status: "APPROVED",
        approvedAt: new Date(),
      },
    });

    console.log("[smoke-wise] Running 4-step sandbox transfer...");
    const result = await sendWisePayout(brandId, {
      paymentId,
      recipientEmail: process.env.WISE_SANDBOX_RECIPIENT_EMAIL as string,
      recipientName: process.env.WISE_SANDBOX_RECIPIENT_NAME as string,
      amount: 0.01,
      currency: "USD",
      reference: "ripple-smoke",
    });

    if (!result.ok) {
      console.error("[smoke-wise] sendWisePayout FAILED:", result.error);
      process.exitCode = 2;
    } else {
      console.log("[smoke-wise] sendWisePayout OK:", {
        transferId: (result as { transferId?: unknown }).transferId,
        quoteId: (result as { quoteId?: unknown }).quoteId,
      });
    }
  } catch (err: unknown) {
    console.error(
      "[smoke-wise] Unhandled error:",
      err instanceof Error ? err.message : err,
    );
    process.exitCode = 3;
  } finally {
    console.log("[smoke-wise] Cleaning up seeded records...");
    await prisma.paymentTransaction
      .deleteMany({ where: { paymentId } })
      .catch(() => {});
    await prisma.payment.deleteMany({ where: { id: paymentId } }).catch(() => {});
    await prisma.creatorPayoutInfo
      .deleteMany({ where: { creatorId, brandId } })
      .catch(() => {});
    await prisma.paymentIntegration
      .deleteMany({ where: { brandId, provider: "WISE" } })
      .catch(() => {});
    await prisma.campaign.deleteMany({ where: { id: campaignId } }).catch(() => {});
    await prisma.user.deleteMany({ where: { id: { in: [brandId, creatorId] } } }).catch(() => {});
    await prisma.$disconnect();
    console.log("[smoke-wise] Done.");
  }
}

main();
