# Deferred out of the V2 launch deploy

One thing lives here, and it is owed.

## `drop-warmup-tables.sql` — the warmup teardown

**Status: neutered in the chain, owed as a follow-up PR.**

`prisma/migrations/20260808170000_delete_in_app_warmup_product/` and
`prisma/migrations/20260826120000_drop_in_app_warmup_product/` are both
`SELECT 1;` no-ops. Their headers carry the reasoning; the short version is
that `prisma migrate deploy` runs BEFORE the new code is live on both Vercel
and Railway, and `origin/main`'s Prisma client still SELECTs
`ScheduledPost.recordWarmup`, `ScheduledPost.warmupScheduled` and
`ConnectedAccount.autoWarmup` on every read — publish worker included. Running
the drops on the launch push stops publishing for the length of the build.

The four tables are empty in production. This is a timing problem, not a data
one.

### When to land it

After V2 is live on `main`, promoted, and verified — a day is plenty, there is
no cost to waiting. At that point no deployed code references any of it.

### How to land it

Prisma will write the migration for you, because the deferral is exactly the
drift between the live database and `schema.prisma`:

```bash
npx prisma migrate dev --name drop_warmup_tables_after_v2_live --create-only
```

Check the generated SQL against `docs/deferred/drop-warmup-tables.sql` — it
should be the same four `DROP TABLE`, one `DROP TYPE` and three `DROP COLUMN`,
plus the FK drops. Then add the new directory name to the pending list in
`prisma/__tests__/deploy-runbook-migration-drift.test.ts`, remove the
`-- deferred warmup teardown` block from `KNOWN_BENIGN_DIFF_LINES` in
`integration/migration-chain-replay.integration.test.ts`, and open the PR.

That last step is the point: once the drop lands, the replay test goes back to
demanding ZERO drift, so the exception cannot quietly outlive the thing it was
covering.

### September 7 readiness update

The pre-launch source warning above is historical. Exact deployed PR1626 source
no longer reads the retired schema; fresh production counts and flags are zero.
See [the current readiness report](WARMUP-READINESS-2026-09-07.md) and the guarded
[prepared SQL artifact](warmup-cleanup-reviewed.sql). Local replay passed. Backup
availability remains unverified, so this is **not ready for production apply**.
Neither SQL artifact is in the automatic migration chain.
