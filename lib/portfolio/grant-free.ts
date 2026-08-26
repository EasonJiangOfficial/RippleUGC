/**
 * Grant a portfolio permanently, for free.
 *
 * The creator portfolio has been included free on every plan since 2026-08-08
 * (owner: "For the free portfolio just include that in the plans. It shouldn't
 * cost anything. Remove the $50 or payment thing."). This module is the single
 * write that makes a portfolio permanent on request; there is no paid variant
 * of it and it never touches Stripe.
 *
 * It is a shared helper rather than being inlined because BOTH ownership proofs
 * — a MANAGE magic-link token (`/api/portfolio/[id]/keep-forever`) and the
 * email confirmation from the public relay (`/api/portfolio/[id]/keep`) — must
 * produce EXACTLY the same outcome, including the taken-down restore. Two
 * copies of "flip to PAID and maybe redeploy" is how one of them quietly stops
 * restoring sites.
 *
 * `paidAt` is deliberately LEFT NULL. It means "money changed hands", and none
 * did. Rows that really were charged before this change keep their `paidAt` and
 * `stripePaymentIntentId`, which is what lets the refund/dispute alerting in
 * app/api/stripe/webhook/route.ts still tell a real reversal from a free grant.
 */
import { prisma } from "@/lib/prisma";
import { enqueuePortfolioJob } from "@/lib/portfolio/queue";

export type GrantFreeOutcome =
  /** No such portfolio, or it is DELETED. */
  | { readonly granted: false; readonly reason: "not-found" }
  /**
   * The portfolio exists but is not in a keepable state (PENDING, GENERATING,
   * GENERATION_FAILED). Nothing to do and nothing lost: the worker grants it
   * for free itself the moment the build succeeds, so the creator never has to
   * come back and press anything.
   */
  | { readonly granted: false; readonly reason: "not-ready" }
  | {
      readonly granted: true;
      /** It was already permanent before this call (idempotent re-press). */
      readonly alreadyPermanent: boolean;
      /** It was TAKEN_DOWN and a redeploy has been enqueued to bring it back. */
      readonly restored: boolean;
    };

/**
 * Statuses a "keep it forever" press applies to. Mirrors the allowlist the paid
 * flow used, for the same reason: a portfolio that has not successfully built
 * must not be marked permanent, or the status page claims a live site that does
 * not exist.
 */
const KEEPABLE = ["LIVE_TRIAL", "TAKEN_DOWN"] as const;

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
  if (pf.status !== "LIVE_TRIAL" && pf.status !== "TAKEN_DOWN") {
    return { granted: false, reason: "not-ready" };
  }

  // Atomic compare-and-set on the SAME allowlist: the read above is outside any
  // lock, so a concurrent lifecycle sweep could have moved the row. `count === 0`
  // means someone else won and this call must not enqueue a second redeploy.
  const { count } = await prisma.portfolio.updateMany({
    where: { id: portfolioId, status: { in: [...KEEPABLE] } },
    data: { status: "PAID", takenDownAt: null, purgeAfter: null },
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
  // used to enqueue. Without this a portfolio taken down during the paid era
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
