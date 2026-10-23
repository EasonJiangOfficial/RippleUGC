# Disabled schedule dispatcher — September 7

This slice adds a callable dispatcher, **not a publishing cutover**. No route, enqueue, approval, mutation or worker imports it. Both `SWELLO_SCHEDULE_DISPATCH_ENABLED=true` and a nonempty server `SWELLO_API_KEY` are required before even reading/claiming an operation. Nothing enabled these settings in production.

## Contract

One invocation considers one committed SCHEDULE operation for an explicit owner. It verifies the persisted body hash, one exact mapped account, stable client reference, and the documented two-hour minimum / 120-day maximum lead. It refuses forced submissions, Facebook crosspost and Facebook targets. The existing journal rechecks creator, campaign, account and mapping ownership/readiness under locks. An optional expected version/hash/action comparison after the locked re-read prevents claiming a preflight snapshot that lost its CAS.

The journal stores its generated client reference alongside requestBody. Wire content is a deterministic copy of that persisted body plus the persisted reference. A conflicting embedded reference is refused. Caption whitespace, media URL, target, key and reference are never refreshed or rebuilt from current post data on retry. Full wire validation still belongs to the existing client; this slice adds no new provider field names.

The claim commits before HTTP. Lead time and immutable binding are checked again after the lock wait. The existing client sends one POST with a ten-second timeout. Only its validated one-target response, matching account/platform/requested time and any echoed reference, with a scheduled/queued status, becomes RECEIPT_PENDING. This is observed acceptance awaiting independent readback, not posted status. Partial, malformed, conflicting or failed responses remain UNKNOWN. Every HTTP error, including 400/409/423/429, remains UNKNOWN here; no generic 4xx authorizes a refund. Local client validation errors after a claim also remain UNKNOWN rather than creating a fresh intent.

Receipt writes retain the journal attempt-token guard. Persistence failure after remote success propagates; it does not fabricate success. An expired claim becomes UNKNOWN and never automatically gets another POST, even if the crash happened before the first HTTP call. No ledger, post status, media, metrics, earnings, refunds, Sheets or PFM writes exist in this dispatcher.

## Activation still blocked by local integration as well as wire evidence

The low-level journal can currently prepare intents without an atomic source-readiness/debit proof. Therefore **the new flag must stay off; the presence of an INTENT is not financial or final-video authorization**. Before attaching any production caller, the next integration must machine-bind an authorized source revision and complete operation set to the successful debit/claim transaction, reconcile User → Campaign → Post → mapping/child → credit lock order, and select transport without Sheets/PFM fallback. This dispatcher alone is deliberately not that authority. Missing capabilities, mutation/readback and Facebook schemas remain listed in [remaining cutover work](SWELLO-REMAINING-CUTOVER.md).

## Evidence

- Dedicated QA file `__tests__/qa/swello/dispatcher.db.test.ts`: **22 cases passed**, actual disposable PostgreSQL and the actual Swello HTTP client with a synthetic fetch boundary. Exact localhost `ripplev2_qa_waveoneverify` guard; unique fixture owner/campaign/mapping/account/post IDs, scoped teardown. A unique temporary PostgreSQL trigger rejects only the fixture receipt update to prove actual commit failure after provider acceptance; removed in `finally`. No production/provider requests.
- Cases include two workers/one POST, independent User lock acquisition during HTTP (no outer transaction), immutable body/key/reference, missing key/flag, all relevant HTTP errors including429 with no repeat POST, mismatched account/platform/time/status, crash before HTTP, lost response, receipt-persistence crash, expired lease, foreign owner/account rebind/revocation, two-hour refusal, and version/hash/action CAS.
- Unit suite covers zero database work when disabled/unconfigured, unsupported/malformed bindings, timestamp bounds, lost CAS, lead consumed by lock wait, changed body, reference mismatch, minimal receipt fields and persistence failure propagation. Adjacent client/policy suites also run.
- Private execution receipts: `/private/tmp/ripple-swello-dispatch-db-final.log`, `/private/tmp/ripple-swello-dispatch-unit.log`, `/private/tmp/ripple-swello-dispatch-tsc.log`. Parent owns the serialized full gate and release; scoped tests are not deployment proof.
