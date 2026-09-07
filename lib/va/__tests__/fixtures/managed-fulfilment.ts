/**
 * lib/va/__tests__/fixtures/managed-fulfilment.ts
 *
 * Shared user-row fixtures for the ENTITLEMENT × MEMBERSHIP fulfilment gate
 * (`isVaManagedFulfilmentActive`, lib/va/managed-creator.ts).
 *
 * NOT a test file — it has no `.test.ts` suffix, so vitest's
 * `**\/__tests__/**\/*.test.ts` include glob does not collect it.
 *
 * ═══ WHY THESE EXIST ═══════════════════════════════════════════════════════
 * The gate is FAIL-CLOSED on missing plan data: a fixture that supplies only
 * `managedByVa` is DENIED, because an absent `trialDecisionMade` /
 * `trialEndsAt` is indistinguishable from a lapsed trial and the alternative
 * (trusting the raw `plan` column) is exactly the production bug this gate
 * closes — 135 of 140 MAX rows are trial-created, so `plan: "MAX"` is not
 * evidence of entitlement.
 *
 * So every managed-chain fixture must now model a REAL row. Spread one of the
 * plan blocks below next to `managedByVa` rather than hand-rolling four columns
 * per test, so the whole suite moves together if the gate's inputs change.
 */

/**
 * Unambiguously ENTITLED: a MAX plan backed by a real Stripe subscription.
 * `needsTrialDecision` short-circuits on the `sub_` id, so this row is entitled
 * regardless of the clock — which is what makes it the right default for tests
 * that are about something else entirely.
 */
export const ENTITLED_PLAN_FIELDS = {
  plan: "MAX",
  trialEndsAt: null,
  stripeSubscriptionId: "sub_live_max",
  trialDecisionMade: true,
} as const;

/** Unambiguously entitled on the PRO tier (same reasoning as above). */
export const ENTITLED_PRO_PLAN_FIELDS = {
  plan: "PRO",
  trialEndsAt: null,
  stripeSubscriptionId: "sub_live_pro",
  trialDecisionMade: true,
} as const;

/**
 * THE REGRESSION SHAPE. Plan column still reads MAX — as 135 of the 140 real
 * MAX rows do — but the trial has expired with no decision and no paid
 * subscription, so `effectivePlan` resolves it to FREE. Fulfilment must be
 * DENIED for this row while its VaAssignment survives untouched.
 */
export const LAPSED_TRIAL_PLAN_FIELDS = {
  plan: "MAX",
  trialEndsAt: new Date("2020-01-01T00:00:00.000Z"),
  stripeSubscriptionId: null,
  trialDecisionMade: false,
} as const;

/** Explicitly downgraded to FREE after a trial decision. Denied. */
export const FREE_PLAN_FIELDS = {
  plan: "FREE",
  trialEndsAt: null,
  stripeSubscriptionId: null,
  trialDecisionMade: true,
} as const;

/**
 * A live trial. `effectivePlan` resolves ANY non-ADMIN plan with a future
 * `trialEndsAt` to MAX, so this is entitled — including from a `plan: "FREE"`
 * column, which is precisely why the gate cannot be a Prisma `plan` filter.
 */
export function activeTrialPlanFields(
  plan: string = "MAX",
): Readonly<Record<string, unknown>> {
  return {
    plan,
    trialEndsAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    trialDecisionMade: false,
    stripeSubscriptionId: null,
  };
}

/**
 * Roster membership + entitlement as a spreadable block, for fixtures that build
 * a user row inline (`{ id, email, name, ...ENTITLED_MANAGED_CREATOR }`).
 */
export const ENTITLED_MANAGED_CREATOR = {
  managedByVa: { id: "va-assignment-1" },
  ...ENTITLED_PLAN_FIELDS,
} as const;

/** A rostered + entitled creator — the default "managed creator" fixture. */
export function entitledManagedCreator(
  overrides: Record<string, unknown> = {},
) {
  return {
    managedByVa: { id: "va-assignment-1" },
    ...ENTITLED_PLAN_FIELDS,
    ...overrides,
  };
}

/** Rostered but LAPSED — membership without entitlement. Fulfilment denied. */
export function lapsedManagedCreator(overrides: Record<string, unknown> = {}) {
  return {
    managedByVa: { id: "va-assignment-1" },
    ...LAPSED_TRIAL_PLAN_FIELDS,
    ...overrides,
  };
}

/** Entitled but NOT on the roster. Fulfilment denied (no membership). */
export function unrosteredEntitledCreator(
  overrides: Record<string, unknown> = {},
) {
  return {
    managedByVa: null,
    ...ENTITLED_PLAN_FIELDS,
    ...overrides,
  };
}
