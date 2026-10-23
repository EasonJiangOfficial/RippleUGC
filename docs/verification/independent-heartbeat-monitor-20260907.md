# Independent heartbeat monitor

Base: `75fafe1d3fbabe0bde5b4625da2aa3fdfc2abb42`. Local implementation; deployment remains the release integrator's job.

The heartbeat evaluator previously registered only for `housekeeping`, on Scheduler. Inspiration now also registers the same fifteen-minute evaluator under `enrich`, with a separate lock identity. Either process can detect stale or absent services while the other process is stopped. Both use the same existing incident fingerprints. The aggregate absent-service incident now resolves when the complete expected roster is present.

Each evaluator records its own completion or error heartbeat, with a 45-minute stale threshold. It does not publish a successful heartbeat at startup or while its scan is pending. A quiet completed scan is healthy monitoring; finding a failed service does not mean the monitor failed. This does not prove that the alert persistence pipeline accepted every write: `recordAlert` deliberately swallows persistence errors, and its existing synthetic health signal remains necessary.

Redis heartbeat commands now have a five-second command timeout. Retry limits alone did not bound a live TCP socket that never answered.

## Verification

- Timeout option regression failed before the change.
- Six focused suites: 62 tests passed, including monitor role selection, pending/quiet/error scans, absence and recovery, existing heartbeat calculations, role ownership and cron nesting.
- Existing worker registration wiring: 13 tests passed.
- New source registration guard: one test passed. Total focused checks: eight suites, 76 tests passed.
- TypeScript: exit 0 with a 12 GB Node heap. The default 4 GB run exhausted its heap; the larger run found one test-only Redis constructor type mismatch, which was corrected before the clean final run.
- Disposable real Redis at localhost:6396, separate Node Scheduler processes: the first writer exited with an aged snapshot; the live Inspiration evaluator recorded the Scheduler monitor outage, then resolved it after a new Scheduler process wrote fresh heartbeats. One test passed. Threshold age was simulated rather than waiting 46 minutes. Alert persistence was mocked; the heartbeat store and separate processes were real. No production process, database or Redis data was touched.
- Real local TCP blackhole: the pre-fix client was still pending at 7.5 seconds and only that disposable child was terminated; the fixed client rejected at 5,033 ms. Receipt: `/private/tmp/ripple-heartbeat-blackhole-receipt.json`.

## Remaining coverage, explicitly not completed by this patch

The census in `worker-cron-census-20260907.json` describes AST registrations at the pinned base: 56 cron sites in `worker/index.ts`, 29 with direct heartbeat writes, 27 without direct writes, and two hourly sites that delegate without a direct lock call. This is not a claim that 27 jobs have no writer: called helpers can write their own heartbeat. Names and line numbers are diagnostic evidence, not a runtime registry.

The full job/writer registry still needs each delegate, no-work return and internally caught error mapped. `safeWithCronLock` distinguishes callback execution (`ran`) from a skipped lock; it does not distinguish lock contention from Redis acquisition failure. A resolved callback can contain a caught business error. This patch intentionally does not label every resolved callback successful or refresh a completion heartbeat for a skipped tick.

Both workers still share Redis and the database. If both processes stop, neither evaluates staleness. The existing Vercel `/api/admin/worker-status` route independently reads heartbeat state but requires an admin session and does not schedule evaluation. The repository has no Vercel cron configuration or scheduled GitHub monitor workflow. A separately authenticated Vercel scheduled evaluator is a viable follow-on, but its cadence, credentials and deployment need to be configured and tested before claiming both-worker outage coverage.

Storage health also remains open. Capacity currently sums recorded object bytes from the database; that is not proof that current S3 credentials can read or write. A bounded read-only object probe can use the existing `buildS3ClientConfig` contract, but a canary object and permission scope must be selected before its result can distinguish a missing object from unavailable storage. No new storage request or write was made here.
