/**
 * Early-bird launch counter — "first 100 users lock in today's pricing".
 *
 * "Users" here means REAL creator signups only:
 *   - role CREATOR        — excludes BRAND-role accounts, which covers both
 *                           brand orgs and community orgs (orgType lives on
 *                           BRAND rows only).
 *   - !isCoachingAccount  — excludes accounts auto-provisioned by brand /
 *                           community team invites; those aren't signups.
 *   - adminRole USER      — excludes ADMIN / REVIEWER staff accounts.
 *
 * The count is read by the PUBLIC landing page, so the DB hit is wrapped in
 * unstable_cache (5 min) — at most one COUNT(*) per revalidation window per
 * server instance, regardless of landing-page traffic.
 */
import { unstable_cache } from "next/cache";
import type { Prisma } from "@prisma/client";
import { prisma } from "./prisma";

/** Size of the early-bird cohort shown on the pricing surfaces. */
export const EARLY_BIRD_TOTAL = 100;

/** How long (seconds) the cached signup count may be served stale. */
export const EARLY_BIRD_REVALIDATE_SECONDS = 300;

/** Real-creator-signup filter — see module docblock for the rationale. */
export const EARLY_BIRD_USER_WHERE = {
  role: "CREATOR",
  isCoachingAccount: false,
  adminRole: "USER",
} as const satisfies Prisma.UserWhereInput;

/** Uncached COUNT(*) of real creator signups. */
export function countEarlyBirdSignups(): Promise<number> {
  return prisma.user.count({ where: EARLY_BIRD_USER_WHERE });
}

/** Cached (5 min) signup count — use this from request handlers. */
export const getEarlyBirdSignupCount = unstable_cache(
  countEarlyBirdSignups,
  ["early-bird-signup-count"],
  { revalidate: EARLY_BIRD_REVALIDATE_SECONDS },
);
