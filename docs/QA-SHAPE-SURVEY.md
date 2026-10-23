# QA shape survey — production, read-only

Counts, histograms and null-ness only. **No names, e-mails, captions, ids or amounts belonging to a person appear here** — every column below is an aggregate or an enum label, which is why this file is committable.

Produced by `scripts/qa/seed/shape-survey.mts`, which asserts every statement starts with `SELECT` before sending it and never prints the connection string.

- Generated: 2026-09-05T04:27:16.749Z
- Target: a REMOTE postgres (supabase.com)
- Surveys run: 15, answered: 6, refused: 9

## Findings — a survey production could not answer

A refusal here is a real difference between the launch branch and the database it will be deployed onto, not a script bug.

- **ScheduledPost — publishHandoff** — `Raw query failed. Code: `42703`. Message: `column "publishHandoff" does not exist``
- **ScheduledPost — premiumRail** — `Raw query failed. Code: `42703`. Message: `column "premiumRail" does not exist``
- **ScheduledPost — status × publishHandoff × premiumRail** — `Raw query failed. Code: `42703`. Message: `column "publishHandoff" does not exist``
- **EditRequest — status** — `Raw query failed. Code: `42P01`. Message: `relation "EditRequest" does not exist``
- **EditRequest — deadline and lifecycle column null-ness** — `Raw query failed. Code: `42P01`. Message: `relation "EditRequest" does not exist``
- **EditRequest — creditsCharged, autoEdit, trialSubsidised** — `Raw query failed. Code: `42P01`. Message: `relation "EditRequest" does not exist``
- **Campaign — fulfilment** — `Raw query failed. Code: `42703`. Message: `column "fulfilment" does not exist``
- **CreditAccount — count, status, and cached balance vs ledger sum** — `Raw query failed. Code: `42P01`. Message: `relation "CreditAccount" does not exist``
- **CreditLedgerEntry — type** — `Raw query failed. Code: `42P01`. Message: `relation "CreditLedgerEntry" does not exist``

## What this changed in the seed

Written by hand and kept with the script, because a survey nobody acted on is a report. Each line names the decision `scripts/qa/seed/seed.mts` takes because of a number above.

1. **A NULL `publishJobId` is the majority shape, not an edge case.** The seed carries several, including one on a SCHEDULED post whose slot has already passed — the stranded post nothing will ever pick up.
2. **Every connected account on production has a NULL `tokenExpiresAt`.** So the expiry-driven paths have never met real data. The seed carries NULL (production's shape) *and* expired *and* valid, and every seeded token is deliberately invalid so a publish that escapes the egress guard cannot authenticate.
3. **`FREE` is a real population, not a hypothetical.** The seed carries a cancelled, locked-out user, and a legacy pre-V2 subscriber still renewing on a retired Stripe price.
4. **Anything a survey could not answer is a DEPLOY-SHAPE risk, not a gap in the seed.** A table or column that does not exist on production is one the launch migration creates; the deploy-shape rehearsal (methodology §3), not the seed, is what covers it.

## ScheduledPost — publishHandoff

_NULL is the legacy/normal rail. Every non-NULL value must be refused by every automated publish path forever._

⚠️ **Refused by production:** `Raw query failed. Code: `42703`. Message: `column "publishHandoff" does not exist``

## ScheduledPost — publishJobId null-ness

_A NULL jobId on a SCHEDULED post is the stranded-post shape; the seed needs both._

| job_id_is_null | rows |
| --- | --- |
| false | 3344 |
| true | 3713 |

## ScheduledPost — premiumRail

_The CHOICE, not the outcome. Cross-check it against publishHandoff below._

⚠️ **Refused by production:** `Raw query failed. Code: `42703`. Message: `column "premiumRail" does not exist``

## ScheduledPost — status

_Which terminal and in-flight states actually exist in the wild._

| status | rows |
| --- | --- |
| PUBLISHED | 2793 |
| CANCELLED | 1905 |
| SCHEDULED | 1822 |
| PARTIALLY_PUBLISHED | 510 |
| FAILED | 21 |
| PENDING_APPROVAL | 6 |

## ScheduledPost — status × publishHandoff × premiumRail

_The combinations that exist. A combination production has never reached is one the seed can skip; one it HAS reached and the seed lacks is a hole._

⚠️ **Refused by production:** `Raw query failed. Code: `42703`. Message: `column "publishHandoff" does not exist``

## EditRequest — status

_AVAILABLE / CLAIMED / DELIVERED / CANCELLED, as they actually distribute._

⚠️ **Refused by production:** `Raw query failed. Code: `42P01`. Message: `relation "EditRequest" does not exist``

## EditRequest — deadline and lifecycle column null-ness

_deliveryDeadlineAt is nullable and refundedAt/claimedAt/deliveredAt drive every money branch._

⚠️ **Refused by production:** `Raw query failed. Code: `42P01`. Message: `relation "EditRequest" does not exist``

## EditRequest — creditsCharged, autoEdit, trialSubsidised

_creditsCharged > 0 is what the reconciler joins to a DEBIT. A 0-charge row is the known bulk-editing revenue hole._

⚠️ **Refused by production:** `Raw query failed. Code: `42P01`. Message: `relation "EditRequest" does not exist``

## Campaign — fulfilment

_The ONLY column that means 'this is billed'. Expected to be MISSING on production (~53 migrations behind); that absence is itself the finding._

⚠️ **Refused by production:** `Raw query failed. Code: `42703`. Message: `column "fulfilment" does not exist``

## User — plan

_Trial resolves to MAX; FREE is deleted from the enum; a legacy pre-V2 subscriber must still resolve._

| plan | rows |
| --- | --- |
| MAX | 177 |
| FREE | 23 |
| PRO | 5 |
| ADMIN | 3 |

## CreditAccount — count, status, and cached balance vs ledger sum

_balanceCredits is a CACHED column over an append-only ledger. Any drift here is the reconciler's whole reason to exist._

⚠️ **Refused by production:** `Raw query failed. Code: `42P01`. Message: `relation "CreditAccount" does not exist``

## CreditLedgerEntry — type

_Which entry types exist at all. A REFUND with no matching DEBIT reference is a launch blocker class._

⚠️ **Refused by production:** `Raw query failed. Code: `42P01`. Message: `relation "CreditLedgerEntry" does not exist``

## EscrowLedgerEntry — providerEnvironment

_LIVE vs SANDBOX stamping. A QA row stamped LIVE is money-shaped corruption._

_no rows_

## ConnectedAccount — platform and provider

_Real users route through Post for Me, not META_DIRECT — the seed must match._

| platform | provider | rows |
| --- | --- | --- |
| INSTAGRAM | POST_FOR_ME | 201 |
| TIKTOK | POST_FOR_ME | 186 |
| YOUTUBE | POST_FOR_ME | 142 |
| FACEBOOK | POST_FOR_ME | 68 |
| INSTAGRAM | OUTSTAND | 3 |
| TIKTOK | OUTSTAND | 1 |
| FACEBOOK | META_DIRECT | 1 |
| INSTAGRAM | META_DIRECT | 1 |
| TIKTOK | META_DIRECT | 1 |

## ConnectedAccount — token expiry and disconnection

_Instagram tokens expire in 60 days, TikTok access tokens in 24 hours. Expired-token rows are a seeded state, not an accident._

| rows | expiry_null | expired | valid | disconnected | needs_reauth | provider_account_id_null |
| --- | --- | --- | --- | --- | --- | --- |
| 604 | 604 | 0 | 0 | 13 | 4 | 3 |
