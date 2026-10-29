"use client";

/**
 * ActionCostNote — retired.
 *
 * It used to hold `EditCostNote` ("Costs 4 credits, taken when it is sent..."),
 * the always-on price line under every editing button. Owner, 2026-10-23: *"Just
 * offer editing services for Pro and Max. Don't offer any credits."* Editing is
 * INCLUDED in Pro and Max, so a standing price line is false for most sends.
 * A credit figure now appears in exactly one place: the send button's
 * ` · {n} credits` suffix, and only when the send goes past the month's
 * included edits (see `paidEditCost` in components/editing/edit-request-dto.ts).
 *
 * What is left is the two posting stubs below. Posting is free on every rail
 * (since 2026-10-21), so they render nothing; they keep their props so the
 * composer and planner keep compiling until they drop the mounts.
 */
/**
 * ⛔ RETIRED 2026-10-21. Owner: *"disable the credits system except for
 * editing"* / *"boosted posting no longer exists"*.
 */
export { premiumPostTotalCredits } from "@/lib/credits/premium-post-cost";

export function PremiumPostCostSuffix(_props: {
  readonly partnerRail: boolean;
  readonly boostLive: boolean;
  readonly platformCount: number | null;
  readonly selectedCount?: number;
  readonly testId?: string;
}) {
  return null;
}

export function PremiumPostCostNote(_props: {
  readonly selectedCount?: number;
  readonly partnerRail: boolean;
  readonly boostLive: boolean;
  readonly platformCount: number | null;
  readonly chargedOnApproval?: boolean;
  readonly className?: string;
  readonly testId?: string;
}) {
  return null;
}
