-- ═══════════════════════════════════════════════════════════════════════════
-- Spec Q17 — DELETE the ULTRA plan tier.
--
-- Owner, verbatim (2026-07-30):
--   "For the Ultra plan that shouldn't even exist. That's what I mean when I
--    said I wanted to combine them, because the Ultra legit, I just want to
--    implement it in Pro and Max."
--
-- ═══ THIS MIGRATION IS DATA-ONLY. IT DOES NOT TOUCH THE ENUM TYPE. ═════════
-- Postgres has no `ALTER TYPE ... DROP VALUE`. Dropping the `ULTRA` label would
-- mean creating a replacement type, rewriting every column that uses it, moving
-- defaults and constraints, and dropping the old type — across every FK-bearing
-- table. Production holds 0 ULTRA rows, so that is real risk for zero gain.
--
-- `ULTRA` therefore stays in the physical enum as an UNREACHABLE TOMBSTONE, and
-- prisma/schema.prisma keeps the label for the same reason (see the comment on
-- `enum Plan`): schema and database stay byte-equal, so `prisma migrate` never
-- proposes that destructive type rebuild on its own. Nothing in the application
-- can produce the value — `PLAN_TIERS` (lib/plan-tiers.ts) omits it, which makes
-- `plan === "ULTRA"` a compile error, and the admin PATCH z.enum rejects it.
--
-- ═══ IDEMPOTENT BY CONSTRUCTION ═══════════════════════════════════════════
-- Both statements are `WHERE plan = 'ULTRA'` updates. Re-running matches zero
-- rows and is a no-op. Verified read-only against production 2026-07-31: 0 rows
-- with plan='ULTRA', so this moves nothing TODAY — but "zero today" is not
-- "zero at deploy time", and correctness here is what makes that safe.
-- ═══════════════════════════════════════════════════════════════════════════

-- ── STEP 1 (MUST run before step 2, while the rows are still identifiable) ──
-- Stamp the operator-grant sentinel on any ULTRA row that has no subscription.
--
-- WHY THIS IS NOT OPTIONAL: ULTRA was operator-granted, so those rows commonly
-- carry stripeSubscriptionId = NULL. `effectivePlan` (lib/plan.ts) used to pass
-- ULTRA straight through, ahead of the trial branch — it never asked about
-- subscriptions. After step 2 the row is MAX, and MAX *is* subject to
-- `needsTrialDecision`: a NULL subscription with a lapsed/absent trial resolves
-- to **FREE**, not MAX. Re-homing the customer would silently strip the access
-- this migration exists to preserve.
--
-- 'admin-override' is ADMIN_OVERRIDE_SUBSCRIPTION_ID (lib/plan.ts). It is
-- already treated as a real, non-Stripe grant everywhere that matters:
-- `needsTrialDecision` (lib/trial-gate.ts) sees a non-null subscription and
-- skips the downgrade, while `isRealStripeSubscriptionId` returns false so
-- `syncPlanFromStripe` and the reconciler leave the grant alone rather than
-- clobbering it back to FREE against a subscription that does not exist.
--
-- A row that DOES hold a real `sub_` id is left untouched — Stripe owns it.
UPDATE "User"
SET "stripeSubscriptionId" = 'admin-override'
WHERE "plan" = 'ULTRA'
  AND "stripeSubscriptionId" IS NULL;

-- ── STEP 2 — re-home the customers (spec Q5: ULTRA folds into MAX) ─────────
-- MAX is the tier that carries the ULTRA entitlements after Q17, so this is a
-- lateral move in access, not a downgrade.
UPDATE "User"
SET "plan" = 'MAX'
WHERE "plan" = 'ULTRA';
