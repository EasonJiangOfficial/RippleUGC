# Prisma migrations — 2026-07-17 baseline

This directory was **squashed to a single baseline migration** on 2026-07-17
(owner-approved). The ~207 historical migration directories (`0_init` through
`20260717000000_wise_eligibility_cutover_trigger`) were replaced by one directory,
`20260717000000_baseline`, that materializes the current `prisma/schema.prisma` from an
empty database plus every persistent database object the old chain created via raw SQL
that Prisma cannot represent in the schema.

## Why squash

The committed chain no longer replayed cleanly from an empty database (two proven
historical defects: the RLS migrations `REVOKE … FROM anon, authenticated`, roles that
exist only on Supabase; and a data backfill in `20260520_add_youtube_post_target_fields`
that references the `YOUTUBE` enum value before it is added to `Platform`). That is why
the integration harness had to bootstrap with `prisma db push` instead of
`prisma migrate deploy`. The baseline replays cleanly, so the harness is back on
`migrate deploy` (`integration/global-setup.ts`) — the same command prod runs.

## Structure of `20260717000000_baseline/migration.sql`

1. **`CREATE EXTENSION vector, pg_trgm`** — prepended, MUST precede the `vector(1536)`
   columns and the `gin_trgm_ops` indexes (repo convention:
   `20260521_inspiration_trend_corpus`, `20260527090000_alert_message_trgm`).
2. **Schema body** — verbatim output of
   `prisma migrate diff --from-empty --to-schema-datamodel prisma/schema.prisma --script`
   (all tables, columns, enums, standard indexes, FKs). This includes the three
   `gin_trgm_ops`/array GIN indexes (`SystemAlert_message_trgm_idx`,
   `CommunityOpportunity_niches_gin`, `CommunityOpportunity_title_trgm`), which are now
   declared in `schema.prisma` as `@@index(..., type: Gin)` so the diff emits them and
   `migrate diff --from-migrations` shows **no drift** (non-partial GIN is introspectable
   by Prisma; if these were raw-SQL-only they would show as spurious `DropIndex` and would
   be dropped by the next `prisma migrate dev`).
3. **"Non-schema-representable objects carried from the pre-2026-07-17 chain"** — appended.
   Prisma's diff/introspection is blind to these, so they must be reproduced by hand and
   they do **not** cause `migrate diff --from-migrations` drift:
   - **Partial unique indexes** (WHERE predicate): `Campaign_userId_name_active_key`,
     `EditBreak_one_open_per_post`, `Portfolio_userId_listed_unique`,
     `Payment_payCycleId_creatorId_key`, `ReferralWithdrawal_one_in_flight_per_user_idx`,
     `ScheduledPost_campaignId_scheduledAt_vaGrid_active_key`, `User_one_platform_org_key`.
   - **Expression index**: `PublicCreator_platform_lower_username_idx` (`lower(username)`).
   - **Partial GIN**: `Portfolio_marketplaceTags_gin_idx` (WHERE `marketplaceListed`).
   - **ivfflat (pgvector) indexes** — GUARDED and **deferred on empty tables** by design:
     older pgvector (Supabase) errors creating an ivfflat index on a 0-row table, so the
     DO-block skips creation when the source table is empty. On any fresh database these are
     SKIPPED and must be (re)created by the worker/operator once the corpus grows.
   - **Scalar-list NOT NULL**: `CommunityOpportunity.niches SET NOT NULL` (Prisma is blind
     to NOT NULL on array columns and emits the column nullable).
   - **CHECK constraints**: `RoadmapStep_day_window_valid`, `CreatorTodo_date_window_valid`,
     `SelfTodo_date_window_valid`, `WeeklyGoal_week_window_valid`,
     `CommunityOpportunity_slots_positive`, `CommunityOpportunity_niches_card`.
   - **Trigger + function**: the temporary Wise-eligibility cutover shim
     `tmp_wise_eligibility_cutover` / `tmp_wise_eligibility_cutover_fn` (see docs/RUNBOOK.md
     — drop it post-cutover AND delete this carried block).
   - **Row-Level Security**: a role-safe consolidation of the four `enable_rls_*` migrations
     (ENABLE ROW LEVEL SECURITY on every public table; the `REVOKE … FROM anon,
     authenticated` are guarded on role existence so the migration also replays on a plain
     Postgres that lacks the Supabase roles).

## PROD RESOLVE IS MANDATORY BEFORE THIS BRANCH MERGES

Production Vercel builds run `prisma migrate deploy` (`package.json#scripts.build`). The
existing prod database already has all ~207 old migrations applied, so `migrate deploy`
would see `20260717000000_baseline` as pending and try to re-create existing tables →
**collision**. Before this branch merges, run against production (direct URL):

```bash
npx prisma migrate resolve --applied 20260717000000_baseline
```

This marks the baseline already-applied in `_prisma_migrations` without executing it, so
the next `migrate deploy` is a no-op. Verified locally (docker pgvector/pgvector:pg16)
against **both** possible prod states:

- `_prisma_migrations` holding all 207 old names → `migrate deploy` before resolve fails
  with **P3018** (`type "UserRole" already exists`); after resolve → no-op.
- `_prisma_migrations` absent (pure `db push` prod) → `migrate deploy` before resolve fails
  with **P3005** (`database schema is not empty`); after resolve → no-op.

Both states are safe under the **same** sequence, so the exact prod history need not be
known: **run `migrate resolve --applied 20260717000000_baseline` first, then deploy.**

## Regenerating the baseline (if schema.prisma changes before merge)

```bash
# 1. schema body (no DB needed)
npx prisma migrate diff --from-empty --to-schema-datamodel prisma/schema.prisma --script > body.sql
# 2. prepend the two CREATE EXTENSION lines, 3. re-append the carried section, verify:
#    - migrate deploy on a fresh docker DB is clean,
#    - migrate diff --from-migrations --to-schema shows no drift,
#    - catalog queries confirm every carried object exists (RLS on all tables, etc.).
```
