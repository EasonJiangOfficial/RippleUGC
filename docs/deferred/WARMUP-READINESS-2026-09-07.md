# Deferred warmup cleanup readiness — September 7, 2026

Prepared only. No production cleanup, migration application, or historical
migration edits were performed. The new artifact is
`docs/deferred/warmup-cleanup-reviewed.sql`, deliberately outside
`prisma/migrations` so a normal build/deploy cannot apply it.

## Verified production and source

Source pinned to `8c6d4cc0e3e91a7ed6ffe99843597674ce901460` (PR1626).
Parent release receipt confirms that exact SHA on canonical web aliases (READY)
and both Railway workers (SUCCESS, actually Started at13:41:59 and13:41:49 UTC).
The receipt is private `/private/tmp/ripple-1626-production-proof.json`.

Read-only Supabase queries targeted RippleUGC project
`tsvfsdtcvxfwqqogjtab`:

| Observation | UTC time | Result |
| --- | --- | --- |
| WarmupEntitlement / WarmupTask / VaWarmupTask / VaTrendAlert counts | 13:43:57.396672 | 0 / 0 / 0 / 0 |
| autoWarmup / recordWarmup / warmupScheduled true counts | 13:44:57.503547 | 0 / 0 / 0 |
| Unresolved migrations (unfinished and not rolled back) | 13:48:40.430534 | 0 |

The exact deployed schema has no models/columns for these retired resources.
Search of production app/lib/worker/scripts source found no live Prisma/raw-SQL
reader or writer for them. Remaining non-comment matches are a stale campaign
client type, a review-harness fixture, and translation keys; these do not query
retired database fields. Comments preserve tombstone context. The worker role
label `warmup` is not evidence of a surviving reader for the retired schema.

These are point-in-time findings, not guarantees about a later deployment or
newly inserted rows. Re-check them at the actual cleanup boundary.

## Prepared artifact and local proof

The new SQL drops exactly four retired tables, one enum, and three columns.
Outbound FKs disappear with their tables. There is no CASCADE: unknown incoming
dependencies abort and roll back the entire transaction. It leaves VaAssignment,
VaProfile, EngagementSession, EngagementAction and account credential columns
intact. It does not delete media, publish jobs, or partner warmup fulfilment.

The SQL requires an explicit reviewed-deployment session marker, takes table
locks before checking emptiness and flags, uses a2-second lock timeout and
15-second statement timeout, and keeps checks and drops in one transaction.
The marker is an operator acknowledgement, not authentication or backup proof.
It is not an instruction to apply this file now.

Fresh local migration replay: all153 repository migration directories applied
successfully to owned Docker `ripple-facebook-test-db`, loopback port5435,
database `ripple_warmup_cleanup_test`. Then
`scripts/test-deferred-warmup-cleanup.py` passed:

- Missing review marker refuses without dropping tables.
- A nonempty retired table refuses, preserving all four tables.
- Each of the three active flags refuses independently.
- An unexpected inbound dependency stops the drop and rolls back earlier drops.
- Empty/inactive cleanup succeeds; repeating it succeeds.
- Unrelated tables and live account/post fixture rows survive.

The harness uses only that exact owned local container/database, never env
production credentials. It expects a fresh migrated database and intentionally
refuses to run if its four starting tables are absent. Syntax check passed.
Private logs: `/private/tmp/warmup-cleanup-fresh-migrate.log` and
`/private/tmp/warmup-cleanup-replay.log`. No full suite was run.

## Remaining apply blockers

**Backup availability is not verified.** The current process and authorized root
environment have no Supabase management access token; the installed Supabase MCP
has no backup-list tool. A working SQL connection does not prove that a usable
backup or point-in-time recovery window exists. Verify the target project's
actual backup entry and restore window through the Dashboard or an authorized
Management API read before any destructive apply. Supabase documents the
[backup inventory endpoint](https://supabase.com/docs/guides/platform/backups).
Do not infer availability from subscription tier or a general platform promise.

Before promotion into a separately reviewed migration: verify that backup,
refresh deployment/aggregate counts, obtain scoped apply review, and re-run local
replay against the then-current chain. Update `docs/V2-DEPLOY-RUNBOOK.md` and
`prisma/__tests__/deploy-runbook-migration-drift.test.ts` together; remove ONLY the
deferred warmup entries from `KNOWN_BENIGN_DIFF_LINES` in
`integration/migration-chain-replay.integration.test.ts` once the actual new
migration is included. Preserve unrelated drift exceptions. Historical
`20260808170000_delete_in_app_warmup_product` and
`20260826120000_drop_in_app_warmup_product` remain untouched no-ops.
