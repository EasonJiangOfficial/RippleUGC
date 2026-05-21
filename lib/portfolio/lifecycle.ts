/**
 * Portfolio lifecycle: trial windows, take-down, hard-delete (purge).
 *
 * Pure decision helpers (`shouldTakeDown`, `shouldPurge`, …) are kept free of
 * side effects so they are trivially unit-testable. The DB/Vercel/S3 side
 * effects live in the `*Portfolio` mutators, which the hourly lifecycle cron
 * in `worker/portfolio.ts` calls.
 */
import type { Portfolio, PortfolioStatus } from "@prisma/client";
import { prisma } from "@/lib/prisma";

/** Free preview length: 3 days. */
export const TRIAL_DURATION_MS = 3 * 24 * 60 * 60 * 1000;
/** Data-retention window after take-down before a hard delete: 30 days. */
export const PURGE_GRACE_MS = 30 * 24 * 60 * 60 * 1000;
/** How long before trial end the reminder email goes out: 24 hours. */
export const REMINDER_LEAD_MS = 24 * 60 * 60 * 1000;

// ─── Pure decision helpers ───────────────────────────────────────────────────

/** The trial-end timestamp for a portfolio that goes live at `startedAt`. */
export function computeTrialEndsAt(startedAt: Date): Date {
  return new Date(startedAt.getTime() + TRIAL_DURATION_MS);
}

/** The purge deadline once a portfolio is taken down at `takenDownAt`. */
export function computePurgeAfter(takenDownAt: Date): Date {
  return new Date(takenDownAt.getTime() + PURGE_GRACE_MS);
}

/**
 * Whether a portfolio's trial has expired and it should be taken down.
 * Only `LIVE_TRIAL` portfolios are eligible — `PAID` never expires.
 */
export function shouldTakeDown(
  portfolio: Pick<Portfolio, "status" | "trialEndsAt">,
  now: Date = new Date(),
): boolean {
  if (portfolio.status !== "LIVE_TRIAL") return false;
  if (!portfolio.trialEndsAt) return false;
  return portfolio.trialEndsAt.getTime() <= now.getTime();
}

/**
 * Whether a taken-down portfolio is past its retention window and should be
 * hard-deleted.
 */
export function shouldPurge(
  portfolio: Pick<Portfolio, "status" | "purgeAfter">,
  now: Date = new Date(),
): boolean {
  if (portfolio.status !== "TAKEN_DOWN") return false;
  if (!portfolio.purgeAfter) return false;
  return portfolio.purgeAfter.getTime() <= now.getTime();
}

/**
 * Whether the 24h-before-expiry reminder email should be sent now. True only
 * inside the [trialEnd - 24h, trialEnd] window for a still-live trial.
 */
export function shouldSendReminder(
  portfolio: Pick<Portfolio, "status" | "trialEndsAt">,
  now: Date = new Date(),
): boolean {
  if (portfolio.status !== "LIVE_TRIAL") return false;
  if (!portfolio.trialEndsAt) return false;
  const end = portfolio.trialEndsAt.getTime();
  const t = now.getTime();
  return t >= end - REMINDER_LEAD_MS && t < end;
}

/** Milliseconds left in the trial — clamped at 0. */
export function trialMsRemaining(
  portfolio: Pick<Portfolio, "trialEndsAt">,
  now: Date = new Date(),
): number {
  if (!portfolio.trialEndsAt) return 0;
  return Math.max(0, portfolio.trialEndsAt.getTime() - now.getTime());
}

/** Human-friendly trial countdown (e.g. "2d 4h left"). */
export function formatTrialRemaining(ms: number): string {
  if (ms <= 0) return "Trial ended";
  const totalMinutes = Math.floor(ms / 60_000);
  const days = Math.floor(totalMinutes / (24 * 60));
  const hours = Math.floor((totalMinutes % (24 * 60)) / 60);
  if (days > 0) return `${days}d ${hours}h left`;
  const minutes = totalMinutes % 60;
  return `${hours}h ${minutes}m left`;
}

/** Status values that mean the public status page should show "live". */
export const LIVE_STATUSES: ReadonlySet<PortfolioStatus> = new Set<PortfolioStatus>(
  ["LIVE_TRIAL", "PAID"],
);

// ─── Side-effecting mutators (called by the lifecycle cron) ──────────────────

/**
 * Mark a portfolio LIVE_TRIAL after a successful first deploy. Sets the trial
 * window. Idempotent — re-deploys of an already-paid portfolio keep PAID.
 */
export async function markLiveTrial(portfolioId: string): Promise<void> {
  const portfolio = await prisma.portfolio.findUnique({
    where: { id: portfolioId },
    select: { status: true },
  });
  if (!portfolio) return;
  if (portfolio.status === "PAID") return; // never downgrade a paid portfolio

  const now = new Date();
  await prisma.portfolio.update({
    where: { id: portfolioId },
    data: {
      status: "LIVE_TRIAL",
      trialStartedAt: now,
      trialEndsAt: computeTrialEndsAt(now),
      generationError: null,
    },
  });
}

/**
 * Take a portfolio down after an unpaid trial expiry. Records the take-down
 * time + the 30-day purge deadline. The Vercel alias removal is performed by
 * the caller (worker) which has the deployment env.
 */
export async function recordTakeDown(portfolioId: string): Promise<void> {
  const now = new Date();
  await prisma.portfolio.update({
    where: { id: portfolioId },
    data: {
      status: "TAKEN_DOWN",
      takenDownAt: now,
      purgeAfter: computePurgeAfter(now),
    },
  });
}

/**
 * Mark a portfolio as paid. Idempotent on `paidAt` — a duplicate webhook is a
 * no-op. Clears the purge deadline so a previously-taken-down portfolio that
 * gets paid is no longer scheduled for deletion.
 *
 * Returns `{ wasTakenDown }` so the webhook can decide whether to enqueue a
 * redeploy to restore the site.
 */
export async function markPaid(params: {
  portfolioId: string;
  stripeCheckoutSessionId?: string | null;
  stripePaymentIntentId?: string | null;
}): Promise<{ updated: boolean; wasTakenDown: boolean }> {
  const portfolio = await prisma.portfolio.findUnique({
    where: { id: params.portfolioId },
    select: { id: true, status: true, paidAt: true },
  });
  if (!portfolio) return { updated: false, wasTakenDown: false };
  if (portfolio.paidAt) return { updated: false, wasTakenDown: false }; // idempotent

  const wasTakenDown = portfolio.status === "TAKEN_DOWN";

  await prisma.portfolio.update({
    where: { id: params.portfolioId },
    data: {
      status: "PAID",
      paidAt: new Date(),
      purgeAfter: null,
      takenDownAt: null,
      stripeCheckoutSessionId: params.stripeCheckoutSessionId ?? undefined,
      stripePaymentIntentId: params.stripePaymentIntentId ?? undefined,
    },
  });

  return { updated: true, wasTakenDown };
}

/**
 * Hard-delete the DB row for a purged portfolio. The caller is responsible for
 * deleting the Vercel project and S3 assets *before* calling this — once the
 * row is gone the asset list is lost. Cascade removes assets/jobs/links rows.
 */
export async function deletePortfolioRow(portfolioId: string): Promise<void> {
  await prisma.portfolio.delete({ where: { id: portfolioId } });
}
