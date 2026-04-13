/**
 * Manual PayPal sandbox payout smoke script.
 *
 * End-to-end test that:
 *   1. Seeds a test Brand (User), Creator (User), Campaign
 *   2. Seeds a PaymentIntegration (PAYPAL, sandbox) with real encrypted creds
 *   3. Seeds a Payment (PENDING) and CreatorPayoutInfo
 *   4. Calls sendPayPalPayout() — hits the real sandbox Payouts API
 *   5. Polls getPayPalPayoutStatus() for up to 30s
 *   6. Cleans up all seeded records (even on failure)
 *
 * Prerequisites:
 *   - A sandbox app in https://developer.paypal.com with Payouts enabled
 *   - A sandbox "personal" account to receive the payment. Create one under
 *     Testing Tools → Sandbox Accounts, and copy the email (e.g.
 *     sb-xxxxx@personal.example.com).
 *
 * Required env vars:
 *   DATABASE_URL                   — Prisma DB URL (use a NON-PROD database)
 *   ENCRYPTION_KEY                 — AES-256-GCM key for lib/encrypt.ts
 *   PAYPAL_SANDBOX_CLIENT_ID
 *   PAYPAL_SANDBOX_CLIENT_SECRET
 *   PAYPAL_SANDBOX_RECIPIENT_EMAIL — sandbox personal account email
 *   SMOKE_TEST_DB=true             — explicit opt-in safeguard
 *
 * Run:
 *   export DATABASE_URL=postgres://...
 *   export ENCRYPTION_KEY=...
 *   export PAYPAL_SANDBOX_CLIENT_ID=xxx
 *   export PAYPAL_SANDBOX_CLIENT_SECRET=yyy
 *   export PAYPAL_SANDBOX_RECIPIENT_EMAIL=sb-xxxxx@personal.example.com
 *   export SMOKE_TEST_DB=true
 *   npx tsx scripts/smoke-paypal-payout.ts
 *
 * NOTE: This script hits a real DB. It ONLY creates records with the
 * "smoke-paypal-" prefix so cleanup is scoped, but you should still point
 * at a non-production database.
 */
import { prisma } from "@/lib/prisma";
import { encrypt } from "@/lib/encrypt";
import {
  sendPayPalPayout,
  getPayPalPayoutStatus,
} from "@/lib/payout/paypal-payouts";

const REQUIRED_ENV = [
  "DATABASE_URL",
  "ENCRYPTION_KEY",
  "PAYPAL_SANDBOX_CLIENT_ID",
  "PAYPAL_SANDBOX_CLIENT_SECRET",
  "PAYPAL_SANDBOX_RECIPIENT_EMAIL",
];

function assertEnv(): void {
  const missing = REQUIRED_ENV.filter((k) => !process.env[k]);
  if (missing.length > 0) {
    console.error(
      `[smoke-paypal] Missing required env vars: ${missing.join(", ")}`,
    );
    process.exit(1);
  }
  if (process.env.SMOKE_TEST_DB !== "true") {
    console.error(
      "[smoke-paypal] Refusing to run without SMOKE_TEST_DB=true opt-in.",
    );
    process.exit(1);
  }
  process.env.PAYMENT_MODE = "sandbox";
}

async function main(): Promise<void> {
  assertEnv();

  const suffix = `${Date.now()}`;
  const prefix = `smoke-paypal-${suffix}`;

  const brandId = `${prefix}-brand`;
  const creatorId = `${prefix}-creator`;
  const campaignId = `${prefix}-campaign`;
  const paymentId = `${prefix}-payment`;

  console.log(`[smoke-paypal] Seeding records with prefix=${prefix}`);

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
        provider: "PAYPAL",
        status: "CONNECTED",
        paypalClientId: encrypt(process.env.PAYPAL_SANDBOX_CLIENT_ID as string),
        paypalClientSecret: encrypt(
          process.env.PAYPAL_SANDBOX_CLIENT_SECRET as string,
        ),
        paypalLive: false,
        connectedAt: new Date(),
      },
    });

    await prisma.creatorPayoutInfo.create({
      data: {
        creatorId,
        brandId,
        method: "PAYPAL",
        details: encrypt(
          JSON.stringify({
            paypalEmail: process.env.PAYPAL_SANDBOX_RECIPIENT_EMAIL,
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
        method: "PAYPAL",
        provider: "PAYPAL",
        status: "APPROVED",
        approvedAt: new Date(),
      },
    });

    console.log("[smoke-paypal] Sending $0.01 payout to sandbox recipient...");
    const result = await sendPayPalPayout(brandId, {
      paymentId,
      recipientEmail: process.env.PAYPAL_SANDBOX_RECIPIENT_EMAIL as string,
      amount: 0.01,
      currency: "USD",
      note: "Auto-Poster sandbox smoke test",
    });

    if (!result.ok) {
      console.error("[smoke-paypal] sendPayPalPayout FAILED:", result.error);
      process.exitCode = 2;
    } else {
      console.log(
        `[smoke-paypal] sendPayPalPayout OK — batchId=${result.payoutBatchId}`,
      );

      // Poll status up to ~30s.
      const deadline = Date.now() + 30_000;
      let lastStatus: unknown = null;
      while (Date.now() < deadline) {
        const status = await getPayPalPayoutStatus(
          brandId,
          result.payoutBatchId as string,
        );
        lastStatus = status;
        console.log(`[smoke-paypal] status:`, status);
        if (
          status &&
          typeof status === "object" &&
          "batchStatus" in status &&
          ["SUCCESS", "DENIED", "CANCELED"].includes(
            (status as { batchStatus?: string }).batchStatus ?? "",
          )
        ) {
          break;
        }
        await new Promise((r) => setTimeout(r, 3_000));
      }
      console.log("[smoke-paypal] final status:", lastStatus);
    }
  } catch (err: unknown) {
    console.error(
      "[smoke-paypal] Unhandled error:",
      err instanceof Error ? err.message : err,
    );
    process.exitCode = 3;
  } finally {
    console.log("[smoke-paypal] Cleaning up seeded records...");
    // Order matters due to FKs.
    await prisma.paymentTransaction
      .deleteMany({ where: { paymentId } })
      .catch(() => {});
    await prisma.payment.deleteMany({ where: { id: paymentId } }).catch(() => {});
    await prisma.creatorPayoutInfo
      .deleteMany({ where: { creatorId, brandId } })
      .catch(() => {});
    await prisma.paymentIntegration
      .deleteMany({ where: { brandId, provider: "PAYPAL" } })
      .catch(() => {});
    await prisma.campaign.deleteMany({ where: { id: campaignId } }).catch(() => {});
    await prisma.user.deleteMany({ where: { id: { in: [brandId, creatorId] } } }).catch(() => {});
    await prisma.$disconnect();
    console.log("[smoke-paypal] Done.");
  }
}

main();
