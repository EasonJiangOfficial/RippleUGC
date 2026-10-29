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

## Keyless worker runtime correction (supersedes direct-only delivery assumption)

Primary verified real Scheduler-Poster roles publish,housekeeping,warmup and no Stripe secret; Inspiration-Scraper scrape,enrich does not load outbox. Adding a full Stripe key could unblock unrelated Connect funding/transfer jobs. No worker key or config was changed. Primary values-blind verified Scheduler NEXTAUTH_SECRET matches canonical web production secret, and NEXTAUTH_URL is https://www.rippleugc.com; no values or hashes persisted here.

Delivery guard now retains direct Stripe reads when key present. Keyless worker first checks existing DB eligibility, then sends a signed read-only POST to configured server origin /api/internal/legacy-resubscribe-eligibility. New lib/auth/legacy-resubscribe-request.ts HMAC domain legacy-resubscribe-eligibility-v1 binds POST, exact path, UTC epoch timestamp and raw body; constant-time signature and 300-second clock window. Only actual sealed QA guard allows HTTP loopback, production requires configured HTTPS origin. Requests bound to10seconds/no redirects/no-store. Strict route schema and2KB stream cap; auth/cookie bypass impossible; no account writes or body logs. Unauthenticated401, malformed400, transient503; successful response only eligible boolean. Exact POST-only middleware exemption delegates auth to route; route inventory classified consciously. Direct web helper cannot recursively HTTP-fallback.

Regression auth stub2failed/1passed before implementation. Focused auth/fallback/route/middleware/outbox/inventory6files56tests passed. First new fullgate detected only missing exhaustive route classification (2failures), fixed required map entry. Final sealed TSC+mandatory fullgate GREEN exit0:3577files passed/10skipped,48205tests passed/44skipped, receipt01dd9649477c; /private/tmp/legacy-remote-full-gate.log. Independent incremental review reported no blockers through primary. No source edits during final fullgate. Priorcc62a7ae74e3 receipt applies only to earlier candidate, superseded. Primary owns live endpoint probes, canonical release, both worker startup and production apply/readback. Existing PR1864 receives this incremental commit; no merge/apply by worker.

## Final owner exclusion

Owner chose "Leave that account untouched (recommended)" for the payer with pre-existing pending invoice items. Final production scope is seven accounts:3Pro/4Max. Keep the original eight-entry private audit input for provenance but the primary's reviewed private operator must HOLD the excluded entry and never call the public all-eight --apply CLI against that file. Do not clear or alter its pending charges, price or cancellation. This supersedes the pending-owner-decision statements above; no owner decision remains. Only release, live probes and exact scoped production execution/readback remain primary-owned.

Incremental app commit e315acfb01f372da514ed73357c9ddf6cbd6da76 pushed normally to PR1864; fullgate receipt01dd9649477c. This documentation-only follow-up leaves tested source unchanged.
