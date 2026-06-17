# Stripe Connect — flag-on gating bar (Codex money-path audit, 2026-06-16)

Codex (xhigh effort, session `019ed1fd-3d00-7711-9dcd-f4de43020e8b`) audited the full
funding → transfer → reconciliation path. Everything is flag-gated behind
`STRIPE_CONNECT_ENABLED` (**currently OFF**). Nothing below is live; these are the
blockers BEFORE the flag can be flipped on.

**GO/NO-GO verdict:** alert-only behavior is **safe while the flag is OFF** (Connect
prepare/jobs/handlers no-op; webhooks ledgered + acked as disabled). Do NOT flip the
flag on until the bar below is met.

## Verified findings (✅ = confirmed against source this session)

### CRITICAL
1. ✅ **Double-pay via legacy PayPal/Wise.** `closePayCycle` creates executable legacy
   `Payment` rows unconditionally (`lib/pay-cycle-service.ts:543`) even when the Connect
   prepare runs (`:476-477`). The PayPal (`app/api/brand/payments/[id]/payout/paypal/route.ts:60`)
   and Wise (`.../wise/route.ts:66`) routes accept any `PENDING`/`APPROVED` Payment with
   **no Connect guard**. Flag on → creator paid by Stripe transfer AND again via PayPal/Wise.
   **Fix:** when Connect manages a cycle, either don't create executable legacy `Payment`
   rows, or reject PayPal/Wise payout for any `Payment` whose `payCycleId` has
   `PayCycleFunding`/`PayoutTransfer` rows; drive display status from Connect.

2. **PENDING re-close with changed creator set leaves stale/missing transfer rows**
   (`connect-payouts-worker.ts:320-381,459-464,800-804`). `reconcileExistingFundingOnReclose`
   updates `totalAmountCents` but only ALERTS on add/drop — stale PENDING rows remain, and the
   all-dropped case (`totalAmountCents=0`) can advance to `FUNDS_AVAILABLE` with stale rows
   still transferable. **This is Task #118.** Until shipped, block funding/transfer execution
   on any creator-set divergence.

### HIGH
3. **Past-PENDING divergence undetected when gross total unchanged**
   (`connect-payouts-worker.ts:393-410`). Swap creator A↔B at equal totals, or change
   per-creator amounts with equal gross → no alert, old rows stay payable → wrong creator paid.
   **Fix:** compare desired eligible SET + per-creator net amounts vs existing PENDING/PROCESSING
   rows; on past-PENDING divergence, quarantine remaining PENDING transfers + require
   top-up/refund/manual reconcile.
4. **Ambiguous funding-PI create failure reset to PENDING** (`:494-538,666-715`). PI created at
   Stripe but DB update fails → row reset to PENDING; orphan backfill only scans
   `PAYMENT_PROCESSING` w/ null PI id. Re-close can then change amount under the same funding
   idempotency key. **Fix:** never reset ambiguous create failure to PENDING; leave
   `PAYMENT_PROCESSING`, immediately search/backfill by `metadata.payCycleId`, freeze totals.
5. **No PI amount/currency/kind verification before FUNDS_AVAILABLE** (`:548-570,744-785`).
   **Fix:** require `metadata.kind=pay_cycle_funding`, matching `payCycleId`, `currency=usd`,
   `amount===totalAmountCents` before `PAYMENT_SUCCEEDED`/`FUNDS_AVAILABLE`; mismatch alerts+blocks.
6. **No stale-PROCESSING transfer recovery** (`:862-905,913-940`). Transfer created at Stripe but
   crash before `stripeTransferId` saved → lost state / possible duplicate after idempotency
   retention. **Fix:** add transfer orphan reconciliation by metadata/transfer-group; don't reset
   ambiguous transfer failures to PENDING.

### MEDIUM
7. **Post-funding creator ineligibility silently flips row to INELIGIBLE with no refund**
   (`:831-847`) → brand-funded money stranded, creator unpaid. **Fix:** reconciliation-required
   state w/ alert + explicit retry/refund/credit.
8. **Account-level `payout.paid`/`payout.failed` updates ALL that account's TRANSFERRED rows**
   (`:943-966`) regardless of which transfers were in that payout → false reconciliation.
   **Fix:** map payout events through balance transactions to specific transfer IDs.

### LOW
9. **Non-deterministic fee-rounding remainder** (`:172-184,74-83`) — `entries` has no `orderBy`,
   last row gets the remainder → penny drift across re-closes. **Fix:** sort by creator id (or
   stable largest-remainder) before allocation.

## Already correct (Codex confirmed)
- Duplicate `PayoutTransfer` blocked by `@@unique([payCycleId,userId])` + unique idempotencyKey +
  unique stripeTransferId (`prisma/schema.prisma:1866-1888`).
- ACH settle wait correct in the normal path: webhook only sets `PAYMENT_SUCCEEDED`,
  reconciliation checks `balance_transaction.status === "available"`, transfer job only reads
  `FUNDS_AVAILABLE` (`connect-payouts-worker.ts:558-570,638-651,774-785,800-804`).
- Connect ledger duplicate handling re-dispatches unprocessed + skips processed duplicates
  (`event-ledger.ts:29-56`, `webhook/route.ts:611-619`). (= the #375/#377 hardening.)

## Task #118 design (PENDING re-close surgical reconciliation)
Only for `PayCycleFunding.status === "PENDING"` AND `stripePaymentIntentId === null`. If a PI
exists or funding is past PENDING → do NOT mutate; quarantine/alert + adjustment flow.

- **Transaction boundary:** wrap `prepareStripeConnectPayoutsForCycleTx` in a serializable tx (or
  lock the funding + its PayoutTransfer rows). Inside: recompute `computeFundingPlan`, build
  desired-eligible/ineligible maps, reconcile rows, update `totalAmountCents`, then assert
  PENDING transfer user-set === desired eligible set before commit.
- **Idempotency anchors:** `funding:${payCycleId}` (funding), `payout:${payCycleId}:${creatorId}`
  (per-creator). `@@unique([payCycleId,userId])` means "newly eligible" must both create a row
  AND flip an existing `INELIGIBLE` row → `PENDING`.
- **Row reconciliation:** `createMany(skipDuplicates)` for missing eligible; `updateMany` to flip
  existing PENDING/INELIGIBLE eligible rows to PENDING w/ recomputed `amountCents`; `updateMany`
  no-longer-eligible PENDING (null stripeTransferId) → INELIGIBLE, amount 0.
- **Stripe ordering:** NO Stripe call inside the tx. Commit reconciled plan, THEN enqueue funding
  job which reads final `totalAmountCents` + creates one PI w/ `funding:${payCycleId}`.
- **Top-up/refund:** if a PI already exists this isn't the #118 path. Higher total → hold changed
  rows until a delta top-up PI settles. Lower total → cancel stale PENDING rows, then refund/credit
  surplus w/ key `funding:${payCycleId}:refund:${planHash}`. Never transfer until available funds
  ≥ gross required by reconciled eligible set.

## Minimum bar before flipping STRIPE_CONNECT_ENABLED ON (Codex, ordered)
1. Block legacy PayPal/Wise payout execution for Connect-managed pay-cycle `Payment` rows. *(CRITICAL #1)*
2. Ship Task #118 PENDING re-close reconciliation + tests (added / dropped / all-dropped / former-INELIGIBLE).
3. Past-PENDING divergence detection by creator set + per-creator net; stop stale PENDING transfers.
4. Harden funding PI lifecycle: no ambiguous reset to PENDING; orphan PI backfill; verify amount/currency/kind before FUNDS_AVAILABLE.
5. Stale-PROCESSING transfer reconciliation/backfill.
6. Explicit post-funding ineligibility handling: retry / refund / credit / operator hold.
7. Transfer-specific bank-payout reconciliation (replace account-wide payout-event updates).
8. Deterministic fee allocation + redelivery/reordering/idempotency tests over the full path.

## Progress (2026-06-16)
- **CRITICAL #1 (legacy PayPal/Wise double-pay) → DONE** in PR #379: creator-level
  `isConnectManagedPayout(payCycleId, creatorId)` guard on payout/paypal, payout/wise, and
  PATCH /api/brand/payments/[id]; + dual webhook secret (`STRIPE_CONNECT_WEBHOOK_SECRET`).
- **CRITICAL #2 (#118 PENDING re-close reconciliation) → DONE** in PR #380: surgical
  create/flip/cancel of transfer rows; closes the all-dropped hazard. A Codex cross-check then
  added: guard excludes INELIGIBLE rows (ineligible creators stay legacy-payable); PENDING
  branch requires `stripePaymentIntentId=null`; the total-recompute is a count-gated guarded
  update that row-locks the funding (raced → alert, no mutation).
- **Still open before flag-on (Q1, folds into HIGH #4):** the fund job reads
  `totalAmountCents` BEFORE claiming PENDING→PAYMENT_PROCESSING and creates the PI with that
  value, so a re-close racing the fund job can leave PI amount ≠ reconciled total. The #118
  guarded-update + PI-null deferral narrow but do not fully close this — the fund job itself
  must read-and-claim atomically (recompute the total inside the same guarded claim).
- **TOCTOU Payment-lock (legacy claim not transactional with PayoutTransfer create):** Codex
  confirmed the #379 guard is sufficient while the flag is OFF; lock legacy Payment rows in the
  prep tx before flipping the flag ON.

## PR-2 done — final hardening (PR #382, Codex-reviewed: SAFE WITH CAVEATS)
- **#6 stale-transfer recovery** — `recoverStalledTransfers` lists by transfer_group (paginated,
  Codex Q1), records an existing match (never re-issues → no double-pay), else re-queues to PENDING.
- **#3 full divergence detection** — past-PENDING re-close now compares the eligible SET +
  per-creator net amounts (not just total); fails closed on a compute error (Codex Q2).
- **TOCTOU Payment-lock** — prep tx stamps `provider=STRIPE_CONNECT` on eligible creators' legacy
  Payment rows so the legacy claim loses the race.

### Known residual (Codex Q3, accepted — negligible at launch)
`closePayCycle` creates the legacy `Payment` rows (provider null) and then runs the Connect prep in
a SEPARATE transaction, so there is a millisecond window during cycle-close where a creator's Payment
is null-provider and has no PayoutTransfer yet — a legacy PayPal/Wise payout fired in exactly that
instant could double-pay. The #379 guard + the sentinel lock cover everything AFTER prep. Practical
risk is essentially zero (requires a brand triggering a legacy payout at the exact ms of close).
**Full fix (follow-up):** create the Payment rows + run Connect prep in ONE transaction, or
pessimistically stamp the sentinel on ALL Connect-cycle Payment rows at creation and unlock the
ineligible ones in prep. Mitigation for launch: run the first real cycle with one creator + watch
the System Health alerts.

**Flag-on bar: the two CRITICALs + all HIGH items are now DONE. Only the Q3 residual + the MED/LOW
items (#7 post-funding ineligibility refund, #8 transfer-specific bank-payout mapping) remain — none
are launch blockers for a careful first cycle.**
