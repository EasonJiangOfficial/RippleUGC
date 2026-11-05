# RippleUGC Operational Runbook

Day-to-day operational procedures for running RippleUGC in production. For
deeper context see `docs/DEPLOYMENT.md` and the relevant feature docs.

---

## Migration deploy procedure

RippleUGC is deployed as two independent services that both talk to the same Supabase Postgres database:

- **Vercel** — the Next.js app (web + API routes)
- **Railway** — the BullMQ worker (`worker/index.ts`)

Either can deploy without the other, and **only the Vercel production build runs `prisma migrate deploy`**. Railway never applies migrations (see below), so a Railway worker can boot on new code before the schema it expects exists. **An expand migration (new columns or tables) must land, and be applied by a Vercel production build, before any code that reads it ships.**

### How it runs automatically

- **Vercel build (production only):** `package.json#scripts.build` runs `prisma migrate deploy && next build` when `VERCEL_ENV=production`. Preview deploys and local `npm run build` skip the migrate step (preview DBs are typically pointed at the production database; we don't want a preview build mutating production schema). If the migration fails the Vercel deploy is marked failed (red X) and the previous version stays live.
- **Railway: no migration step.** `railway.toml` carries `releaseCommand = "npx prisma migrate deploy"`, but `releaseCommand` is not a Railway config field: Railway ignores it, and the live service config shows no pre-deploy step (checked 2026-11-05). Do not rename it to `preDeployCommand`: a failing pre-deploy step would silently stall all three workers.

### Why we run migrations as a build step (not at worker boot)

A previous post-mortem proposed putting `prisma migrate deploy` in the worker startup. We rejected that approach because:

1. A bad migration would crash-loop every worker replica on boot.
2. Vercel could deploy new app code that depends on a new column while the worker (and therefore the migration) is failing — split-brain.

Running migrations as the Vercel production build step means a failed migration **blocks the Vercel deploy** before new app code goes live. It does **not** hold back Railway: the workers deploy on their own and never migrate, so ship an expand migration in its own PR first, confirm the production build applied it, then ship the code that reads it.

### Manual run (incident, hotfix, or first-time setup)

```bash
export DATABASE_URL="postgresql://...pooler.supabase.com:6543/postgres?pgbouncer=true"
export DIRECT_URL="postgresql://...pooler.supabase.com:5432/postgres"

npx prisma migrate deploy
npx prisma migrate status   # confirm "Database schema is up to date"
```

Use `DIRECT_URL` (port 5432) for migrations — the pgBouncer pooler on 6543 does not support prepared statements that Prisma's migration engine uses.

### What to do when a migration fails on deploy

1. Find the error in the Vercel production build log (the only place migrations run).
2. Fix the migration locally (`prisma/migrations/<timestamp>_<name>/migration.sql`) or write a follow-up migration that corrects the bad state.
3. Push the fix. The next deploy will retry `prisma migrate deploy` — already-applied migrations are skipped, only the new one runs.
4. **Never** edit a migration that has already been applied to production. Always write a new follow-up migration.

If you're stuck mid-deploy with a partially-applied migration, see `prisma migrate resolve --applied <name>` or `--rolled-back <name>` to reconcile the `_prisma_migrations` table by hand.

### Verifying after a deploy

- Vercel: open the production deploy log and search for `Applying migration` or `No pending migrations to apply`. Anything else means migrate didn't run.
- Railway: there is no migration step to check. Confirm the columns a new worker reads already exist (the Vercel log above, or a read-only `_prisma_migrations` query) before the worker deploy goes out.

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

---

## Wise payout rollback / emergency stop

Source: `WISE-DESIGN-SPEC.md` §5 (repo root). Every claim below is checked against
the current code and cites the file that implements (or does not yet implement) it —
see the accuracy note in step 1 before relying on this during a live incident.
Full production preflight (env parity, migration status, data anomaly scans,
phased rollout gates) lives in `docs/DEPLOYMENT.md` §10.

### 1. `wiseAllSendsEnabled` OFF first

`wiseAllSendsEnabled` (`SiteSettings`, DB column of the same name — not the
`@map`-renamed `wisePayoutsEnabled`/`wiseAutoBatchEnabled` column) is the global
Wise emergency stop, checked FRESH. Flip it OFF **before** anything else in an
incident:

```sql
UPDATE "SiteSettings" SET "wiseAllSendsEnabled" = false WHERE id = 'default';
```

Confirm it took effect:

```sql
SELECT "wiseAllSendsEnabled" FROM "SiteSettings" WHERE id = 'default';
-- expect: f
```

There is no admin UI for this yet (`docs/DEPLOYMENT.md` §10.3) — SQL/`prisma
studio` is the only path today.

**What this switch actually stops, verified against the code:**

- **Automatic batch (`lib/payout/wise-batch.ts`)** — fully covered. Checked before
  claiming each row in the loop (`:617`, halts before the next row) **and** again
  inside `sendWisePayout` via the `beforeFund` hook (`:206`,
  `beforeFund: () => getWiseAllSendsEnabled({ fresh: true })`) immediately before
  funding an already-created transfer. Flipping this OFF stops the batch within
  one row of its current position — at most one transfer may already be
  in-flight (created but not yet funded), which is left `SENT` for reconciliation
  per `haltedBeforeFund` handling, never silently retried.
- **Manual Wise Pay-Now (`app/api/brand/payments/[id]/payout/wise/route.ts`) — NOT
  YET COVERED.** Verified: this route never imports or calls
  `getWiseAllSendsEnabled`, and its `sendWisePayout(...)` call passes only
  `onTransferCreated` — no `beforeFund` hook. **Flipping `wiseAllSendsEnabled` OFF
  does not prevent a brand owner from clicking "Pay Now" and sending a transfer
  today.** Until this is wired (tracked in `docs/DEPLOYMENT.md` §10 "Known gaps"),
  the reliable way to stop a SPECIFIC brand's manual sends during an incident is
  to disconnect their Wise integration:

  ```sql
  UPDATE "PaymentIntegration" SET status = 'DISCONNECTED'
  WHERE "brandId" = '<brandId>' AND provider = 'WISE';
  ```

  This works because every SEND path (`lib/payout/wise-payouts.ts`'s
  `loadWiseIntegration`) requires `status = 'CONNECTED'` and fails closed
  otherwise (`allowDisconnectedReadOnly` is set only by the read-only
  reconciliation poll, never by a send path) — a soft-disconnect retains the
  encrypted credentials for reconciliation but blocks every new send. It also
  flips `resolvePayoutRoute` to `LEGACY_MANUAL` for that brand's next close
  (`lib/pay-cycle-service.ts:725-729`). For an incident affecting **every** brand,
  disable Wise at the DB/network layer (revoke the app's ability to reach
  `api.wise.com` / `api.sandbox.transferwise.tech`, or roll back per step 3) rather
  than relying on the global switch alone until the manual-route gate ships.

`wiseAutoBatchEnabled` (legacy DB column `wisePayoutsEnabled`) is the separate,
narrower switch — it stops only NEW automatic-batch dispatch (checked once at the
top of `runWiseBatchPayout`, `lib/payout/wise-batch.ts:549`), not an in-progress
batch and not manual sends. Flip `wiseAllSendsEnabled` for an incident; use
`wiseAutoBatchEnabled` only to pause new batches while leaving manual Pay-Now and
in-progress batches untouched.

### 2. Never flip `PAYMENT_MODE` live → sandbox with unresolved transfers

`PAYMENT_MODE` (+ the per-brand `PaymentIntegration.wiseLive` flag) decides which
Wise API base URL every send targets (`lib/payout/wise-payouts.ts:30-33`,
`lib/payout/wise-client.ts:19-21`: live only when BOTH are true). Flipping the
global env var from `live` to `sandbox` while any live transfer is
non-terminal (`SENT` without a webhook-confirmed outcome) does **not** cancel or
affect that transfer at Wise — it only changes where the app looks for its status:
the webhook/reconciliation poll would then be checking the sandbox API for a
transfer id that only exists on the live API, so the row silently stops updating
and looks stuck. Stop new sends via `wiseAllSendsEnabled` / the allowlist / a
per-brand disconnect (step 1) and keep `PAYMENT_MODE=live` until every live
transfer opened before the incident reaches a terminal state
(`CONFIRMED`/`FAILED`) or is explicitly handed to reconciliation.

### 3. Roll Vercel + Railway to the same prior SHA

Both platforms must run the **same** previous commit — a Vercel rollback without
a matching Railway rollback (or vice versa) reintroduces the Phase-1 split-brain
risk this launch's design specifically avoided (mixed `PAYMENT_MODE` semantics,
mismatched `resolvePayoutRoute` behavior between the API that closes a cycle and
the worker that pays it out). Migrations are additive/forward-only (see "Migration
deploy procedure" above) — never roll back the schema; the old code version runs
fine against the new (additive) columns since it simply doesn't read them.

1. Identify the last known-good SHA (the one before the deploy that triggered the
   incident).
2. Vercel: `vercel rollback <deployment-url-or-id>` (or redeploy that SHA from the
   dashboard).
3. Railway: redeploy the same SHA on every worker service — Railway's dashboard
   deploy history, or `railway up` from a checkout of that SHA.
4. Confirm both are live (Vercel deployment "Ready", Railway "Active") and that
   `git rev-parse HEAD` for what's actually running matches on both — check the
   Vercel deployment's commit hash and the Railway deploy's commit hash side by
   side.

### 4. Partially-paid cycle remediation

A cycle that halted mid-batch (switch flipped, balance ran out, a crash) has some
`Payment` rows `SENT`/`CONFIRMED` and others still `PENDING`/`APPROVED` — this is
the intended, safe outcome of the batch's per-row isolation
(`lib/payout/wise-batch.ts` module doc: "PER-CREATOR ISOLATION ... one creator's
failure must never abort the rest of the batch"), not corruption. To remediate:

1. **Do not re-close the cycle** — closing only runs once per cycle
   (`PayCycle.status` transitions `OPEN → CLOSED` once); a second close 400s.
2. Inspect the cycle's rows:
   ```sql
   SELECT id, "creatorId", status, "providerPayoutId", "failureReason", "sentAt", "confirmedAt"
   FROM "Payment" WHERE "payCycleId" = '<payCycleId>' ORDER BY status, "creatorId";
   ```
3. Rows still `PENDING`/`APPROVED` with `wiseEligibleAtClose = true` are
   retry-eligible once the blocking condition clears: use the cycle's **Retry
   Wise payout** action if the brand-facing UI has it wired for this cycle, or
   `POST /api/brand/pay-cycles/[id]/retry-wise-batch`
   (`app/api/brand/pay-cycles/[id]/retry-wise-batch/route.ts` — OWNER-only,
   act-as/community-guarded, gated on the durable `payoutRoute = 'WISE_BATCH'` +
   the frozen `wiseEligibleAtClose` set, issues a fresh retry jobId). **As of this
   write-up the design spec (G7) notes no UI button calls this endpoint yet** —
   confirm in the running app before telling an operator to click a button that
   may not exist; the `curl`/API call always works regardless of UI state.
4. Rows the reservation ledger already `COMMITTED` money against
   (`WiseSpendReservation` — see "Reservation accumulation" below) must not be
   double-paid by a manual Pay-Now fallback for the SAME row — the reservation
   ledger is per-brand-total, not per-row, so cross-check `providerPayoutId`
   before manually initiating a duplicate send for any row that already shows one.
5. A dedicated per-payment audit view (`/brand/payments/[paymentId]`, spec §4.3)
   **does not exist yet** — only the list page `app/brand/payments/page.tsx`.
   Until it ships, remediation is: the payments list page filtered/sorted by
   cycle, plus the SQL above, plus the `SystemAlert` rows recorded for this cycle
   (`entityType = 'payCycle'` or `'payment'`, `entityId = '<payCycleId>'` /
   `'<paymentId>'`).
6. Once every row in the cycle reaches a terminal state
   (`CONFIRMED`/`FAILED`, or `PENDING` explicitly handed to manual payout), the
   cycle's `PayCycle.status = 'PAID'` rollup is part of the deferred cursor-based
   reconciliation work (spec §3.4/Phase F) — **verified not yet implemented**: no
   code path currently sets `PayCycle.status = 'PAID'` (grep the repo for a
   `status: "PAID"` write finds none). Track completion manually via the row
   query above until that rollup ships.

---

## Incident playbooks — Wise payouts

### Batch stuck (heartbeat stale)

**Symptom**: creators report a closed cycle hasn't paid; the batch appears to have
stopped mid-run or never started.

1. Check the `wise-batch-payouts` heartbeat — written by
   `worker/index.ts` (`heartbeat("wise-batch-payouts", ...)`) on every completed
   job and every cron tick, staleness threshold **2 hours**
   (`lib/worker-heartbeat.ts` `STALE_THRESHOLDS["wise-batch-payouts"]`):
   - Admin UI: `GET /api/admin/worker-status` (`app/api/admin/worker-status/route.ts`),
     or the Admin panel's worker-status view if wired to it.
   - Direct Redis fallback (heartbeats live in a Redis hash, 48h TTL, key
     `worker:heartbeats`):
     ```bash
     redis-cli -u "$REDIS_URL" HGET worker:heartbeats wise-batch-payouts
     ```
2. **Stale heartbeat** (no run in >2h while a `wise-batch-payouts` job should be
   in flight): the worker process may be down, crash-looping, or — per
   `docs/DEPLOYMENT.md` §10.4 — no Railway service currently has the
   `housekeeping` role active in `WORKER_ROLES` (a misconfiguration that silently
   stops this queue from ever being consumed by anyone). Check:
   ```bash
   # On each Railway service:
   railway logs --service <name> | grep -E "WORKER_ROLES active|FATAL: invalid WORKER_ROLES"
   ```
   A `FATAL: invalid WORKER_ROLES` line means that service `process.exit(1)`'d at
   boot before registering anything (`lib/worker/roles.ts` fail-loud invariant) —
   fix the env var (typo) and the Railway `ON_FAILURE` restart policy will bring
   it back within its retry budget.
3. **Fresh heartbeat but the specific cycle still hasn't paid**: the job likely
   completed but sent nothing — check for a `WISE_BATCH_KILLED_BY_SWITCH` alert
   (automatic switch OFF, or the emergency stop halted mid-batch — both record an
   alert with the eligible-row count left `PENDING`) or a "top up your Wise
   balance" notification (insufficient/unknown balance — the reservation acquire
   declined, nothing was sent, `lib/payout/wise-batch.ts:590-604`). Query open
   alerts for the cycle:
   ```sql
   SELECT code, severity, message, "createdAt" FROM "SystemAlert"
   WHERE "entityType" = 'payCycle' AND "entityId" = '<payCycleId>'
   ORDER BY "createdAt" DESC;
   ```
4. **Job never enqueued at all**: check for a `PayoutDispatch` row stuck `PENDING`
   past a reasonable window (the transactional close→dispatch outbox, spec §3.2 —
   the close commits `PayCycle.status = 'CLOSED'` and a `PayoutDispatch` row in the
   SAME transaction, then a worker-side dispatcher claims it and enqueues the
   BullMQ job):
   ```sql
   SELECT * FROM "PayoutDispatch" WHERE "payCycleId" = '<payCycleId>';
   ```
   A `PENDING` row past the dispatcher's normal claim latency, or a `FAILED` row
   with `lastError` set, means the enqueue step itself failed after the close
   already committed — the API's `{closed: true, dispatchPending: true}` response
   contract (spec §3.2) is what the brand-facing UI should have shown at close
   time; re-check `attempts`/`lastError` on the row for the underlying cause
   (commonly a Redis outage at the moment of close).
5. Once the root cause is fixed, use the retry endpoint (see "Partially-paid cycle
   remediation" step 3 above) rather than re-closing the cycle.

### Reservation accumulation (fail-closed semantics + manual release)

**Background** — `WiseSpendReservation` (`lib/payout/wise-spend-reservation.ts`)
makes per-brand Wise spend all-or-nothing across processes: before sending,
`acquireBatchSpendReservation` sums every OTHER active (`PENDING`/`COMMITTED`)
reservation for the brand and only proceeds if the preflighted balance covers the
new total on top of that. After a batch sends anything, its reservation is marked
`COMMITTED` (a durable hold — `lib/payout/wise-batch.ts:646-650`); if nothing was
sent it's `RELEASED` immediately. The module doc states plainly:

> "COMMITTED holds are RELEASED by the reconciliation sweep once the underlying
> transfers CONFIRM ... that lives in the separate cursor-based reconciliation
> unit, not here."

**Verified gap**: that cursor-based reconciliation unit (spec §3.4/Phase F —
"Cursor reconciliation + PAID rollup") **does not exist in this codebase yet** — a
repo-wide search for a Wise-specific reconciliation sweep or any caller of
`releaseReservation`/`commitReservation` outside `lib/payout/wise-batch.ts` itself
turns up nothing. This means:

- Every batch that sends at least one payment leaves a `COMMITTED`
  `WiseSpendReservation` row that **nothing currently releases automatically**,
  even after the underlying transfer is confirmed by Wise.
- `COMMITTED` reservations keep counting against `reservedByOthersCents` for every
  later reservation attempt for that brand (`wise-spend-reservation.ts:89-91`), so
  the brand's *effective* available balance for future cycles shrinks with every
  batch that ever sent money — even though the real Wise balance has recovered
  (the money left, but Wise's own balance already reflects that; this ledger is
  independently tracking "money we've claimed," not "money currently in transit").
- This is a **fail-closed, not fail-open** consequence — a brand will see
  `balanceState=insufficient`/a "top up your Wise balance" notification on a
  cycle that should be payable, never an unauthorized double-spend. But left
  unaddressed it will eventually make every brand's Wise batches appear
  perpetually underfunded.

**Symptom**: a brand's Wise batch reports insufficient balance / declines to
reserve, but their real Wise account balance (checked directly in the Wise
dashboard, or via `getWiseAvailableBalance`) is clearly sufficient for the cycle.

**Diagnosis**:

```sql
SELECT id, "payCycleId", "paymentId", "amountCents", state, "createdAt"
FROM "WiseSpendReservation"
WHERE "brandId" = '<brandId>' AND state = 'COMMITTED'
ORDER BY "createdAt" ASC;
```

Sum `amountCents` across the returned rows — if that sum plus the new batch's
total exceeds the brand's real available balance as read by
`getWiseAvailableBalance`, this is the accumulation gap, not a genuine shortfall.

**Manual release procedure** (until Phase F ships — treat as a privileged,
audited operator action, not routine):

1. For **each** `COMMITTED` row, confirm the underlying spend it represents has
   actually reached a terminal, accounted-for state before releasing it — a
   `COMMITTED` reservation with `paymentId` set corresponds to one manual send;
   one with `payCycleId` set (and no `paymentId`) corresponds to a whole batch, so
   check every `Payment` in that cycle with `provider = 'WISE'`:
   ```sql
   -- For a payCycleId-scoped (batch) reservation:
   SELECT status, "providerPayoutId" FROM "Payment"
   WHERE "payCycleId" = '<payCycleId>' AND provider = 'WISE';
   -- Every row should be CONFIRMED, FAILED, or explicitly handed to manual
   -- payout (provider reverted to null by the G1 un-stamp) -- NOT still SENT
   -- with an unresolved webhook, and not still PENDING/APPROVED (unsent).
   ```
2. Only once every associated `Payment` is terminal (or was never sent), release
   the reservation:
   ```sql
   UPDATE "WiseSpendReservation"
   SET state = 'RELEASED', "releasedAt" = now()
   WHERE id = '<reservationId>' AND state = 'COMMITTED';
   ```
3. Re-run the diagnosis query — the brand's next batch/manual send should now see
   the freed balance.
4. Log the release (reservation id, brand id, cycle/payment id, verifying
   evidence) in the incident record — this is a manual substitute for an
   automated, auditable release and should be treated with the same care as any
   other money-adjacent DB write.

Do **not** build a cron/script that blindly releases every `COMMITTED` row on a
timer as a workaround — that would reopen the exact G5 partial-cycle race this
reservation ledger exists to close. Release only after confirming terminality per
row, per the procedure above, until Phase F's reconciliation-driven release ships.

### Webhook signature failures

**Symptom**: Wise redelivers the same event repeatedly (visible in the Wise
dashboard's webhook delivery log as repeated non-2xx responses), or a
`WiseKeyFetchError`-adjacent log line appears
(`[wise-webhook] handleWiseWebhookEvent failed` or a 5xx from
`POST /api/webhooks/wise`).

**How `lib/payout/wise-webhook.ts` classifies failures** (verify the route's
actual HTTP response against this table before assuming which case applies):

| Cause | Verification result | Route response | Wise behavior |
|---|---|---|---|
| Genuine bad signature (key(s) fetched fine, none verify) | `{status:"invalid"}` | 401 | Wise treats the event as rejected — **does not redeliver**. Only correct when the signature really is wrong. |
| Key fetch timeout / 429 / 5xx / malformed PEM from `wise.com/public-keys/...` | `{status:"infra_error"}` | 5xx | Wise redelivers — correct, recoverable |
| Signature genuinely valid | `{status:"valid"}` | 200 | normal processing |

1. **First check which response code was actually returned** — pull the raw
   response log or ask Wise support for the delivery log; 401 vs 5xx changes the
   diagnosis entirely (a 401 means Wise will NOT retry, so a real event may
   already be lost — treat as higher urgency).
2. **If 5xx (infra_error)**: this self-heals via the built-in TTL (6h) + one
   forced-refresh-on-failure (`FORCED_REFRESH_MIN_INTERVAL_MS`, throttled to once
   per env per 60s so a spoofed-signature flood can't storm-refetch). Confirm
   `wise.com/public-keys/notifications/{live,sandbox}` is reachable from the
   Vercel deployment region (a regional network issue, not a Wise outage, is a
   common root cause) — `curl -I https://wise.com/public-keys/notifications/live`
   from a shell with the same egress path if possible.
3. **If 401 and you believe it's a rotation, not a genuine bad signature**:
   `verifyWiseWebhook` already forces one key refresh internally before returning
   `invalid` (`tryVerifyAgainst` pass 2 in `resolveWebhookEnvironment` /
   `verifyWiseWebhook`), so a simple rotation should self-resolve within the same
   request. A persistent 401 after that means either a genuinely forged request,
   or the env-provenance lookup picked the wrong key: `resolveWebhookEnvironment`
   selects the key by the **stored** `Payment.providerEnvironment` /
   `PaymentTransaction.providerEnvironment` for the transfer id in the payload,
   falling back to trying BOTH env keys only when that lookup fails. Confirm the
   transfer id in the failing payload's `data.resource.id` matches a real `Payment`
   row and that its stored `providerEnvironment` is correct:
   ```sql
   SELECT p.id, p."providerPayoutId", p."providerEnvironment" AS payment_env,
          t."providerEnvironment" AS txn_env
   FROM "Payment" p LEFT JOIN "PaymentTransaction" t ON t."paymentId" = p.id
   WHERE p."providerPayoutId" = '<transferId from the webhook payload>';
   ```
4. To force a clean cache state while debugging locally (test/ops seam, **not**
   exported on the module's happy path — do not call this from production code):
   `__clearWiseKeyCache()` in `lib/payout/wise-webhook.ts`.
5. Confirm delivery-ID dedup is doing its job on any redelivery burst — duplicate
   `X-Delivery-Id` values for the same event should produce exactly one
   status/notification effect; check `PaymentTransaction.webhookEvents` for the
   affected payment and confirm no duplicate `deliveryId` entries with divergent
   `effects`.

### Emergency-stop procedure

Use this as the immediate first response to **any** suspected Wise money-safety
incident (unexpected duplicate sends, a compromised Wise API token, a provider-side
incident, or anything that makes you unsure Wise sends are currently safe) — it is
the fast, coarse action; targeted remediation (the playbooks above) follows once
the bleeding is stopped.

1. **Flip the global switch** (stops the automatic batch fully; stops manual sends
   only once the gap in step 1 of "Wise payout rollback" above is closed —
   **currently also disconnect every affected brand's Wise integration to be
   sure**, see below):
   ```sql
   UPDATE "SiteSettings" SET "wiseAllSendsEnabled" = false WHERE id = 'default';
   ```
2. **For guaranteed coverage of manual sends too** (until the manual route is
   gated), disconnect the affected brand(s) — or, for a platform-wide incident,
   every brand currently `CONNECTED`:
   ```sql
   -- Single brand:
   UPDATE "PaymentIntegration" SET status = 'DISCONNECTED'
   WHERE "brandId" = '<brandId>' AND provider = 'WISE';

   -- Every brand (platform-wide incident only — this is a blunt instrument):
   UPDATE "PaymentIntegration" SET status = 'DISCONNECTED'
   WHERE provider = 'WISE' AND status = 'CONNECTED';
   ```
   This preserves encrypted credentials for read-only reconciliation
   (`allowDisconnectedReadOnly`) while blocking every new send.
3. **Confirm no new transfer can be created**: watch the worker logs / `SystemAlert`
   table for `WISE_BATCH_KILLED_BY_SWITCH` entries on subsequent batch attempts —
   their presence confirms the switch is being honored for the automatic lane.
4. **Do not** flip `PAYMENT_MODE` as part of an emergency stop (see step 2 of "Wise
   payout rollback" above) — it does not stop anything and can strand
   reconciliation for transfers already in flight.
5. **Preserve evidence** before any remediation: snapshot the relevant
   `Payment`/`PaymentTransaction`/`WiseSpendReservation`/`SystemAlert` rows (export
   or `SELECT` + save, not a destructive query) for the affected brand(s)/cycle(s)
   so the post-incident review has an unmutated record.
6. Once contained, work through "Partially-paid cycle remediation" and the
   relevant playbook above (batch stuck / reservation accumulation / webhook
   signature) for the specific downstream symptoms, and only re-enable
   `wiseAllSendsEnabled` (and reconnect any disconnected brand) after the root
   cause is understood and fixed or explicitly risk-accepted with sign-off.
