# Real-Postgres integration tests

CP-A of the data-integrity program ([`docs/plans/data-integrity-program-2026-07.md`](./plans/data-integrity-program-2026-07.md) §4).

The default unit suite (`npx vitest run`, ~65s) mocks Prisma with stubs that
**ignore the WHERE filter and never enforce a constraint**. That proves query
_shape_, never real database behavior — row locks, READ COMMITTED semantics,
unique-constraint races, and atomic conditional updates are all structurally
unproven by it.

This integration suite runs the same class of logic against a **real Postgres 16**
so those behaviors are actually exercised. It is a **separate vitest project** and
is **excluded from the default `npx vitest run`** — the unit suite is untouched and
needs no Docker.

## What it proves today (`integration/*.integration.test.ts`)

| Test | Real behavior it exercises | What the mocks miss |
|---|---|---|
| `pay-cycle-unique-race` | `PayCycle @@unique([campaignId, periodStart])` — two concurrent inserts, exactly one commits, the other raises **P2002** (the documented auto-create race). | The over-returning mock lets **both** inserts "win". |
| `pay-cycle-atomic-claim` | `updateMany({ where: { id, status: OPEN }, data: { status: CLOSED }})` — the atomic OPEN→CLOSED close-claim; exactly one writer gets `count: 1`. | The mock ignores `status` and returns `count: 1` for **both** (a phantom double-close). A non-atomic read-then-write copy double-closes even on the real DB. |
| `pay-cycle-advisory-lock` | The real `lib/pay-cycle-boundary-lock.ts` (`pg_advisory_xact_lock`) serializing two boundary writers — with the lock both increments land (start+2), without it one is lost (start+1). | A single-connection mock has no concurrency to lose. |

## Running locally (requires Docker)

```bash
npm run test:integration:pg:up      # start pgvector/pgvector:pg16 (host port 5433), wait for healthy
npm run test:integration:pg         # run the integration suite against it
npm run test:integration:pg:down    # stop + delete the volume

# …or all three in one shot:
npm run test:integration:pg:local
```

The harness builds the schema with `prisma db push` in vitest `globalSetup`
(after enabling the `vector` and `pg_trgm` extensions), then each test truncates
the tables it touches. Data lives on `tmpfs`, so every run is a clean slate.

> **Stopgap — `db push`, not `migrate deploy`:** the committed migration chain in
> `prisma/migrations` does not replay cleanly from an empty database (a known
> defect, tracked separately for a migration-chain repair). `db push` diffs the
> live DB against `schema.prisma` and applies the result directly, sidestepping
> the broken replay. Once the chain is repaired, move this bootstrap back to
> `prisma migrate deploy` so the tests exercise the real prod migration path.

### Safety rail

`integration/db.ts` **refuses to run unless `DATABASE_URL` is unmistakably a
disposable test DB** (loopback / docker-service host **and** a database name
containing `test`). This is deliberate: `.env.local` holds a real production
`DATABASE_URL`, and this suite issues `TRUNCATE ... CASCADE`. If you point it at
anything else it fails closed before touching a row.

If `DATABASE_URL` is unset it defaults to the docker-compose test DB
(`postgresql://postgres:postgres@localhost:5433/ripple_integration_test`).

## CI

`.github/workflows/test.yml` runs this as a **separate `integration` job** with a
Postgres service container, **in parallel** with the existing `test` job — so it
never slows the unit suite. The unit job is unchanged.

> Making the `integration` job a **required** merge check is a repo-admin action
> (GitHub branch protection); it is not configurable from this file.
