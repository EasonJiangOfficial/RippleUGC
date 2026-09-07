# Boosted campaign purchase

The owner requested a visible 30-credit charge when an extra boosted campaign
finishes setup, and the same price when upgrading a normal campaign. The existing
monthly recurrence stays in place and is disclosed before confirmation. The rate
is still the canonical BOOSTED_CAMPAIGN rate (30 credits), not a separate product.

Create and join review fetch a live quote before enabling Finish. Loading, failed
or unavailable quotes cannot submit. The normal campaign's first upgrade button
also shows its price or included status. Successful purchases refresh the credit
balance. The obsolete text saying a partner call triggers charging was removed.

All purchases still pass through boostCampaign. Its user advisory lock serializes
included-slot selection; the user and campaign rows are locked and reread before
spend. The quoted maximum prevents a stale included quote from silently charging
30 credits. The free-slot picker passes zero too. The actual debit, campaign flip
and boosted timestamp remain in one transaction, with the existing per-campaign
billing-period ledger key. Monthly renewal policy and supplier configuration did
not change. A price reduction may charge less than confirmed, never more.

Read-only GET /api/campaigns/boost-quote supports a join that has not created its
replica yet. It uses the same roster, sticky-paid accounting, cap and credit quote
as an existing campaign; it creates no campaign or debit. Joining still commits
its normal replica before requesting the boost, so join failures do not debit.

## Verification

Focused server and component coverage includes quotes, included/paid setup,
malformed confirmation, authentication, price changes, retry, cap and wizard
resume. A separate disposable PostgreSQL database on loopback port 5435 applied
149 migrations from empty. Four integration tests passed with the real ledger:

- Eight concurrent finishes produce exactly one 30-credit debit and one boost.
- A failure after debit rolls back the charge and campaign; retry succeeds once.
- Two zero-price quotes racing for the last included slot produce one free boost
  and one price-change refusal, with no debit.
- Short balance, wrong identity and a newly downgraded plan cannot charge.

assertCreditInvariant passes after every money scenario. User and ledger fixtures
are deleted after tests. No production data, Stripe purchases or messages are used.

The dev-only /review/harness/boost-purchase renders the real review and upgrade
components behind mocked HTTP responses. Create, join and upgrade were captured
and opened at 1440px and 390px, plus included dark and failed-quote mobile states.
The final 30-credit CTA fits, recurrence is visible and failed quotes show Retry.
This is local proof; production deployment and billing verification remain separate.
