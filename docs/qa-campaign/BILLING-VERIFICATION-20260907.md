# Billing backlog verification — September 7, 2026

Current source reviewed from e6345c656. No production payment, refund, trial grant or subscription mutation was performed by this audit.

| Historical finding | Current disposition | Proof |
|---|---|---|
| credits-plans-billing-01 | Fixed in PR1624. First paid-period boosted billing uses the containing funded cycle. | Sealed CPB01 real PostgreSQL regression passed. |
| credits-plans-billing-02 | Checkout reconciliation refuses an inconsistent paid pack amount instead of trusting credit metadata alone. | Sealed CPB02 mocks and current credit-topup behavioral suite passed. |
| credits-plans-billing-03 | Drained trials receive the upgrade path; top-up refusal no longer says their plan has no credits. | Sealed CPB03 passed. Separate late editor-submit recovery remains tracked under Wave1 intake06. |
| credits-plans-billing-04 | Fixed in PR1624. Charged/refunded/recreated attempts use a refund-aware charge key while replays remain idempotent. | Sealed CPB04 real PostgreSQL regression passed. |
| credits-plans-billing-05 | Refund replay checks the existing entry payload and type rather than acknowledging any same-account entry. | Sealed CPB05 real PostgreSQL regression passed. |
| credits-plans-billing-06 | Recycled trials lose metered entitlement and receive the held-credit notification. Credits remain held rather than silently confiscated. | Sealed CPB06 real PostgreSQL regression passed. |
| credits-plans-billing-07 | Cancelled/expired users are refused by the server post-creation plan gate. | Sealed CPB07 real PostgreSQL regression passed. |
| credits-plans-billing-08 | Ledger contention is converted only from InsufficientCreditsError into the typed insufficient-credit refusal using the locked balance. Other failures still throw. | Dedicated debit-contention-typed-refusal suite passed. |
| credits-plans-billing-09 | Plan GET bounds Stripe reconciliation to six seconds, returns stored entitlement, and catches late provider rejection. | New fake-clock route regression verified unfinished at5999ms, stored plan at6000ms, and a safely handled late rejection. This bounds the Stripe wait, not all DB/network work in the route. |

Five historical PostgreSQL files (01/04/05/06/07) passed8 tests on the isolated sealed waveoneverify lane. The four-file A4/A6/CPB02/CPB03 sealed run passed13 tests. Root’s adjacent debit/plan/top-up suites passed42 tests; the added deadline regression then passed with the route suite. These are scoped checks, not evidence of a real Stripe transaction.

An initial unsealed A4 invocation was correctly refused by the QA preload. It was rerun through the approved lane; no guard was bypassed.

Evidence: `/private/tmp/ripple-wave2-money-runtime.log`, `/private/tmp/ripple-wave1-writeback-wave2-final.log` (four named files only; separate writeback failures were fixture issues tracked in the Wave1 report), `/private/tmp/ripple-billing-focused-audit.log`, `/private/tmp/ripple-plan-sync-budget-test.log`.

The separate signup gap was reproduced at the audited base and repaired in source462b25875, integrated into this release. Local actual-browser proof covers FREE/zero before acceptance, 30 credits once after acceptance and editor application isolation; see docs/QA-CREATOR-JOURNEY-20260907.md. Production status requires this release deployment, not these billing checks.
