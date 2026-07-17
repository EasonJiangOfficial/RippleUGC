# RippleUGC Operational Runbook

Day-to-day operational procedures for running RippleUGC in production. For
deeper context see `docs/DEPLOYMENT.md` and the relevant feature docs.

---

## Migration deploy procedure

RippleUGC is deployed as two independent services that both talk to the same Supabase Postgres database:

- **Vercel** — the Next.js app (web + API routes)
- **Railway** — the BullMQ worker (`worker/index.ts`)

Either can deploy without the other, so **both deploy paths run `prisma migrate deploy` independently before their respective service starts**. The command is idempotent — running it twice in close succession is safe.

### How it runs automatically

- **Vercel build (production only):** `package.json#scripts.build` runs `prisma migrate deploy && next build` when `VERCEL_ENV=production`. Preview deploys and local `npm run build` skip the migrate step (preview DBs are typically pointed at the production database; we don't want a preview build mutating production schema). If the migration fails the Vercel deploy is marked failed (red X) and the previous version stays live.
- **Railway release phase:** `railway.toml` defines a `releaseCommand = "npx prisma migrate deploy"` that runs **once per deploy, before** the worker process boots. If the migration fails, Railway halts the deploy and the previous worker version keeps running against the previous schema.

### Why we run migrations as a pre-deploy step (not at worker boot)

A previous post-mortem proposed putting `prisma migrate deploy` in the worker startup. We rejected that approach because:

1. A bad migration would crash-loop every worker replica on boot.
2. Vercel could deploy new app code that depends on a new column while the worker (and therefore the migration) is failing — split-brain.

Running migrations as a build/release step means a failed migration **blocks the deploy** before any new code starts running.

### Manual run (incident, hotfix, or first-time setup)

```bash
export DATABASE_URL="postgresql://...pooler.supabase.com:6543/postgres?pgbouncer=true"
export DIRECT_URL="postgresql://...pooler.supabase.com:5432/postgres"

npx prisma migrate deploy
npx prisma migrate status   # confirm "Database schema is up to date"
```

Use `DIRECT_URL` (port 5432) for migrations — the pgBouncer pooler on 6543 does not support prepared statements that Prisma's migration engine uses.

### What to do when a migration fails on deploy

1. Find the error in the Vercel build log or Railway release log.
2. Fix the migration locally (`prisma/migrations/<timestamp>_<name>/migration.sql`) or write a follow-up migration that corrects the bad state.
3. Push the fix. The next deploy will retry `prisma migrate deploy` — already-applied migrations are skipped, only the new one runs.
4. **Never** edit a migration that has already been applied to production. Always write a new follow-up migration.

If you're stuck mid-deploy with a partially-applied migration, see `prisma migrate resolve --applied <name>` or `--rolled-back <name>` to reconcile the `_prisma_migrations` table by hand.

### Verifying both paths after a deploy

- Vercel: open the deploy log and search for `Applying migration` or `No pending migrations to apply`. Anything else means migrate didn't run.
- Railway: open the deploy and look at the **Release** step (separate from the Build and Deploy steps) — same log lines.

---

## ASR (Groq) budget

`ASR_DAILY_MINUTES_LIMIT` controls how many minutes/day the enrich
worker will pay for ASR (Groq Whisper, `whisper-large-v3-turbo`). At
Groq's $0.04/audio-hour rate (~$0.00067/min), 1500 min/day caps daily
spend at ~$1/day. The legacy `DEEPGRAM_DAILY_MINUTES_LIMIT` name is
still honored when the new one is unset. The
2,183-video backfill takes ~24 h to drain at 500 min/day; bump
temporarily to 1500 to accelerate the backlog, then return to 500
once steady-state.

The env var is read by `lib/inspiration/asr-budget.ts`; if unset or
non-positive, the code falls back to 500 min/day. Set it on the Railway
worker service (not Vercel — the enrich worker runs on Railway). Take
effect on the next worker restart.

---

## Missing-mediaUrl backfill (post-mortem #2)

When the enrichment queue depth stays flat instead of draining, it's
usually because a chunk of rows have `mediaUrl IS NULL` and can never be
transcribed. Run the backfill to either repair the rows or mark them
`unEnrichable = true` with an auditable reason:

- Admin UI: Inspiration tab → Corpus tools → "Backfill missing mediaUrls"
  (50 rows per click, 2s pace, ~100s per run).
- CLI (one-shot, all rows):
  ```bash
  npx dotenv -e .env.local -- npx tsx scripts/backfill-missing-mediaurls.ts \
    --limit 200 --platform INSTAGRAM
  ```
- Dry-run (no DB writes):
  ```bash
  npx dotenv -e .env.local -- npx tsx scripts/backfill-missing-mediaurls.ts \
    --dry-run
  ```

The four per-row outcomes are documented at the top of
`lib/inspiration/backfill-mediaurls.ts`. The enrich workers
(`worker/popular-creator-enrich.ts`, `worker/trend-enrich.ts`) filter
`unEnrichable: false` so a marked row is never re-claimed.

---

## Wise-eligibility cutover shim — drop after full cutover (fix-round R)

The follow-up migration `20260717000000_wise_eligibility_cutover_trigger` installs a
**TEMPORARY** Postgres trigger `tmp_wise_eligibility_cutover` (function
`tmp_wise_eligibility_cutover_fn`) on `"PayCycle"`. It exists ONLY to cover the
split-deploy window where the provenance migration `20260716220000_payout_settlement_provenance`
has committed (so its one-shot `wiseEligibleAtClose` backfill ran) but the **old** Railway
worker / Vercel app is still closing pay cycles with code that does not stamp the flag. On
every transition into `CLOSED` it stamps `"wiseEligibleAtClose" = true` on that cycle's Wise
Payment rows (`"provider" = 'WISE' AND "status" IN ('PENDING','APPROVED')`), exactly mirroring
the backfill predicate. It is a no-op for new-code closes (they already stamp the frozen
eligible set inside the close tx).

**Why a separate migration (not part of `20260716220000`):** `prisma migrate deploy` runs only
PENDING migrations — editing a migration that a prior deploy already recorded as applied is a
silent no-op (it warns the file changed but never re-runs it), which would leave the trigger
uninstalled. So the trigger ships as a NEW follow-up migration; the provenance migration is left
byte-for-byte unchanged.

**Race closure (why the order matters):** the follow-up migration runs, IN ONE explicit
`BEGIN … COMMIT` transaction: (1) create the function, (2) `CREATE TRIGGER`, (3) a catch-up
`UPDATE` of all already-CLOSED cycles' Wise rows — **after** the trigger is installed. The
`CREATE TRIGGER` `SHARE ROW EXCLUSIVE` lock on `"PayCycle"` blocks concurrent closes until
COMMIT, so a cycle closed before the lock is caught by the catch-up, a cycle closing during the
migration is blocked, and a cycle closing after COMMIT is stamped by the now-live trigger — no
interval is left uncovered and there is no DROP/CREATE replay gap.

**Bounded DDL lock + on-timeout recovery:** the migration sets `SET LOCAL lock_timeout = '5s'`
before the `CREATE TRIGGER`, so the DDL cannot stall the deploy indefinitely behind a
long-running `"PayCycle"` writer. On timeout the statement errors, the whole transaction rolls
back (atomic — **no partial schema change**), and `prisma migrate deploy` fails; the previous
version stays live (Vercel red X / Railway halted release, per "Migration deploy procedure"
above).

A `lock_timeout` failure **is a failed migration**: Prisma records
`20260717000000_wise_eligibility_cutover_trigger` in `_prisma_migrations` as
started-but-not-finished, so the **next** `prisma migrate deploy` aborts with **P3009**
(`migrate found failed migrations in the target database, new migrations will not be applied`)
and will NOT retry it on its own — re-running deploy without reconciling first fails on the same
step every time. Recover in this order:

1. **Reconcile the failed row FIRST** (see "What to do when a migration fails on deploy" above
   and the `prisma migrate resolve` note there). The transaction rolled back cleanly and nothing
   was applied, so mark it rolled-back — point `DIRECT_URL`/`DATABASE_URL` at production, then:
   ```bash
   npx prisma migrate resolve --rolled-back 20260717000000_wise_eligibility_cutover_trigger
   ```
   Confirm with `npx prisma migrate status` (no failed migrations) before proceeding.
2. **Re-deploy during a quiet window** (low pay-cycle-close traffic) — or pause the Railway
   worker briefly so no cycle-close holds the conflicting lock, deploy, then resume. The
   `CREATE TRIGGER` lock is only contended by an in-flight close, so this is usually enough.
3. **If the timeout PERSISTS even in a quiet window**, do NOT edit `migration.sql` to raise the
   value — that mutates a migration Prisma has already recorded (a checksum change), which
   violates the "Never edit a migration that has already been applied" rule below. Do **NOT**
   mark the original `--rolled-back` here either: `--rolled-back` returns the migration to
   *pending*, and because `20260717000000` sorts BEFORE any replacement, the next
   `prisma migrate deploy` re-runs the ORIGINAL (still `lock_timeout = '5s'`) first — it times
   out again and never reaches the replacement, straight back to P3009. Instead, do ONE of:
   - **Replacement migration, original superseded.** Commit a **NEW follow-up migration FIRST**
     (e.g. `<new-timestamp>_wise_cutover_trigger_relock`, a strictly later timestamp) that
     re-runs the same `CREATE OR REPLACE FUNCTION` + `DROP TRIGGER IF EXISTS`/`CREATE TRIGGER` +
     `= false`-guarded catch-up `UPDATE` with a higher `SET LOCAL lock_timeout`; every statement
     is idempotent, so re-running the shim is safe. THEN mark the failed original **`--applied`**
     (it is *superseded*, not re-run — the replacement does the real work):
     ```bash
     npx prisma migrate resolve --applied 20260717000000_wise_eligibility_cutover_trigger
     ```
     THEN `prisma migrate deploy`: Prisma skips the now-applied original and reaches the
     replacement, which installs the trigger with the longer timeout. Marking the original
     `--applied` even though its DDL never ran is safe **only because** the replacement's
     idempotent statements install everything — which is why the replacement must be committed
     BEFORE you resolve + deploy (resolve→deploy with no replacement present would skip the
     original and leave the trigger uninstalled).
   - Or run that function + trigger + catch-up DDL **by hand in a maintenance window** (holding
     the lock only as long as needed), then mark the original migration **`--applied`** (because
     you completed the DDL manually — NOT `--rolled-back`, which would re-run it):
     ```bash
     npx prisma migrate resolve --applied 20260717000000_wise_eligibility_cutover_trigger
     ```

### When to drop it

Once **both** Vercel (`ripple-ugc`) and the Railway worker are confirmed running
the build that contains the new close-tx `wiseEligibleAtClose` stamp
(`lib/pay-cycle-service.ts`), the trigger is redundant. Drop it in the **first
post-cutover migration**:

```sql
-- prisma/migrations/<new-timestamp>_drop_wise_eligibility_cutover_shim/migration.sql
DROP TRIGGER IF EXISTS tmp_wise_eligibility_cutover ON "PayCycle";
DROP FUNCTION IF EXISTS tmp_wise_eligibility_cutover_fn();
```

Create it with `npx prisma migrate dev --name drop_wise_eligibility_cutover_shim`
(or hand-author the folder + `migration.sql`), then deploy via the standard
migration path above.

### Verify the shim is present before cutover, and gone after

```sql
-- Present (during the window): returns exactly one row.
SELECT tgname, tgenabled
FROM pg_trigger
WHERE tgname = 'tmp_wise_eligibility_cutover'
  AND NOT tgisinternal;

-- Function present:
SELECT proname FROM pg_proc WHERE proname = 'tmp_wise_eligibility_cutover_fn';

-- After the drop migration: BOTH queries must return zero rows.
```

Never edit the `20260716220000_payout_settlement_provenance` or
`20260717000000_wise_eligibility_cutover_trigger` migrations once either has been applied to
production — always drop the shim via a new follow-up migration (see "Never edit a migration
that has already been applied" above).
