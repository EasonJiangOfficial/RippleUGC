# Cron registry, storage read health, and independent observer

This follows the independently hosted worker heartbeat monitor in `cfabeb6f9`. This follow-on is not a production activation receipt.

## Behavior

- The registry covers 59 job identities across 56 worker entrypoint scheduling sites plus the enrichment orphan sweep. Two sites have separate Scheduler/Inspiration identities. Every active registration must supply its registered name and exact cadence.
- Attempt, lock contention, lock error, body start, callback return and thrown error are distinct observations. A returned callback is not evidence that business work succeeded. Losing replicas cannot refresh completion. Same-millisecond failures remain failures until strictly later recovery evidence.
- Fire-and-forget refresh delegates acquire their primary observation lock synchronously before yielding. Their outer callback returning cannot claim that their pending work finished.
- Accepted registrations survive temporary Redis outages in a finite retry queue. A single unref'ed 60-second retry timer preserves the original registration time and creates no execution events. Observation hashes expire after 14 days, including hashes initialized by reads. Deliberately disabled publishing jobs have an explicit disabled observation.
- Storage health uses only a bounded database SELECT and S3 HEAD for a retained sample. It validates credentials/configuration, object existence and recorded byte length. A missing sample or unavailable database is unknown; a 404 gets a fresh row check to distinguish retention races. No uploads, downloads, keys or account data enter alert context.
- The exact GET `/api/cron/worker-observer` route is independent of sessions and workers. It requires a constant-time checked `CRON_SECRET` bearer token, owns a separate lock, has a bounded deadline and returns no secrets. Missing auth fails closed. Contention does not claim a healthy scan.
- Proposed Vercel production cadence is every 15 minutes. Alerts use existing fingerprinted `recordAlert` persistence; this code sends no email or Discord message. Existing digest behavior is unchanged.

## Verification

Focused tests cover real middleware routing/auth, lock instrumentation, delegated registration inventory, storage failures/retention races, observer failure/unknown responses and existing route inventories. Final affected batch: 11 files, 47 tests passed. Earlier expanded adjacent batches passed 123 tests and 64 tests respectively. These are scoped batches, not a full release gate.

The original registration outage regression failed before the retry fix and passed afterward: Redis rejection at startup, recovery without restart, original timestamp retained, zero callback executions, and no remaining retry timer after success. Source-level delegate tests and the delayed lock-body runtime test protect against premature completion.

Disposable loopback Redis proofs passed four cases across the heartbeat and observation suites. They exercised actual lock contenders and monotone writes, a stopped Scheduler observed by a separate Inspiration process, and both worker processes stopped while the actual session-free observer route detected their stale heartbeats. Database alert persistence and storage probes were mocked in the process-blackout proof; Redis, process boundaries, route and lock were real. No production processes were stopped.

Read-only production storage probes used the actual helper with freshly verified service configuration: Scheduler returned `ok/readable` at 2026-09-07T14:01:33.674Z in 1863 ms; Inspiration returned `ok/readable` at 14:01:45.873Z in 1753 ms. Both HEAD lengths matched database metadata. There were no production database writes or uploaded objects. Private environment snapshots were deleted afterward. Vercel storage credentials remain unverified until the deployed observer runs.

## Integration and activation

The separately delivered Swello cron adds `swello-account-sync`, schedule `*/5 * * * *`, housekeeping role, 900000 ms maximum gap. Integration must add this entry and update the inventory expectation to **60 identities / 57 worker entrypoint sites** before combining that registration with this strict wrapper.

The target Vercel team was verified as Pro; production `CRON_SECRET` was absent when checked. The root release owner must set that secret securely, integrate the reviewed route/config, pass the combined gate, deploy, and verify an actual scheduled invocation before calling independent observation live. Production scheduling and secret activation were not performed by this change. A Vercel outage remains outside this observer's coverage; external provider-wide monitoring is a separate boundary.
