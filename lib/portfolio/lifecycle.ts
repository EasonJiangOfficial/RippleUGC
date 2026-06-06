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
import { getPortfolioSettings } from "@/lib/portfolio/settings";

/** Default free preview length: 3 days (admin-overridable via settings). */
export const TRIAL_DURATION_MS = 3 * 24 * 60 * 60 * 1000;
/** Data-retention window after take-down before a hard delete: 30 days. */
export const PURGE_GRACE_MS = 30 * 24 * 60 * 60 * 1000;
/** How long before trial end the reminder email goes out: 24 hours. */
export const REMINDER_LEAD_MS = 24 * 60 * 60 * 1000;

// ─── Pure decision helpers ───────────────────────────────────────────────────

/**
 * The trial-end timestamp for a portfolio that goes live at `startedAt`.
 * Pass `trialDays` to override the default 3-day window (admin-configurable).
 */
export function computeTrialEndsAt(
  startedAt: Date,
  trialDays?: number,
): Date {
  const durationMs =
    trialDays && Number.isFinite(trialDays) && trialDays > 0
      ? trialDays * 24 * 60 * 60 * 1000
      : TRIAL_DURATION_MS;
  return new Date(startedAt.getTime() + durationMs);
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
 * Mark a portfolio LIVE_TRIAL after a successful deploy.
 *
 * The 3-day trial window is set ONLY on the first transition into a live
 * state. A regeneration of an already-`LIVE_TRIAL` portfolio must NOT reset
 * the clock — otherwise a creator could keep their site free forever by
 * regenerating it every few days. Re-deploys of a PAID portfolio keep PAID.
 */
export async function markLiveTrial(portfolioId: string): Promise<void> {
  const portfolio = await prisma.portfolio.findUnique({
    where: { id: portfolioId },
    select: {
      status: true,
      paidAt: true,
      trialStartedAt: true,
      trialEndsAt: true,
    },
  });
  if (!portfolio) return;
  // Never downgrade a paid portfolio. Guard on the persistent `paidAt` as
  // well as status: a regeneration flips status to GENERATING before this
  // runs, so a status-only check would let a paid portfolio fall back to
  // LIVE_TRIAL on every regen.
  if (portfolio.status === "PAID" || portfolio.paidAt) return;

  // Preserve an existing trial window; only start a fresh one when there
  // isn't one yet (i.e. this is the first successful generation).
  const alreadyHasTrial = Boolean(
    portfolio.trialStartedAt && portfolio.trialEndsAt,
  );
  const now = new Date();

  // Trial length is admin-configurable; fall back to the default on read fail.
  let trialDays: number | undefined;
  if (!alreadyHasTrial) {
    const settings = await getPortfolioSettings().catch(() => null);
    trialDays = settings?.trialPreviewDays;
  }

  await prisma.portfolio.update({
    where: { id: portfolioId },
    data: {
      status: "LIVE_TRIAL",
      generationError: null,
      ...(alreadyHasTrial
        ? {}
        : {
            trialStartedAt: now,
            trialEndsAt: computeTrialEndsAt(now, trialDays),
          }),
    },
  });
}

/**
 * Mark a portfolio permanently free (PAID, with no Stripe charge → paidAt left
 * null) because its owner is entitled by plan (MAX/ADMIN). Modeled as PAID so
 * the status page, lifecycle sweep, and checkout route all treat it as
 * permanent with no extra branching.
 *
 * The entitlement DECISION lives in lib/portfolio/entitlement.ts and is made by
 * the worker / API routes — NOT here — so this module stays free of the
 * prisma+plan import chain that would otherwise leak into the client bundle via
 * the pure trial-format helpers StatusView imports from this file.
 */
export async function markPortfolioPaidFree(portfolioId: string): Promise<void> {
  await prisma.portfolio.update({
    where: { id: portfolioId },
    data: {
      status: "PAID",
      generationError: null,
      takenDownAt: null,
      purgeAfter: null,
    },
  });
}

/**
 * Take a portfolio down after an unpaid trial expiry. Records the take-down
 * time + the 30-day purge deadline. The Vercel alias removal is performed by
 * the caller (worker) which has the deployment env.
 *
 * The update is conditional on the portfolio still being unpaid: if a Stripe
 * payment lands in the race window between the lifecycle sweep selecting an
 * expired trial and this write, the `paidAt: null` guard prevents a paid
 * portfolio from being taken down. Returns whether the take-down applied.
 */
export async function recordTakeDown(portfolioId: string): Promise<boolean> {
  const now = new Date();
  const { count } = await prisma.portfolio.updateMany({
    where: { id: portfolioId, status: "LIVE_TRIAL", paidAt: null },
    data: {
      status: "TAKEN_DOWN",
      takenDownAt: now,
      purgeAfter: computePurgeAfter(now),
    },
  });
  return count > 0;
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

  const wasTakenDown = portfolio.status === "TAKEN_DOWN";

  // Conditional update guarded on `paidAt: null` so two concurrent duplicate
  // webhooks can't both "win" — only the first write flips the row, and only
  // that caller sees `updated: true` (so the restore redeploy enqueues once).
  const { count } = await prisma.portfolio.updateMany({
    where: { id: params.portfolioId, paidAt: null },
    data: {
      status: "PAID",
      paidAt: new Date(),
      purgeAfter: null,
      takenDownAt: null,
      stripeCheckoutSessionId: params.stripeCheckoutSessionId ?? undefined,
      stripePaymentIntentId: params.stripePaymentIntentId ?? undefined,
    },
  });

  return { updated: count > 0, wasTakenDown };
}

/**
 * Hard-delete the DB row for a purged portfolio. The caller is responsible for
 * deleting the Vercel project and S3 assets *before* calling this — once the
 * row is gone the asset list is lost. Cascade removes assets/jobs/links rows.
 *
 * The delete is conditional on the portfolio still being in a purgeable state:
 * if a Stripe payment lands in the race window between the purge sweep
 * selecting the row and this write, the status guard keeps the now-`PAID`
 * portfolio from being destroyed. Returns whether the row was deleted.
 */
export async function deletePortfolioRow(portfolioId: string): Promise<boolean> {
  const { count } = await prisma.portfolio.deleteMany({
    where: { id: portfolioId, status: { in: ["TAKEN_DOWN", "DELETED"] } },
  });
  return count > 0;
}
