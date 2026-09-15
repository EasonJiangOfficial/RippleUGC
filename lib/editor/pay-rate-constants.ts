/**
 * Client-safe direct-cost constants for the current editor rate.
 *
 * The operational earnings module re-exports this value, so UI economics and
 * the accrual path cannot drift while keeping Prisma out of client bundles.
 */
export const EDITOR_PAY_RATE_CENTS_V3 = 350;
