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

The **TEMPORARY** Postgres trigger `tmp_wise_eligibility_cutover` (function
`tmp_wise_eligibility_cutover_fn`) on `"PayCycle"` is now carried in the
**2026-07-17 baseline** (`prisma/migrations/20260717000000_baseline`, in the
"Non-schema-representable objects carried from the pre-2026-07-17 chain" section —
see `prisma/migrations/README.md`). It was originally shipped by the squashed
migration `20260717000000_wise_eligibility_cutover_trigger`. On every transition into
`CLOSED` it stamps `"wiseEligibleAtClose" = true` on that cycle's Wise Payment rows
(`"provider" = 'WISE' AND "status" IN ('PENDING','APPROVED')`, guarded on
`"wiseEligibleAtClose" = false`). It is a no-op for new-code closes (they already stamp
the frozen eligible set inside the close tx).

**Existing production** already has the trigger installed (the original standalone
migration was applied before the baseline squash), and the baseline is marked
already-applied there via the prod-resolve step (`prisma/migrations/README.md`), so the
trigger is untouched. A **fresh** database built from the baseline gets the trigger from
the carried DDL. NOTE: unlike the original standalone migration, the baseline carries
ONLY the persistent function + trigger — the one-shot catch-up backfill `UPDATE`, the
`BEGIN … COMMIT` wrapper and the `SET LOCAL lock_timeout = '5s'` were data/session
concerns that are no-ops on an empty database and are deliberately omitted. There is no
`lock_timeout`/P3009 recovery to run for a fresh apply (an empty `"PayCycle"` has no
concurrent writer to contend the `CREATE TRIGGER` lock).

### When to drop it

Once **both** Vercel (`ripple-ugc`) and the Railway worker are confirmed running
the build that contains the new close-tx `wiseEligibleAtClose` stamp
(`lib/pay-cycle-service.ts`), the trigger is redundant. Drop it in a
post-cutover migration:

```sql
-- prisma/migrations/<new-timestamp>_drop_wise_eligibility_cutover_shim/migration.sql
DROP TRIGGER IF EXISTS tmp_wise_eligibility_cutover ON "PayCycle";
DROP FUNCTION IF EXISTS tmp_wise_eligibility_cutover_fn();
```

Create it with `npx prisma migrate dev --name drop_wise_eligibility_cutover_shim`
(or hand-author the folder + `migration.sql`), then deploy via the standard
migration path above. Also delete the carried trigger + function block from the
baseline's non-representable section so a future fresh DB does not re-create the shim.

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

Never edit the `20260717000000_baseline` migration once it has been applied to
production — always drop the shim via a new follow-up migration (see "Never edit a migration
that has already been applied" above).
