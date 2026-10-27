# Legacy paid migration checkpoint

Request: move eight primary-audited paid legacy subscriptions to closest current plan now, preserve prepaid amount/period, request resubscribe at each paid period's end. Owner explicitly chose each paid period's end. Four Pro and four Max monthly targets. Primary holds exact private cohort and production authority; worker has executed no production writes, messages, migration, merge or deploy.

Checkout: /Users/easonjiangabc/.codex/worktrees/legacy-plan-migration/RippleUGC, branch codex/legacy-plan-migration. Fresh fetch/forward merge on October 27 leaves HEAD and origin/main at 546fd1d52ea6ed6bca35d22f4446ed1037d95bcc. Requested Sol/low runtime cannot be independently verified from tool metadata. CodeGraph reports unindexed; stopped graph calls.

## Candidate

- lib/stripe/legacy-paid-migration.ts: pure conservative planner, injectable writer, stable per-sub/target/end idempotency key and immediate readback. Explicit approved paid-period timing required. Skip nonactive/schedule/pending updates/pause collection/truncated or multiple items/changed identity, price, item, mode or end. Require quantity one, licensed same interval USD price at current amount and authoritative configured target ID. Latest positive paid invoice ID and linked nonproration line must cover now through cutoff. Invoice pages >100 or open/draft/uncollectible invoices fail closed. Existing cancel_at equal cutoff is preserved by omitting cancellation parameters; earlier/different manual cancellation skips. Metadata records original price/invoice/anchor/cancellation shape. A marked subscription whose cancellation was removed is never rearmed.
- lib/stripe/legacy-paid-migration-batch.ts and scripts/legacy-paid-migration.ts: finite strict eight-entry 4Pro/4Max monthly schema. CLI defaults READ-ONLY; writes require --apply --approve-paid-period-end. Scoped environment PLANS and planForPriceId must match target IDs. Private input and append-only receipt paths required, permissions0600. No env file loaded by CLI; use existing verified authentication. Only aggregate counts leave stdout. Skipped entries continue to other audited entries, and CLI exits2 if any skipped. Any failed/ambiguous write stops; rerun same input reconciles live marker before writing again.
- lib/email/legacy-paid-migration.ts: migration-marked exact-end cancellation producer after deactivatePro. Old subscription/cutoff survives in durable outbox key. Existing deleted-event retry-on-failure policy retries failed enqueue. Generic/early cancellations excluded. Existing outbox uniqueness handles repeat producer calls.
- lib/email/outbox.ts: delivery recheck DB and live Stripe so restored/renewed subscribers do not get stale notice; transient reads use existing bounded retry budget and PENDING state. Existing suppression and provider behavior retained.
- app/api/stripe/webhook/route.ts: only two lines in deleted case invoke notice after deactivation. No schema, entitlement, session, plan sync or shared plan-change edits.

## Proof

npm ci --ignore-scripts succeeded in this checkout; generated Prisma client through sealed qa.sh node. node require.resolve confirms local vitest; guard installed true. Copied only existing .env.qa after verifying loopback DB/direct/Redis/storage/stub/Supabase URLs, port5434 QA DB, QA Stripe key prefix and QA bucket; no production.env or .env.local read/copied.

Initial meaningful behavior stub: 2 failed/10passed, exit1. Added paid-coverage/mode/pause/cancellation regressions:6failed/12passed before fix;19helper tests pass after. Latest combined scoped run8files107tests exit0 (helper, batch, email, outbox/edge/provider, webhook idempotency, normal credit activation), /private/tmp/legacy-final-focused.log. Earlier18 and97 counts are superseded by this run. CLI --help exits0, invalid args exits1 with no network or sensitive error output. git diff --check passed. Final sealed TSC and mandatory existing prepush fullgate passed exit0:3575passedfiles/10skipped,48193passedtests/44skipped, receiptcc62a7ae74e3. Gate log /private/tmp/legacy-full-gate.log; separate finalTSC log /private/tmp/legacy-final-tsc.log. Gate owns shared mutex and uses existing .claude/test-gate.json; no override or bypass.

Credit code is unchanged. Existing activation tests verify target allotment topup and retry zero. Current Pro56→Max80 gives at most24 extra included credits if56 already granted this cycle; prior90grant toMax80 gives0 (delta<=0), never removes credits. Lite→Pro may grant56 if no metered cycle grant exists. Same-tier Max stays80/no repeat grant. Purchased credit ledger entries are not deleted or rewritten by these paths; no production balance proof claimed.

## Private audit file schema / commands

JSON root: version="legacy-paid-2026-10-v1", cohortVerified=true, entries exactly8. Each entry: livemode(boolean), paidInvoiceId(in_), subscriptionId(sub_), customerId(cus_), itemId(si_), fromPriceId(price_), paidThrough(integer UTC epoch seconds), targetPriceId(price_), targetTier(PRO/MAX), interval="month", approvedTiming="paid-period-end". Unique customer/subscription identities; exactly4PRO/4MAX; one mode. No names or emails in this file. Keep outside repository, mode0600.

Dry-run: npx tsx scripts/legacy-paid-migration.ts --input /private/path/audit.json --receipts /private/path/receipts.jsonl
Apply only primary after release/approved audit: same command plus --apply --approve-paid-period-end.
Local tests use scripts/qa/infra/qa.sh, never bare runtime or NODE_OPTIONS override. Production CLI is never run by worker.

## Remaining and risks

Independent final review reported no blocking code findings through primary; residual Stripe API race accepted with operator event checks and stop/reconcile competing choices. Final TSC/fullgate green as above. Commit/push/draft PR next. Primary must inspect exact paid invoice line evidence, no explicit current-plan choice, grants excluded, and fresh scoped current config. Stripe has no conditional compare-and-set subscription update and live-plan-change has no shared lock: a customer choice in final retrieve/write gap remains a risk. Do not call fresh reread a lock. Stop on concurrent customer events; retain private before/after receipts and immediately reconcile. Reviewer accepted this bounded operational risk with the operator safeguards above. No automatic apply loop. Email send-time state can change in provider network gap; recheck is best effort, not a cross-service transaction.

No database migration required. Production release and exact subscription update/readback/access/expiry/outbox checks remain primary-owned; passing local tests are not a production fix.

Primary later found one of eight payers has pre-existing pending invoice items; owner choice for this entry is pending. No production apply until that decision. CLI currently expects all eight; do not silently remove the entry or preserve new charges by assumption. All other cohort audit evidence remains private with primary.

First fullgate was red only due QA environment: stopped strict offline container and missing ffprobe executable bit (npm ignore-scripts had skipped declared chmod postinstall). Restored existing isolated container running state and exact package permission; five affected files then227tests passed. Final fullgate above passed after repair; no guard/assertion/preload was changed. Offline QA container is shared and remains running for coordinator lifecycle control.
