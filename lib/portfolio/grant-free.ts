/**
 * Grant a portfolio permanently, for free.
 *
 * The creator portfolio is included free on every plan (owner ruling
 * 2026-08-08: "For the free portfolio just include that in the plans. It
 * shouldn't cost anything. Remove the $50 or payment thing."). This module is
 * the SINGLE write that makes a portfolio permanent. There is no paid variant
 * of it and it never touches Stripe.
 *
 * It is one shared helper rather than four inlined copies because every path
 * that makes a portfolio permanent must produce EXACTLY the same outcome,
 * including the taken-down restore:
 *   - the worker, after a successful deploy;
 *   - the hourly lifecycle sweep, draining legacy LIVE_TRIAL rows;
 *   - the public keep relay (`/api/portfolio/[id]/keep`), after the creator
 *     confirms their email;
 *   - the Stripe webhook, when an in-flight checkout session still lands.
 * Two copies of "flip to PAID and maybe redeploy" is how one of them quietly
 * stops restoring sites.
 *
 * `paidAt` is deliberately LEFT NULL. It means "money changed hands", and none
 * did. Rows that really were charged before this change keep their `paidAt` and
 * `stripePaymentIntentId`, which is what lets the refund/dispute alerting in
 * app/api/stripe/webhook/route.ts still tell a real reversal from a free grant.
 *
 * Callers that can be reached by a creator BEFORE the site exists (the keep
 * relay) do their own status allowlist first — this helper deliberately has no
 * opinion about PENDING/GENERATING, because the worker calls it while the row
 * is still GENERATING.
 */
import { prisma } from "@/lib/prisma";
import { enqueuePortfolioJob } from "@/lib/portfolio/queue";

export type GrantFreeOutcome =
  /** No such portfolio, or it is DELETED. */
  | { readonly granted: false; readonly reason: "not-found" }
  | {
      readonly granted: true;
      /** It was already permanent before this call (idempotent re-press). */
      readonly alreadyPermanent: boolean;
      /** It was TAKEN_DOWN and a redeploy has been enqueued to bring it back. */
      readonly restored: boolean;
    };

export async function grantFreePortfolio(
  portfolioId: string,
): Promise<GrantFreeOutcome> {
  const pf = await prisma.portfolio.findUnique({
    where: { id: portfolioId },
    select: { id: true, status: true },
  });
  if (!pf || pf.status === "DELETED") {
    return { granted: false, reason: "not-found" };
  }
  if (pf.status === "PAID") {
    return { granted: true, alreadyPermanent: true, restored: false };
  }

  // Atomic compare-and-set: the read above is outside any lock, so a concurrent
  // sweep / webhook could have moved the row. `count === 0` means someone else
  // won and this call must not enqueue a second redeploy.
  //
  // `paidAt` is NOT in this write, by design — see the module comment.
  const { count } = await prisma.portfolio.updateMany({
    where: { id: portfolioId, status: { notIn: ["PAID", "DELETED"] } },
    data: {
      status: "PAID",
      generationError: null,
      takenDownAt: null,
      purgeAfter: null,
    },
  });
  if (count === 0) {
    // Lost the race. The winner already made it permanent (or deleted it);
    // re-read rather than guessing.
    const after = await prisma.portfolio.findUnique({
      where: { id: portfolioId },
      select: { status: true },
    });
    if (after?.status === "PAID") {
      return { granted: true, alreadyPermanent: true, restored: false };
    }
    return { granted: false, reason: "not-found" };
  }

  if (pf.status !== "TAKEN_DOWN") {
    return { granted: true, alreadyPermanent: false, restored: false };
  }

  // Restore a taken-down site by redeploying it — the same job the paid webhook
  // used to enqueue. Without this, a portfolio taken down during the paid era
  // would be marked permanent but stay offline until its purge deadline.
  try {
    const job = await prisma.portfolioJob.create({
      data: {
        portfolioId,
        type: "REGENERATION",
        status: "QUEUED",
        feedback: null,
      },
    });
    const bullJobId = await enqueuePortfolioJob({
      portfolioId,
      jobId: job.id,
      type: "REGENERATION",
    });
    await prisma.portfolioJob.update({
      where: { id: job.id },
      data: { bullJobId },
    });
    return { granted: true, alreadyPermanent: false, restored: true };
  } catch (err) {
    // The row IS permanent either way — never fail the grant because the queue
    // is down. An operator can re-run the redeploy.
    console.error(
      `[portfolio/grant-free] restore redeploy enqueue failed for ${portfolioId}:`,
      err,
    );
    return { granted: true, alreadyPermanent: false, restored: false };
  }
}
