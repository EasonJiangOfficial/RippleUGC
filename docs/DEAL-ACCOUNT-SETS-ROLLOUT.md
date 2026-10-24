# Deal account sets: staged rollout

Phase 1 is migration `20261022180000_deal_account_sets`. It adds folder
provenance/backfill, a campaign index and campaign/folder uniqueness. It **keeps**
`DriveWatchFolder_campaignId_key` deliberately. Prisma's new schema expresses
the eventual multi-folder shape; this temporary extra database index is expected.
Old clients can continue their campaignId upserts while new web/workers roll.
The database atomically refuses a second folder; the API/OAuth callback explains
that rollout is still pending without changing existing credentials or settings.
Do not run `prisma db push` or a generated drift repair to remove this index.

Deploy phase 1, then record the exact serving web SHA and both worker release
SHAs. Drain all earlier worker processes and earlier web deployments/requests,
including OAuth callbacks. Wait at least 300 seconds after observing the canonical
new web release. Verify all processes are new, no old deployment still serves,
no publishing work is in flight for the campaigns to consolidate, and re-read
migration status and database catalog. Do not globally pause unrelated queues.

Phase 2 is a **separate reviewed release**. Its candidate can be prepared locally,
but no push or preview/production build may run until that evidence is available,
because builds can apply migrations. The candidate includes migration `20261023180000_enable_deal_account_sets` with:

```sql
DROP INDEX "DriveWatchFolder_campaignId_key";
```

Ship it using normal `prisma migrate deploy` so its checksum, start and finish
are recorded in `_prisma_migrations`; never use `migrate resolve --applied` to
pretend this SQL ran. No new schema edit is needed. Before apply, assert the
legacy index exists and is unique on campaignId, the new campaign/folder unique
index exists, phase 1 has a successful ledger entry, zero unresolved migration
entries, and the exact phase 1 deployment/admission-fence/drain receipt is still valid.
Run these operator prechecks before `migrate deploy` starts the enabling entry;
a global unfinished-ledger check inside its SQL would reject its own started row.
After apply, verify the old index absent, both new indexes present, phase 2's
ledger entry successful and no unresolved migration entries. Only then allow
second-folder creation. Before Higgsfield consolidation, also verify the final
daily-row locking/provenance code is serving on the web and both workers. Require
a fresh read-only runtime check of exact deployment IDs/commits, all canonical
aliases, the active fence hash, the boundary setting and complete classified
deployment inventory (including a freshly read, noncached delta). Both workers
must be healthy sole deployments with no pending or old active replicas. The
full fence and boundary must have drained for at least 300 seconds. A receipt
expires within 60 seconds and is rechecked after the locked database snapshot
comparison, before the first write; elapsed time alone is insufficient.

The first release contains no phase 2 migration, so its build cannot prematurely
drop the index. A pending OAuth callback completed during phase 1 gets a safe
refusal for a second folder and can retry after phase 2; an existing-folder
reconnect continues working. Once two folders share a campaign, rolling back to
old application code is unsafe: reverse consolidation under its guards before a
rollback, or fix forward. Before any consolidation, capture fresh full dependency,
queue and job snapshots and retain schedules, targets, provider IDs, cursor and
folder/account routing. Data movement has separate authorization and verification.
