/**
 * Portfolio lifecycle: take-down retention and hard-delete (purge).
 *
 * The trial window and the non-payment take-down are GONE: the portfolio is
 * included free on every plan (owner ruling 2026-08-08), so a successful build
 * is permanent. The single write that makes it permanent lives in
 * `lib/portfolio/grant-free.ts`. What remains here is retention: an admin
 * moderation take-down (and legacy rows taken down under the old paid trial)
 * keeps its data for 30 days, then the purge sweep deletes it.
 *
 * Pure decision helpers (`shouldPurge`, the trial-format helpers) are kept free
 * of side effects so they are trivially unit-testable and safe for the client
 * bundle — `StatusView` imports `formatTrialRemaining` from here, so this file
 * must never pull in the prisma+plan import chain at module scope beyond what
 * the mutators below already need.
 */
import type { Portfolio, PortfolioStatus } from "@prisma/client";
import { prisma } from "@/lib/prisma";

/** Data-retention window after take-down before a hard delete: 30 days. */
export const PURGE_GRACE_MS = 30 * 24 * 60 * 60 * 1000;

// ─── Pure decision helpers ───────────────────────────────────────────────────

/** The purge deadline once a portfolio is taken down at `takenDownAt`. */
export function computePurgeAfter(takenDownAt: Date): Date {
  return new Date(takenDownAt.getTime() + PURGE_GRACE_MS);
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
 * Milliseconds left in a legacy trial window — clamped at 0.
 *
 * No new portfolio gets a trial. This stays only so the serialized status
 * payload keeps a stable shape for rows created before the portfolio became
 * free, until the lifecycle sweep grants them.
 */
export function trialMsRemaining(
  portfolio: Pick<Portfolio, "trialEndsAt">,
  now: Date = new Date(),
): number {
  if (!portfolio.trialEndsAt) return 0;
  return Math.max(0, portfolio.trialEndsAt.getTime() - now.getTime());
}

/** Status values that mean the public status page should show "live". */
export const LIVE_STATUSES: ReadonlySet<PortfolioStatus> = new Set<PortfolioStatus>(
  ["LIVE_TRIAL", "PAID"],
);

// ─── Side-effecting mutators (called by the lifecycle cron) ──────────────────

/**
 * Hard-delete the DB row for a purged portfolio. The caller is responsible for
 * deleting the Vercel project and S3 assets *before* calling this — once the
 * row is gone the asset list is lost. Cascade removes assets/jobs/links rows.
 *
 * The delete is conditional on the portfolio still being in a purgeable state:
 * if the creator restores it (a free grant) in the race window between the
 * purge sweep selecting the row and this write, the status guard keeps the
 * now-`PAID` portfolio from being destroyed. Returns whether the row was
 * deleted.
 */
export async function deletePortfolioRow(portfolioId: string): Promise<boolean> {
  const { count } = await prisma.portfolio.deleteMany({
    where: { id: portfolioId, status: { in: ["TAKEN_DOWN", "DELETED"] } },
  });
  return count > 0;
}
