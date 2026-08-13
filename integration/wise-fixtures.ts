// FIRST import: bind DATABASE_URL/DIRECT_URL/ENCRYPTION_KEY to the disposable test
// DB before any @/lib/* module (below) can construct the prisma singleton.
import "./wise-env";
import { Prisma, type PrismaClient } from "@prisma/client";
import { encrypt } from "@/lib/encrypt";

/**
 * Fixture builders for the Wise wave-1 real-Postgres integration tests. Each builder
 * seeds only the columns the schema actually requires (everything else defaults or is
 * nullable) so the fixtures stay resilient to unrelated schema drift — the same
 * discipline as `integration/fixtures.ts`. Every builder takes an explicit client so
 * a test seeds/asserts through `makeTestPrisma()` while the code under test runs its
 * own transactions through the `@/lib/prisma` singleton (both point at the SAME test DB).
 */

let seq = 0;
function uniqueSuffix(): string {
  seq += 1;
  return `${Date.now().toString(36)}-${seq}-${Math.random().toString(36).slice(2, 8)}`;
}

/** A creator `User` — only `email` is required (unique); everything else defaults. */
export async function createCreatorUser(
  prisma: PrismaClient,
): Promise<{ id: string; email: string }> {
  const email = `creator-${uniqueSuffix()}@integration.test`;
  const user = await prisma.user.create({
    data: { email, name: "Integration Creator" },
  });
  return { id: user.id, email: user.email };
}

/**
 * A brand `Campaign` carrying a positive `paymentPerVideo` base rate and
 * `basePayMinViews = 0`, so a single published post yields a deterministic,
 * CPM/bonus-free per-creator entry the close path materialises into one Payment.
 */
export async function createBrandCampaignWithRate(
  prisma: PrismaClient,
  brandId: string,
  paymentPerVideo = "50.00",
): Promise<{ id: string }> {
  const campaign = await prisma.campaign.create({
    data: {
      userId: brandId,
      brandId,
      name: `Wise Integration Campaign ${uniqueSuffix()}`,
      paymentPerVideo: new Prisma.Decimal(paymentPerVideo),
      basePayMinViews: 0, // any view count qualifies for base pay
    },
  });
  return { id: campaign.id };
}

/**
 * A `CreatorPayoutInfo` with `method = "WISE"` and an ENCRYPTED `wiseEmail` — the
 * exact shape `parseWiseEmail` decrypts to decide Wise-eligibility. `details` is a
 * real `@/lib/encrypt` GCM blob, so the digest test exercises the true decrypt path.
 */
export async function createWisePayoutInfo(
  prisma: PrismaClient,
  args: { creatorId: string; brandId: string; wiseEmail?: string },
): Promise<{ id: string }> {
  const wiseEmail = args.wiseEmail ?? `wise-${uniqueSuffix()}@pay.test`;
  const info = await prisma.creatorPayoutInfo.create({
    data: {
      creatorId: args.creatorId,
      brandId: args.brandId,
      method: "WISE",
      details: encrypt(JSON.stringify({ wiseEmail })),
    },
  });
  return { id: info.id };
}

/**
 * A `method = "WISE"` payout info whose encrypted `details` carry NO `wiseEmail`
 * (only a stray field). `parseWiseEmail` returns undefined → the creator is
 * Wise-INELIGIBLE even though the method is WISE (proves the email gate, not just the
 * method gate).
 */
export async function createWisePayoutInfoNoEmail(
  prisma: PrismaClient,
  args: { creatorId: string; brandId: string },
): Promise<{ id: string }> {
  const info = await prisma.creatorPayoutInfo.create({
    data: {
      creatorId: args.creatorId,
      brandId: args.brandId,
      method: "WISE",
      details: encrypt(JSON.stringify({ note: "no wise email here" })),
    },
  });
  return { id: info.id };
}

/** A `method = "PAYPAL"` payout info — Wise-INELIGIBLE by method. */
export async function createPaypalPayoutInfo(
  prisma: PrismaClient,
  args: { creatorId: string; brandId: string },
): Promise<{ id: string }> {
  const info = await prisma.creatorPayoutInfo.create({
    data: {
      creatorId: args.creatorId,
      brandId: args.brandId,
      method: "PAYPAL",
      details: encrypt(JSON.stringify({ paypalEmail: `pp-${uniqueSuffix()}@x.test` })),
    },
  });
  return { id: info.id };
}

/** A `PayCycleEntry` with an explicit `totalPay` (the amount the eligible split sums). */
export async function createPayCycleEntry(
  prisma: PrismaClient,
  args: { payCycleId: string; creatorId: string; totalPay: string },
): Promise<{ id: string }> {
  const entry = await prisma.payCycleEntry.create({
    data: {
      payCycleId: args.payCycleId,
      creatorId: args.creatorId,
      totalPay: new Prisma.Decimal(args.totalPay),
      basePay: new Prisma.Decimal(args.totalPay),
    },
  });
  return { id: entry.id };
}

/**
 * A durable `WiseSpendReservation` row seeded directly (bypassing the lock/decision
 * path) — used by tests that need a pre-existing hold in a given state.
 */
export async function createReservation(
  prisma: PrismaClient,
  args: {
    brandId: string;
    payCycleId?: string;
    paymentId?: string;
    amountCents: number | bigint;
    state?: "PENDING" | "COMMITTED" | "RELEASED";
  },
): Promise<{ id: string }> {
  const row = await prisma.wiseSpendReservation.create({
    data: {
      brandId: args.brandId,
      payCycleId: args.payCycleId ?? null,
      paymentId: args.paymentId ?? null,
      amountCents: BigInt(args.amountCents),
      state: args.state ?? "PENDING",
    },
    select: { id: true },
  });
  return { id: row.id };
}

/** A WISE `Payment` (+ optional empty `PaymentTransaction`) for the webhook-dedup test. */
export async function createWisePayment(
  prisma: PrismaClient,
  args: {
    brandId: string;
    creatorId: string;
    campaignId?: string;
    providerPayoutId: string;
    amount?: string;
    status?: "PENDING" | "APPROVED" | "SENT" | "CONFIRMED" | "FAILED";
    withTransaction?: boolean;
  },
): Promise<{ id: string }> {
  const payment = await prisma.payment.create({
    data: {
      brandId: args.brandId,
      creatorId: args.creatorId,
      campaignId: args.campaignId ?? null,
      amount: new Prisma.Decimal(args.amount ?? "25.00"),
      currency: "USD",
      method: "WISE",
      provider: "WISE",
      providerPayoutId: args.providerPayoutId,
      status: args.status ?? "PENDING",
    },
    select: { id: true },
  });
  if (args.withTransaction) {
    await prisma.paymentTransaction.create({
      data: {
        paymentId: payment.id,
        provider: "WISE",
        providerPayoutId: args.providerPayoutId,
        webhookEvents: [],
      },
    });
  }
  return { id: payment.id };
}

/**
 * Seed one payable creator on a brand campaign so `closePayCycle` materialises exactly
 * ONE Payment for them: a ConnectedAccount + a PUBLISHED ScheduledPost + a PostTarget
 * with `publishedAt` inside the cycle window, plus the PlatformPost that target
 * published. Pay resolves from the campaign's base rate (`fallbackRateFromCampaign`,
 * the post carries no snapshot) — a deterministic `paymentPerVideo` per creator.
 *
 * The PlatformPost is REQUIRED, and was missing here: the "pay native posts at close"
 * money seam pays from PlatformPost rows (`selectPayCycleVideoGroupRows`), not from
 * `ScheduledPost.targets` as the pre-seam close did. Without it this fixture seeded a
 * creator the close could not see, `closePayCycle` correctly minted ZERO Payments, and
 * pay-cycle-close-race — the only real-Postgres test of the REAL close — failed on both
 * of its assertions. `postedAt` mirrors `publishedAt` so the canonical video lands in
 * the same cycle window the target does.
 */
export async function seedPayableCreator(
  prisma: PrismaClient,
  args: {
    brandId: string;
    campaignId: string;
    publishedAt: Date;
    viewCount?: number;
  },
): Promise<{ creatorId: string; scheduledPostId: string; platformPostId: string }> {
  const creator = await createCreatorUser(prisma);
  const account = await prisma.connectedAccount.create({
    data: {
      userId: creator.id,
      campaignId: args.campaignId,
      platform: "INSTAGRAM",
      platformUserId: `pu-${uniqueSuffix()}`,
      username: `acct-${uniqueSuffix()}`,
      accessToken: "integration-token",
    },
    select: { id: true },
  });
  const post = await prisma.scheduledPost.create({
    data: {
      userId: creator.id,
      campaignId: args.campaignId,
      description: "integration payable post",
      scheduledAt: args.publishedAt,
      status: "PUBLISHED",
    },
    select: { id: true },
  });
  const target = await prisma.postTarget.create({
    data: {
      scheduledPostId: post.id,
      connectedAccountId: account.id,
      status: "PUBLISHED",
      publishedAt: args.publishedAt,
      viewCount: args.viewCount ?? 1000,
    },
    select: { id: true },
  });
  const platformPost = await prisma.platformPost.create({
    data: {
      connectedAccountId: account.id,
      platformPostId: `pp-${uniqueSuffix()}`,
      platform: "INSTAGRAM",
      mediaType: "REEL",
      viewCount: args.viewCount ?? 1000,
      postedAt: args.publishedAt,
      scheduledPostTargetId: target.id,
    },
    select: { id: true },
  });
  return {
    creatorId: creator.id,
    scheduledPostId: post.id,
    platformPostId: platformPost.id,
  };
}
