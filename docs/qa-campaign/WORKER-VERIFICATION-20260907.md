# Worker backlog verification — September 7, 2026

Source based on e6345c656; tests ran in the isolated sealed waveoneverify lane. No production cron was invoked, no provider spend was permitted, and no production queue or database was modified.

Fifteen historical hunt files passed56 tests, exit0, using real PostgreSQL/Redis and local provider stubs where required. The separate blackhole socket fixture passed2 tests. Some hunt cases are source assertions and are described as such, not runtime proof of the whole worker.

| Finding | Disposition / evidence |
|---|---|
| workers-crons-01 | Rotating escrow scan passes its real-database starvation regression. |
| workers-crons-02 | Editor holds are excluded from recovery and rechecked before enqueue; real-database hold case passed. |
| workers-crons-03 | Edit timeout sweep reports failure summaries and a heartbeat. |
| workers-crons-04 | Both money crons write heartbeats; the new monitor also reports absence. Their first upcoming daily slots are not simulated as production successes. |
| workers-crons-05 | Worker deployment entry point now routes through worker/start.ts; deployment-shape guard passed. |
| workers-crons-06 | Worker bootstrap pins UTC; clock guard passed. |
| workers-crons-07 | Refuted as an exclusive parent-claim requirement: parent reentry is intentional; the per-target claim is the single-winner guard. Real concurrent database claims passed. |
| workers-crons-08 | Deferred boosted charges participate in operator alerts. Source inspected in worker/index.ts; production deferred charges were not manufactured. |
| workers-crons-09 | Existing accepted-job policy, not fixed by this audit: a trusted queued ask finishes with its admitted capability. worker/inspiration-ask.ts documents this explicitly. New asks still require route entitlement; this is not proof of a fresh worker-side plan lookup. |
| workers-crons-A4 | Parsed empty/comma-only role sets are refused by the sealed QA guard. |
| workers-crons-A8 | Repeatable registration uses a cron lock and removes stale registrations only; Redis fixture passed. |
| workers-crons-B5 | Blackholed loopback Redis stops lock/deadline requests within the command budget; two actual socket tests passed. |
| workers-crons-D7 | Retention failure reports an alert rather than relying only on fresh error heartbeats. |
| workers-crons-E6 | Escrow heartbeat distinguishes a kill-switch halt from an empty successful scan. |
| workers-crons-F6 | Outbox claim age uses claim timestamp/nonce rather than enqueue age; concurrent database case passed. |
| workers-crons-G4 | Superseded no-clock premise: the owner uses a seven-day trial. Expiry notices remain correct even with unused post credits. Signup timing is a separate open repair. |
| workers-crons-H4 | Daily scrape dedup uses the durable row marker instead of retained BullMQ completed jobs; Redis case passed. |
| workers-crons-I1 | Retained failed filmstrip/transcription jobs are removed by the guarded re-enqueue helper; Redis case passed. |

Production observation remains separate: the new Vercel monitor completed its scheduled14:45UTC check and correctly returned degraded because four services were stale/absent at scan time. The overdue auto-refresh job remains under observation; passing these fixtures does not declare that production job healthy.

Evidence: `/private/tmp/ripple-worker-hunt-runtime.log` (15 files /56 tests,32.58seconds), `/private/tmp/ripple-cron-blackhole-audit.log` (1 file /2 tests,10.16seconds).
