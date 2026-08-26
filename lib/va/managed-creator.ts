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

import {
  type DbPlan,
  EFFECTIVE_PLAN_SELECT,
  effectivePlan,
  isProTierPlan,
} from "@/lib/plan-entitlement";
import { PRISMA_PLAN_TO_TIER } from "@/lib/plan-tiers";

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

/* ══════════════════════════════════════════════════════════════════════════
 * ENTITLEMENT × MEMBERSHIP — THE FULFILMENT GATE
 * ══════════════════════════════════════════════════════════════════════════
 *
 * ═══ THE BUG THIS CLOSES ═══════════════════════════════════════════════════
 * Splitting entitlement from membership (above) removed an expiry that nobody
 * noticed was there. The OLD gate was `effectivePlan(user) === "ULTRA"`, so a
 * creator whose plan lapsed fell out of the managed chain on the very next
 * request — the gate SELF-REVOKED. Replacing it with a bare `VaAssignment`
 * lookup made membership permanent: a creator whose plan lapses to FREE kept
 * staff fulfilment FOREVER, because no code path re-checks that they still pay
 * for it.
 *
 * It is sharper than it looks. `effectivePlan` resolves a LAPSED TRIAL to FREE
 * while the row still stores `plan: "MAX"`, and 135 of the 140 MAX rows in
 * production are trial-created. "Reads MAX in the database" is therefore not
 * evidence of entitlement, and any check that trusts the raw column re-opens
 * the hole.
 *
 * ═══ THE RULE ══════════════════════════════════════════════════════════════
 * Fulfilment requires BOTH:
 *   MEMBERSHIP  — a VaAssignment row      ({@link isVaManagedCreator})
 *   ENTITLEMENT — effectivePlan ∈ PRO-tier ({@link hasManagedFulfilmentEntitlement})
 *
 * This RESTORES the old self-revoking property; it is not new policy. There is
 * deliberately NO grace window — the `plan === "ULTRA"` gate had none, and this
 * change is a restoration, not a redesign.
 *
 * ═══ WHAT THIS GATE MUST NOT BE USED FOR ═══════════════════════════════════
 * ⛔ ADMISSION surfaces (the admin roster UI, the assign-a-creator routes) must
 * keep keying on ENTITLEMENT ALONE. Keying admission on this predicate is
 * circular — you cannot require a VaAssignment row in order to decide whether to
 * create the VaAssignment row. This predicate answers "should the fulfilment
 * chain keep running for someone already on the roster?", nothing else.
 *
 * ⛔ It NEVER deletes a VaAssignment. An entitlement lapse SUSPENDS fulfilment;
 * it does not tear down the assignment, so a creator who re-subscribes resumes
 * without being re-onboarded. Row teardown stays the exclusive business of the
 * two routes that own it (app/api/brand/team/va-assignments — the ORG-side
 * owner surface — and app/api/admin/ultra/va-assignments). A third,
 * app/api/admin/ultra/creators/[id]/brand, was deleted on 2026-08-14 with the
 * Ripple-operated managed-creator program.
 *
 * ═══ WHY THERE IS NO COMBINED PRISMA `where` ═══════════════════════════════
 * {@link MANAGED_CREATOR_WHERE} stays MEMBERSHIP-ONLY and the entitlement half is
 * applied in JS after the query. That is not laziness — a plan filter in SQL is
 * actively WRONG here:
 *
 *   · `effectivePlan` UPGRADES as well as downgrades. A row with `plan: "FREE"`
 *     and an ACTIVE trial resolves to MAX, so a `plan: { in: [PRO, MAX] }`
 *     prefilter would silently DROP entitled creators.
 *   · The lapse rule (`needsTrialDecision`) is a four-column, clock-dependent
 *     predicate. Re-expressing it as a Prisma `where` would be a SECOND
 *     implementation of the rule, in a second language, which is precisely the
 *     drift this module exists to prevent.
 *
 * So the DB narrows by roster (cheap relational EXISTS, unchanged) and
 * {@link isVaManagedFulfilmentActive} makes the decision. One implementation,
 * one authority.
 */

/**
 * The `select` fragment a call site needs to answer {@link
 * isVaManagedFulfilmentActive} — membership AND the four columns `effectivePlan`
 * resolves. Spread THIS (not {@link MANAGED_CREATOR_SELECT}) anywhere the
 * fulfilment gate is evaluated; omitting a column makes the predicate fail
 * closed, which is safe but silently drops a paying creator.
 */
export const MANAGED_FULFILMENT_SELECT = {
  ...MANAGED_CREATOR_SELECT,
  ...EFFECTIVE_PLAN_SELECT,
} as const;

/**
 * The shape {@link isVaManagedFulfilmentActive} reads. Every plan field is
 * OPTIONAL on purpose: call sites feed raw Prisma payloads and hand-written test
 * fixtures alike, and a payload loaded without {@link MANAGED_FULFILMENT_SELECT}
 * must be a RUNTIME denial rather than a compile error at ~9 sites. The runtime
 * validation in {@link hasManagedFulfilmentEntitlement} is what makes that safe.
 */
export interface ManagedFulfilmentUser extends ManagedCreator {
  /**
   * Deliberately `string`, not the {@link DbPlan} enum. Several callers — the
   * Railway worker's drive-watch tick most notably — carry hand-declared row
   * types where `plan` widened to `string` long ago, and narrowing here would
   * force a cast at each of them, i.e. it would trade a RUNTIME check that
   * actually runs for a compile-time claim the cast erases.
   * {@link hasManagedFulfilmentEntitlement} validates the value against the real
   * Prisma enum before use, so an unknown string is denied, not trusted.
   */
  plan?: string | null;
  trialEndsAt?: Date | null;
  stripeSubscriptionId?: string | null;
  trialDecisionMade?: boolean | null;
}

/**
 * Does this creator CURRENTLY hold the entitlement that pays for managed
 * fulfilment — i.e. does `effectivePlan` resolve to PRO or better?
 *
 * FAIL-CLOSED, AND THE VALIDATION IS THE WHOLE POINT. `effectivePlan` reads four
 * columns, and every one of them is falsy-tolerant: feed it a payload whose
 * `trialEndsAt` / `trialDecisionMade` / `stripeSubscriptionId` were never
 * selected and it happily returns the RAW `plan` — which for the 135 trial-created
 * MAX rows is `"MAX"`, i.e. it would answer "entitled" for exactly the lapsed
 * creators this gate exists to deny. An omitted `select` would therefore be
 * fail-OPEN. So each field is checked for PRESENCE and TYPE before
 * `effectivePlan` is allowed to see it, and anything missing, mistyped, or
 * holding an unknown plan string is denied.
 *
 * ADMIN passes (it is the unlimited operator tier, and `PRO_TIER_PLANS` admits
 * it everywhere else in the tree — denying it only here would break staff
 * accounts on the roster). LITE and FREE do not. A residual `ULTRA` tombstone
 * resolves to MAX via `planTierFromDb` and passes, which is the intended spec-Q5
 * migration behaviour.
 */
export function hasManagedFulfilmentEntitlement(
  user: ManagedFulfilmentUser | null | undefined,
): boolean {
  if (!user) return false;
  const { plan, trialEndsAt, stripeSubscriptionId, trialDecisionMade } = user;

  // `plan` must be a REAL Prisma enum value. `PRISMA_PLAN_TO_TIER` is a total
  // Record over that enum, so a hasOwnProperty check is an exact membership
  // test — and it rejects the `undefined` an omitted select produces, which
  // would otherwise index the map to `undefined` and crash downstream.
  if (typeof plan !== "string") return false;
  if (!Object.prototype.hasOwnProperty.call(PRISMA_PLAN_TO_TIER, plan)) {
    return false;
  }
  // The trial columns decide lapse. `undefined` here is the fail-open hazard
  // described above, so it is rejected; `null` is a legitimate stored value for
  // the two nullable columns and is passed through.
  if (typeof trialDecisionMade !== "boolean") return false;
  if (!(trialEndsAt === null || trialEndsAt instanceof Date)) return false;
  if (
    !(stripeSubscriptionId === null || typeof stripeSubscriptionId === "string")
  ) {
    return false;
  }

  // ⚠️ DELIBERATELY `isProTierPlan(effectivePlan(...))`, NOT
  // `isProTierFeatureEligible` (2026-08-15). The four VA-request ADMISSION
  // sites (app/api/ultra/va-invites/**, app/api/admin/ultra/va-assignments)
  // were fixed to route through `isProTierFeatureEligible` — which excludes
  // trial-funded accounts — because they were wrongly handing a free-trial
  // user a NEW human VA. THIS function is not an admission site: it is the
  // FULFILMENT gate for a creator ALREADY on the roster. Narrowing it the same
  // way would flip `isVaManagedDriveOwner` (lib/drive/va-working-hours.ts)
  // false for every rostered trial user, which STOPS the worker holding their
  // footage and starts it AUTO-PUBLISHING raw, unedited video (see
  // lib/drive/demote-ultra-folders.ts and
  // __tests__/downgrade-autopublish-blocker.test.ts) — a materially different
  // and larger blast radius than closing the admission hole, and out of scope
  // for that fix. See lib/plan-entitlement.ts's "THE VA INCIDENT" note.
  return isProTierPlan(
    effectivePlan({
      plan: plan as DbPlan,
      trialEndsAt,
      stripeSubscriptionId,
      trialDecisionMade,
    }),
  );
}

/**
 * ★ THE FULFILMENT GATE — the single predicate the whole managed chain calls.
 *
 * True iff the creator is on the staff roster AND still entitled. Read the big
 * block above before using it: it is NOT for admission surfaces (circular), and
 * a `false` answer means "suspend fulfilment", never "delete the assignment".
 */
export function isVaManagedFulfilmentActive(
  user: ManagedFulfilmentUser | null | undefined,
): boolean {
  return isVaManagedCreator(user) && hasManagedFulfilmentEntitlement(user);
}

/**
 * Is this row VA-grid managed (so its time must be snapped, not client-chosen)?
 *
 * PRODUCT MODEL (owner): a staff-fulfilled creator only films; the VA + editors
 * handle scheduling. So EVERY post of a ROSTERED creator is grid-managed,
 * brand-sponsored or not. Managed iff the creator holds a `VaAssignment` AND
 * still holds the entitlement that pays for it.
 *
 * ⬅️ MOVED HERE 2026-08-26. It used to live in `lib/ultra/snap-schedule.ts`.
 * That module is gone with the tier (owner: "ultra tier shouldn't exist
 * anywhere") and must never come back, but the PREDICATE was never about Ultra
 * — it is membership × entitlement, which is exactly what this module owns. It
 * is kept as a named alias rather than folded into its one-line body because
 * `lib/va/__tests__/managed-fulfilment-entitlement.test.ts` pins the grid-snap
 * SITE separately from the Drive-watch site, and a site that stops having a
 * name stops having a guard.
 *
 * ⚠️ `creator` MUST be loaded with {@link MANAGED_FULFILMENT_SELECT}. A payload
 * carrying only `managedByVa` fails closed here, which sends a genuinely managed
 * row down the self-serve path (client-chosen time, no grid snap) rather than
 * crashing — safe, but wrong, so widen the caller's `select`.
 */
export function isVaGridManaged(
  creator: ManagedFulfilmentUser | null | undefined,
  campaign?: unknown,
): boolean {
  void campaign;
  return isVaManagedFulfilmentActive(creator);
}
