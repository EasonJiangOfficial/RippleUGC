/**
 * lib/va/managed-creator.ts — THE SINGLE SOURCE OF TRUTH FOR
 * "is this creator's post fulfilled by Ripple staff?"
 *
 * ═══ WHY THIS FILE REPLACED lib/ultra/managed.ts ═══════════════════════════
 * It used to answer that question with `effectivePlan(user) === "ULTRA"`, and
 * exported an `ULTRA_MANAGED_PLAN` constant that a dozen Prisma `where` clauses
 * referenced. Spec Q17 deleted the ULTRA tier: its entitlements are now
 * implemented in PRO and MAX. Applying that LITERALLY here — swapping the plan
 * check for `plan ∈ {PRO, MAX}` — would have been a production incident, and
 * this header exists so nobody re-derives that mistake:
 *
 *   `handleApprovalDecision` (lib/messaging/index.ts) forks into the managed
 *   dispatch chokepoint on this predicate, and `dispatchManagedPost`
 *   (lib/ultra/dispatch.ts) then demands campaignId + creativePhase FEEDBACK +
 *   editorState DONE. An ordinary PRO/MAX post satisfies none of those, so a
 *   plan-widened predicate would make EVERY PRO/MAX approval return `not-ready`
 *   — all 140 MAX rows in production.
 *
 * ═══ THE SPLIT ═════════════════════════════════════════════════════════════
 * The old predicate conflated two genuinely different questions. They are now
 * separate, and this module owns only the second:
 *
 *   ENTITLEMENT — "may this account use the feature?"  →  plan ∈ {PRO, MAX}.
 *                 That is what Q17 means by "implemented in Pro and Max", and
 *                 it lives in lib/plan.ts (`isProTierPlan` / `isMaxTierPlan`).
 *
 *   MEMBERSHIP  — "is a human on staff actually filling for this creator?"  →
 *                 a `VaAssignment` row. NOT a plan. THIS MODULE.
 *
 * The managed chain — VA approval queue, the dispatch chokepoint, the VA grid,
 * create-time grid snap, editor-pool minting — keys on MEMBERSHIP. That is not
 * a new rule: `loadVaApprovalQueue` (lib/va/approval-queue.ts) already scoped
 * itself by roster and described its plan filter as "defense-in-depth" layered
 * on top. This change deletes the now-meaningless plan layer and keeps the
 * roster scope that was already load-bearing.
 *
 * ═══ WHY THE SWITCHOVER IS SAFE ════════════════════════════════════════════
 * Verified read-only against production 2026-07-31: **0 VaAssignment rows** and
 * **0 ULTRA users**. So before and after this change the managed chain is
 * entered by exactly the same population — nobody. No PRO or MAX user starts
 * routing into it, and the first creator to enter it will do so because an
 * operator put them on the roster, which is the intended trigger.
 *
 * ═══ WHY MEMBERSHIP IS STILL EXPRESSIBLE AS A PRISMA `where` ═══════════════
 * `VaAssignment.creatorUserId` is `@unique`, so `User.managedByVa` is an
 * optional TO-ONE relation. `{ managedByVa: { isNot: null } }` is therefore a
 * plain relational EXISTS the database can answer — the roster query does not
 * have to resolve anything in JS, exactly as the old `{ plan: ULTRA }` filter
 * did not. See {@link MANAGED_CREATOR_WHERE}.
 */

/**
 * The `select` fragment every call site needs in order to answer the predicate.
 * Always spread THIS rather than hand-writing the relation select, so a caller
 * cannot silently omit it — an omitted relation reads as `undefined`, and
 * {@link isVaManagedCreator} would then fail closed and quietly drop a rostered
 * creator out of the managed chain.
 */
export const MANAGED_CREATOR_SELECT = {
  managedByVa: { select: { id: true } },
} as const;

/**
 * The minimum shape {@link isVaManagedCreator} reads. Structural on purpose so
 * a test fixture, or a wider Prisma payload, satisfies it without a cast.
 */
export interface ManagedCreator {
  managedByVa?: { id: string } | null;
}

/**
 * Prisma relation filter selecting creators who ARE on the staff roster. Use in
 * a `user: { … }` position, e.g. `where: { user: MANAGED_CREATOR_WHERE }`.
 */
export const MANAGED_CREATOR_WHERE = {
  managedByVa: { isNot: null },
} as const;

/**
 * Prisma relation filter selecting creators who are NOT on the staff roster —
 * the complement of {@link MANAGED_CREATOR_WHERE}, for the sweeps that must
 * EXCLUDE managed rows rather than include them.
 */
export const UNMANAGED_CREATOR_WHERE = {
  managedByVa: { is: null },
} as const;

/**
 * Is this creator staff-fulfilled? A null/undefined user, or one loaded without
 * {@link MANAGED_CREATOR_SELECT}, is never managed (fail-closed — the legacy
 * self-serve path is always the safe default; the managed path assumes a human
 * is watching).
 */
export function isVaManagedCreator(
  user: ManagedCreator | null | undefined,
): boolean {
  if (!user) return false;
  return user.managedByVa != null;
}
