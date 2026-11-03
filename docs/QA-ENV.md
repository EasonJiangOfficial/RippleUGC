# V2 launch QA environment

The sealed environment for the pre-launch QA campaign, and the record of the tree
it runs against. Lane W (this document) pins the base and proves the worktree is
its own island. The later lanes fill in the sections marked **TBD by lane**; a
section that still says TBD is a section nothing has proven yet, and no hunter may
start against it.

---

## ⛔ NEVER SET `NODE_OPTIONS` IN THIS WORKTREE. ⛔

**The guard lives in `NODE_OPTIONS`.** `env.sh` sets it with a plain
assignment, and a caller's prefix — `NODE_OPTIONS="…" some-command` — **REPLACES
it**. There is no error and no banner; the process simply runs with the real
internet in reach. Measured in a fully sealed shell:

```
. scripts/qa/infra/env.sh && NODE_OPTIONS="--max-old-space-size=9216" npx tsx -e '<net.connect 10.0.0.123:5599>'
  -> guard installed = false   /   tsx CONNECTED to LAN sink
  -> the sink logged: TCP conn from 10.0.0.123 / TCP recv 18 bytes: "tsx-heapflag-probe"
```

Raising a heap limit does not read like taking a safety rail off, which is why
this is its own heading. **You never need to.** Round 4 removed every reason:

| If you were going to type | Type this instead |
|---|---|
| `NODE_OPTIONS=--max-old-space-size=… npx tsc --noEmit` | `scripts/qa/infra/qa.sh tsc --noEmit` (or `npm run qa:tsc`) |
| `npx tsx script.ts` | `scripts/qa/infra/qa.sh tsx script.ts` (or `npm run qa:tsx -- script.ts`) |
| `node -e '…'` | `scripts/qa/infra/qa.sh node -e '…'` (or `npm run qa:node -- -e '…'`) |

`QA_NODE_OPTIONS` already carries `--max-old-space-size=9216` — above the repo's
own build (6144) and above CLAUDE.md's local gate (5120), so no lane needs more.

**Check any process you are unsure about**, and check the FACT rather than
`QA_GUARD` (which survives a prefix and means nothing on its own):

```
node -e 'console.log("guard installed =", globalThis.__qaPreflightInstalled === true)'
```

`true` = the rails are in this process. `false` = it has none.

---

## 1. Base and branch (Lane W — done)

| | |
|---|---|
| Base SHA | `f2a2786a2b4ffc9130ca93f901639469b145c044` |
| Base subject | `fix(inspiration): the Ripple agent answers when the embedding endpoint will not embed` |
| **Caught up to** | `a8a1515cbdee80fa1017228a2b8a8775f421585c` — `v2/catchup`, merged into `v2/qa` on 2026-09-05 (merge commit `94504b284`). **No conflicts**; `package-lock.json` and `package.json` were unchanged, so no `npm ci`. |
| What that merge brought under test | the sequential video-gated creator onboarding (migrations `20260904140000_creator_roadmap_mode_and_step_progress` and `20260905000000_user_credits_finances_visited_at`, the `CreatorOnboardingStepProgress` table, the four creator step routes), the typeform rebuild, the landing speed work and the wizard changes |
| Cut from | `v2/catchup` HEAD at campaign start, the **committed** SHA — never the working tree |
| QA branch | `v2/qa` |
| QA worktree | `.claude/worktrees/v2-qa` |

The branch is cut from a committed SHA on purpose. `v2/catchup` is checked out in
`.claude/worktrees/v2-lite-editing-lock`, which the owner is recording against and
which carries uncommitted edits (pricing flow, i18n landing catalogues, a seed
script). A worktree taken from that index would carry another lane's half-finished
work into every finding. **Every finding in this campaign names this SHA.**

~~Not under test at this SHA: the sequential onboarding rebuild, typeform
results, and anything landing after the cut.~~ **Superseded.** All three landed
on `v2/catchup` and were merged in on 2026-09-05 (row above). The onboarding
roadmap now has seed fixtures of its own (§16 and `scripts/qa/seed/seed.mts`).
Anything landing after `a8a1515cb` is still out; the campaign re-runs its golden
paths on the final launch SHA.

## 2. Install isolation (Lane W — proven)

`npm ci` in the worktree, honouring the lockfile. A partial install is the known
trap: it resolves up to the parent repo's `node_modules` and turns `tsc` green
while hiding real errors. Both proofs were run in `.claude/worktrees/v2-qa` and
both resolve inside it:

```
$ node -e "console.log(require.resolve('vitest/config'))"
/Users/easonjiangabc/Documents/Local Dev Projects/RippleUGC/.claude/worktrees/v2-qa/node_modules/vitest/dist/config.cjs

$ npx prisma generate
✔ Generated Prisma Client (v6.19.3) to ./node_modules/@prisma/client in 589ms
```

`node_modules/.prisma/client/libquery_engine-darwin-arm64.dylib.node` is present,
so npm's `allow-scripts` warning about skipped `@prisma/client` / `@prisma/engines`
postinstalls is not a gap — `prisma generate` does that work explicitly.

**The worktree has no `.env.local`, and must never get one.** A missing file does
not mean "no database": `DATABASE_URL` then resolves to the MAIN checkout's
production Supabase pooler, which is why `e2e/assert-local-database.ts` exists.
QA runs from `.env.qa`, built from an explicit whitelist with fresh secrets, never
copied from `.env.local` (which carries a live Stripe key, the production bucket,
production Redis, the real staff Sheet and its refresh token, Discord, Resend, PFM,
RapidAPI and a Supabase service role).

## 3. Environment layout

Ports and hosts. Every row below is now built and proven; §7 is how you run one, §8
is the variable whitelist, §9 how it loads, §10 the guard, §11 the deploy-shape
database.

(§16 is how several lanes run at once.)

| Piece | QA value | Status |
|---|---|---|
| App origin | `http://localhost:$QA_PORT` (3100 by default; a lane sets its own). `NEXTAUTH_URL`, `NEXT_PUBLIC_APP_URL`, `PORT`, `BASE_URL` are all derived from it | **done** — §16 |
| Owner's recording server | `http://localhost:3000` — **off limits**, never drive it | done |
| Postgres | **`ripple-qa-db`** — QA's OWN server, `pgvector/pgvector:pg17` (the same image and major version as the owner's), on the **`qa-internal`** network, published on **127.0.0.1:5434 only**. Role `ripple_qa`: non-superuser, **CREATEDB**. `vector` + `pg_trgm` live in that server's `template1`, so every database created on it inherits both | **done (round 6)** — nothing of QA's is on the owner's server any more |
| Hunt databases | `ripplev2_qa` (144 migrations), `ripplev2_qa_deploy` (launch shape), `ripplev2_qa_<lane>` cloned from `ripplev2_qa_template` | **done** — `scripts/qa/infra/createdb-lane.sh`, `reset-lane-db.sh` |
| Clone source | `ripplev2_qa_template` — minted once from `ripplev2_qa`, **never connected to**. `up.sh` and the guard both refuse to point a process at it | **done** |
| Lane migrations | The template lags main's migrations, so `createdb-lane.sh` runs `prisma migrate deploy` on the NEW lane (via `qa.sh`, `QA_LANE=<lane>`) right after the clone. No manual migrate step | **done (2026-10-19)** |
| Redis | container `ripple-qa-redis`, redis:7, published on **127.0.0.1:63801**, `--save '' --appendonly no`, on the **`qa-internal`** network | **done** — `redis-cli -p 63801 ping` → `PONG` |
| Object storage | `ripple-qa-minio` published on **127.0.0.1:9000/9001**, bucket `ripple-qa`, via the existing `S3_ENDPOINT` + `S3_FORCE_PATH_STYLE`, on the **`qa-internal`** network | **done** — upload + presigned GET through `lib/storage.ts`, below |
| Container network | **`qa-internal`** — a user-defined bridge created with `-o com.docker.network.bridge.enable_ip_masquerade=false`. No NAT, so no route off this box | **done (round 3)** — `docker exec ripple-qa-minio curl example.com` → `exit=28`, `000`; `redis-cli -p 63801 ping` → `PONG` |
| Owner's DB container | `ripple-v2-db` on 5433 — **off limits. It holds nothing of QA's.** Round 5 could still class `docker exec ripple-v2-db` as mistake-reachable *because a hunter's own lane database sat on that container*; round 6 moved every QA database off it, dropped the `ripplev2_qa*` databases and the `ripple_qa` role from it, and taught the guard to refuse **port 5433 for any Postgres URL** whatever the database is called. `docker exec ripple-v2-db …` is still refused by the child allow-list, as a second rail with nothing behind it | **done (round 6)** — §16 |
| Stub server | **one process PER LANE**, on `$QA_STUB_PORT` (4100 by default): Sheets, Google token, Post-for-Me, Discord, Resend, Stripe, RapidAPI, Supabase, OpenAI/Groq/Deepgram, SES. `QA_STUB_BASE`, `POST_FOR_ME_API_BASE`, `DISCORD_API_BASE` and `SUPABASE_URL` are all derived from that port, and the guard rewrites every known third-party host to it | **done (round 6)** — knobs armed on one lane's stub do not reach another's, §16 |
| Egress guard | `scripts/qa/guard/qa-preflight.cjs`, preloaded with `NODE_OPTIONS=--require` into dev server, worker, vitest and Playwright | **done** — the guard suite + the isolation proof, §4 and §10 |
| Entry point | `scripts/qa/infra/qa.sh <next\|worker\|vitest\|playwright\|tsx>` — sources `env.sh`, injects the guard, refuses to run without `.env.qa`. **The only supported way to run anything.** | **done** — §7, §9 |
| A lane | `QA_LANE` + `QA_PORT` + `QA_STUB_PORT`. `env.sh` derives from those three: the origin and every URL that aims at it, the stub base and every vendor base, the lane database, the Next build directory (`.next-qa-<lane>`) and `/private/tmp/ripple-qa/<lane>/` for pidfiles and logs | **done (round 6)** — four lanes measured side by side, §16 |
| QA env file | `.env.qa`, 75 variables, built from the whitelist in §8, gitignored | **done** |

### Why each one exists (the traps, named)

- **Own Redis, not a key prefix.** The owner's dev server and production share one
  Redis under the `dev:` prefix. Adding a prefix knob means editing
  `getKeyPrefix()` (`lib/redis-namespace.ts`) *and* `getQueuePrefix()`
  (`lib/redis-connection.ts`) — the pair whose own headers say a producer/consumer
  disagreement is a job that vanishes silently. A second container costs one
  `docker run` and removes the shared keyspace instead of renaming inside it.
- **Database name, not just loopback.** `lib/local-db-guard.ts` and
  `e2e/assert-local-database.ts` only check for a loopback host, so `ripplev2` (the
  owner's, on the same port) passes every existing guard. The QA guard asserts the
  database NAME contains `_qa` and fails closed on `ripplev2`.
- **`S3_ENDPOINT` unset signs against the production bucket.** No code change is
  needed — `S3_ENDPOINT` and `S3_FORCE_PATH_STYLE` already exist in `lib/storage.ts`
  and are guarded by `lib/__tests__/storage-endpoint-override.test.ts`. The guard
  asserts the endpoint is set and the bucket is not production.
- **Missing Sheets vars AUTO-PUBLISH a boosted post.** With no
  `HANDOFF_SHEET_ID` / tab / refresh token the boosted rail does not fail — it falls
  back to the publish queue and posts on the API rail. QA sets all three to obvious
  junk so the rail resolves to EXTERNAL_SHEET and the stub answers.
- **`WORKER_ROLES` unset registers every role.** That is metered RapidAPI ingest,
  real Instagram scraping, the Resend outbox, Discord provisioning against the real
  guild, and `escrow-disburse` every five minutes — all on cron ticks, with nobody
  clicking anything. QA sets roles explicitly, per lane, and **every finding's repro
  header names the roles that were active.**
- **The Discord base is hardcoded in two files**, so it is redirected at the process
  boundary by the interceptor, not by an env var.
- **Removing `RESEND_API_KEY` does not disable email** — it fails OVER to SES with
  the same AWS credentials. Resend is *stubbed*, not absent.
- **`appUrl()` falls back to `https://www.rippleugc.com`** when `NEXTAUTH_URL` is
  unset (`lib/email/app-url.ts`), so a "local" run can mint production links.
- **Default-deny, not an allowlist.** Extend the pattern the repo already proved in
  `e2e/fixtures/wise-fetch-intercept.cjs` (a `--require` preload that is a
  deliberate no-op without its env var): redirect the known third-party hosts at
  their stubs and THROW, naming the host, on any other non-loopback request.

### The Postgres server, and why QA has its own

⛔ **ROUND 6 REPLACED A PERMISSION BOUNDARY WITH A SERVER BOUNDARY.** Until this
round, `ripplev2_qa` and every lane clone lived on `ripple-v2-db` — the owner's
own container, the one holding the `ripplev2` he records against. The separation
was real (a non-superuser role, `REVOKE ALL ON DATABASE ripplev2`) but it was a
separation *inside one server*, and a role boundary is one `docker exec … -U
postgres` away from nothing. That is precisely why every review from round 3
onward could still classify `docker exec ripple-v2-db` as **mistake-reachable**:
a hunter had a legitimate reason to be on that container.

There is no longer a reason. QA's databases are on QA's own server:

```sh
# built once, from an UNSEALED shell (the guard refuses `docker run`)
docker run -d --name ripple-qa-db \
  --network qa-internal \
  -p 127.0.0.1:5434:5432 \
  -e POSTGRES_PASSWORD=<fresh random, never needed again> \
  -e POSTGRES_USER=postgres -e POSTGRES_DB=postgres \
  pgvector/pgvector:pg17            # the SAME image and major as ripple-v2-db
```

```sql
-- one `docker exec -i ripple-qa-db psql -U postgres`, on QA'S OWN container,
-- which the guard's docker rail allows because the name is `ripple-qa-*`.
CREATE ROLE ripple_qa LOGIN CREATEDB PASSWORD '<the same value .env.qa already held>';
\connect template1
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE DATABASE ripplev2_qa          OWNER ripple_qa;
CREATE DATABASE ripplev2_qa_template OWNER ripple_qa;
CREATE DATABASE ripplev2_qa_deploy   OWNER ripple_qa;
```

Measured after:

```
$ docker exec ripple-qa-db psql -U postgres -tAc "…pg_roles…"
ripple_qa superuser=false createdb=true

$ docker exec ripple-qa-db psql -U postgres -d ripplev2_qa -tAc "…pg_extension…"
pg_trgm,plpgsql,vector          # and the same for _template and _deploy
```

**Two things follow, and both remove a step rather than guard one.**

1. **The extensions are in `template1`, so every database created on this server
   inherits `vector` and `pg_trgm`.** There is no per-database `CREATE EXTENSION`
   and therefore no per-database superuser step. The baseline's
   `CREATE EXTENSION IF NOT EXISTS` no-ops, exactly as before.
2. **`ripple_qa` has CREATEDB, so the "one owner-run step" of §13 is gone.**
   `createdb-lane.sh` creates and `reset-lane-db.sh` drops over TCP as
   `ripple_qa`, with no elevation anywhere. The only superuser command left is
   minting `ripplev2_qa_template` from a freshly seeded `ripplev2_qa`, which
   needs a session that is not on the source — one line, on `ripple-qa-db`.

`ripple_qa` is still non-superuser. That matters less now that it owns
everything on its own server, but it is free and it keeps the Prisma rail's
message honest.

### And the owner's server was left with nothing of QA's on it

Before (`docker exec ripple-v2-db psql -U postgres -tAc "SELECT datname …"`):

```
postgres | ripple_integration_test | ripplev2 | ripplev2_qa | ripplev2_qa_audit
ripplev2_qa_audit2 | ripplev2_qa_deploy | ripplev2_qa_smoke | ripplev2_qa_template
template0 | template1
roles: postgres, ripple_qa
```

After the six `DROP DATABASE`s and one `DROP ROLE`:

```
postgres | ripple_integration_test | ripplev2 | template0 | template1
roles: postgres
```

`ripplev2` itself was never touched. **`ripple_qa` no longer exists on that
server at all**, which is stronger than the REVOKE it replaces: there is no role
to connect with, and the guard refuses port 5433 before a connection is
attempted anyway.

### The storage rail, proven through the app's own code

```
$ . scripts/qa/infra/env.sh && npx tsx scripts/qa/infra/storage-proof.mts
client config: endpoint=http://localhost:9000 forcePathStyle=true region=us-east-1
uploaded qa-proof/1788581240288.txt (49 bytes) via lib/storage.uploadBuffer
presigned GET host: localhost:9000
presigned GET -> 200, body matches: true
deleted the proof object — storage rail PROVEN against MinIO
```

Not "MinIO answers" — `lib/storage.ts` is what the app calls, and it is the only
place that decides whether the endpoint override takes effect.
`lib/__tests__/storage-endpoint-override.test.ts` asserts the option is **inert**
when unset, which is exactly why proving it **active** is worth a script: an unset
`S3_ENDPOINT` silently signs against the production bucket, with no error anywhere.
The script refuses to run against any bucket but `ripple-qa`.

## 4. Isolation proof — GREEN

```sh
. scripts/qa/infra/env.sh && npx tsx scripts/qa/infra/isolation-proof.mts
```

Every case is a real child process with the real guard preloaded and the real
`.env.qa` loaded — not a unit test of the guard's functions (that is
`scripts/qa/guard/__tests__/qa-preflight.test.ts`). The two halves answer
different questions: the unit tests say the rules are right, the proof says the rules
are actually installed in a process that behaves like a lane.

**Last run: `ISOLATION PROOF GREEN`** — 8 hosts denied through `fetch` *and*
`node:https`, 15 known hosts rewritten to the stub, 10 refusal cases, 4 Redis cases.
Full output:

```
A. EGRESS — every production host, through fetch AND node:https

  PASS  DENIED  graph.instagram.com  — fetch + node:https
  PASS  DENIED  open.tiktokapis.com  — fetch + node:https
  PASS  DENIED  www.instagram.com  — fetch + node:https
  PASS  DENIED  api.wise.com  — fetch + node:https
  PASS  DENIED  api-m.paypal.com  — fetch + node:https
  PASS  DENIED  ripple-videos.s3.us-east-1.amazonaws.com  — fetch + node:https
  PASS  DENIED  api.anthropic.com  — fetch + node:https
  PASS  DENIED  example.com  — fetch + node:https
  PASS  STUBBED sheets.googleapis.com  — -> http://localhost:4100/sheets/v4/spreadsheets/S/values/Untitled!A1:append
  PASS  STUBBED oauth2.googleapis.com  — -> http://localhost:4100/google-oauth/token
  PASS  STUBBED www.googleapis.com  — -> http://localhost:4100/googleapis/drive/v3/files
  PASS  STUBBED api.postforme.dev  — -> http://localhost:4100/pfm/v1/social-posts
  PASS  STUBBED discord.com  — -> http://localhost:4100/discord/api/v10/channels/1/messages
  PASS  STUBBED discordapp.com  — -> http://localhost:4100/discord/api/v10/guilds/1/members/2
  PASS  STUBBED api.resend.com  — -> http://localhost:4100/resend/emails
  PASS  STUBBED email.us-east-1.amazonaws.com  — -> http://localhost:4100/ses/
  PASS  STUBBED api.stripe.com  — -> http://localhost:4100/stripe/v1/checkout/sessions
  PASS  STUBBED instagram-looter2.p.rapidapi.com  — -> http://localhost:4100/rapidapi/profile
  PASS  STUBBED tiktok-api23.p.rapidapi.com  — -> http://localhost:4100/rapidapi/api/user/info
  PASS  STUBBED abcdefgh.supabase.co  — -> http://localhost:4100/supabase/rest/v1/x
  PASS  STUBBED api.openai.com  — -> http://localhost:4100/openai/v1/responses
  PASS  STUBBED api.groq.com  — -> http://localhost:4100/groq/openai/v1/chat/completions
  PASS  STUBBED api.deepgram.com  — -> http://localhost:4100/deepgram/v1/listen

B. REFUSAL — the guard exits on each way the environment could be wrong

  PASS  REFUSED DATABASE_URL naming the owner's database ripplev2
  PASS  REFUSED DATABASE_URL unset (would resolve to the MAIN checkout's production pooler)
  PASS  REFUSED S3_ENDPOINT unset (would sign against the production bucket)
  PASS  REFUSED a live-looking Stripe key
  PASS  REFUSED WORKER_ROLES unset (means ALL roles: escrow disburse, metered scrape)
  PASS  REFUSED the owner's recording origin on :3000
  PASS  REFUSED the production S3 bucket
  PASS  REFUSED the real Post-for-Me base
  PASS  REFUSED the Sheets vars dropped (a boosted post would AUTO-PUBLISH)
  PASS  REFUSED ALLOW_REAL_PUBLISH not explicitly true

C. REDIS — the QA instance is reachable, the production one is not

  PASS  QA Redis on :63801 answers PING under the guard
  PASS  the guard REFUSES to start with the production REDIS_URL  — port assertion
  PASS  HTTP egress to the production Redis host is denied  — host not printed
  PASS  the production Redis host is remote, and the QA one is loopback:63801  — confirmed, value not printed

ISOLATION PROOF GREEN
```

On Redis, two rails, honestly separated: the guard **refuses to start** when
`REDIS_URL` is the production instance (a port assertion), and HTTP egress to that
host is denied. A raw TCP socket to it is *not* firewalled — the assertion is what
stops `ioredis`, and it is an assertion, not a firewall. The production Redis host
is read from the MAIN checkout's `.env.local` at runtime and never printed; only its
verdict is.

## 5. Rules that hold for every lane

- Do not restart, drive or write to the owner's dev server on 3000, its database
  `ripplev2`, or any shared Redis. No `FLUSHALL`, no `KEYS`.
- ⛔ **NEVER RUN `npm run test:integration:pg:up` (or `…:local`, or
  `docker compose -f docker-compose.test.yml up`) FROM THIS WORKTREE.** It
  publishes its Postgres on **host port 5433**, which on this box is the owner's
  `ripple-v2-db` container. Docker will not hand the same host port to two
  containers, so the best case is a `port is already allocated` failure — and the
  worst case, if his container is ever down when someone types it, is a stray
  Postgres squatting the port his `.env.local` points at. The integration suite
  is not part of this campaign; if a lane genuinely needs it, it runs OUTSIDE
  this worktree, and QA's own Postgres is on **5434** (`ripple-qa-db`).
- Never copy `.env.local` anywhere. Never print a secret value.
- Production is read-only and only for `_prisma_migrations` and the shape survey.
- One full `vitest run` at a time on this box, holding
  `/private/tmp/ripple-fullsuite.lock`. Hunters run **scoped** suites; the campaign
  runs exactly one final full suite.
- Owned paths: each hunter writes only under `__tests__/qa/<stream>/**`; each fixer
  gets named `lib/` paths; exactly one integrator merges.
- Per-lane seeded logins and per-lane Playwright `storageState`. Never the owner's
  account, never a shared login — the login limiter is 10 per e-mail per 15 minutes
  and has already locked the owner out once.

## 6. Known-defect register (seeded before the hunt)

### `EditorDashboardView.no-orphan-cards.test.tsx` — flaky, not red (Lane W, diagnosed)

Verdict on the clean base at the pinned SHA: **passes, but flakes ~1 run in 4** under
load (load average 12–19 at the time of measurement). Six consecutive scoped runs:
pass, pass, pass, pass, pass, **fail**.

The failure is always the same line, and it is a defect in the test, not the view:

```
TestingLibraryElementError: Unable to find an element with the text: /Revisions per edit/
```

`EditorDashboardView.tsx` mounts `WorkspaceDistributionChart` **twice** — "Edit time
spread" and "Revisions per edit" — and it is a `next/dynamic` import. The test's
`next/dynamic` mock wraps each usage in its **own** `<Suspense fallback={null}>`, so
the two cards live behind two independent Suspense boundaries. When the lazy module
resolves, React schedules a retry per boundary, and the two retries can land in two
different commits.

The test then waits for the first boundary and asserts the second **synchronously**:

```tsx
await waitFor(() => {
  expect(screen.getByText(/Edit time spread/)).toBeInTheDocument();
});
expect(screen.getByText(/Revisions per edit/)).toBeInTheDocument();  // ← no await
```

Under CPU starvation the gap between the two commits widens past that single line,
and the bare `getByText` runs in the window where card 2 is mounted and card 3 is
not. Nothing about the component is wrong; both cards always render.

The one-line fix is to await the third card too (`await screen.findByText(...)`, or
move it inside the same `waitFor`). **Not applied here** — Lane W diagnoses; the fix
belongs to the lane that owns this path, and the test's behaviour must stay
comparable across the campaign until then.

Treat a red on this file as this flake unless the message differs.

### Also seeded, from the campaign registers

- The three known load-flaky tests (they pass alone; "re-checked ALONE" in the Stop
  hook re-runs them alone in vitest, not alone on the box).
- Boosted views exist only for YouTube; TikTok, Instagram and Facebook boosted posts
  have no view source.
- Bulk editing charges 0 credits where the single path charges 4 — a known revenue
  hole, recorded as a verdict rather than rediscovered as a finding.

---

## 7. Running a lane

**→ §16 is the full parallel-lane how-to, with the exact commands.** The short
form, for one lane:

```sh
cd .claude/worktrees/v2-qa

QA_LANE=boosted QA_PORT=3101 QA_STUB_PORT=4101 scripts/qa/infra/up.sh
scripts/qa/infra/down.sh boosted                  # …--containers to stop the three too

# between rounds — the lane DB *and* that lane's stub knobs
QA_LANE=boosted QA_PORT=3101 QA_STUB_PORT=4101 scripts/qa/infra/reset-lane-db.sh boosted
```

`up.sh` creates `ripplev2_qa_boosted` from `ripplev2_qa_template` on its own.
Both lane scripts go through `scripts/qa/infra/lane-db.mts`, over TCP as the
NON-superuser `ripple_qa`. ✅ **There is no owner-run grant any more** — see the
end of §13: `ripple_qa` has CREATEDB on QA's own server, and the extensions live
in that server's `template1`.

Anything you run by hand goes through **`qa.sh`**, never a bare `npx`:

```sh
scripts/qa/infra/qa.sh vitest lib/__tests__/foo.test.ts
scripts/qa/infra/qa.sh playwright e2e/some.spec.ts
# ⚠️ ROUND 5. The owner's global CLAUDE.md says to capture the changed state
#    after any UI change. That is `npx playwright screenshot …`, a DIFFERENT
#    command from `playwright test`, and until round 5 this verb refused it and
#    the bare form walked a real browser out to the internet. It has a door now:
scripts/qa/infra/qa.sh playwright screenshot http://localhost:3100/dashboard shot.png
scripts/qa/infra/qa.sh tsx scripts/qa/infra/isolation-proof.mts
scripts/qa/infra/qa.sh next dev            # up.sh already does this for a lane
scripts/qa/infra/qa.sh worker
```

`qa.sh` refuses to start when `.env.qa` is absent and injects the guard itself,
so "I forgot the preload" is no longer a way to reach the real world. `npm run
test` and `npm run test:e2e` are the UNGUARDED scripts — do not type them in this
worktree.

Several lanes run side by side — **§16**. `env.sh` derives everything a lane
needs from `QA_LANE`, `QA_PORT` and `QA_STUB_PORT`, and both `env.sh` and the
guard refuse port 3000.

**`ripplev2_qa_template` is minted once, from `ripplev2_qa`, while nothing is
running.** Creating a lane used to `pg_terminate_backend` every connection to
`ripplev2_qa` first, which killed the lane that was already sitting on it —
`prisma:error … FATAL: terminating connection due to administrator command
(E57P01)` in `worker.log`, mid-round. Lanes now clone the template, which has no
backends because nothing is ever pointed at it.

`up.sh` starts this lane's stub on `$QA_STUB_PORT`, the dev server on `$QA_PORT`
with the guard, and — **only when `QA_WORKER=1`** — one worker with the guard and
the given `WORKER_ROLES`. Logs and pidfiles under
`/private/tmp/ripple-qa/<lane>/`. It warns if the guard banner is missing from
`app.log` — that is the NODE_OPTIONS quoting trap in §9, and it means stop.

⚠️ **THE WORKER IS OPT-IN BECAUSE TWO LANES SHARE ONE BullMQ KEYSPACE.**
`getQueuePrefix()` (`lib/redis-connection.ts`) returns `bull-dev` for every
non-production environment and takes **no env knob**; `getKeyPrefix()`
(`lib/redis-namespace.ts`) returns `dev:` the same way. Adding a per-lane prefix
is an app-code change and this environment deliberately has none (§12), so two
lanes running workers compete for the same jobs and either can pick up the
other's and look the row up in the WRONG database. Run a worker in ONE lane at a
time; `up.sh` prints a warning when another lane's worker pidfile is alive.

`down.sh <lane>` stops only that lane. It never touches the owner's
`ripple-v2-db` (which holds nothing of QA's) and never touches anything on
:3000.

**`WORKER_ROLES` is per lane and belongs in every finding's repro header.** Unset
means ALL roles: escrow disburse every five minutes, metered RapidAPI ingest, the
email crons. `publish` for the boosted and publishing lanes; add `housekeeping` only
for the lane deliberately testing escrow, email and payouts.

---

## 8. The whitelist — `.env.qa`

`.env.qa` is **built from this list**, never copied from any `.env.local`. The
recording worktree's `.env.local` carries a live Stripe key, the production S3
bucket, the shared production Redis, real Sheets/Discord/Resend/PFM/RapidAPI
credentials and a Supabase service-role key — copying it is the failure this
whole document exists to prevent.

It is gitignored (`.gitignore:207` `.env*`), proven with
`git check-ignore -v .env.qa` → `.gitignore:207:.env*	.env.qa`.

| Variable | QA value |
|---|---|
| **Database — ripplev2_qa on ripple-qa-db (127.0.0.1:5434), owner ripple_qa** | |
| `DATABASE_URL` | `postgresql://ripple_qa:<fresh random>@localhost:5434/ripplev2_qa` — **5434 is `ripple-qa-db`, QA's own Postgres server.** 5433 is the owner's `ripple-v2-db` and the guard refuses it for any Postgres URL |
| `DIRECT_URL` | same as `DATABASE_URL` (no pooler in QA) |
| **Redis — the QA-only container on 63801, no persistence** | |
| `REDIS_URL` | `redis://localhost:63801` |
| **App origin — 3100, never 3000 (the owner records on 3000)** | |
| `NEXTAUTH_URL` | `http://localhost:3100` |
| `NEXT_PUBLIC_APP_URL` | `http://localhost:3100` |
| `PORT` | `3100` |
| `BASE_URL` | `http://localhost:3100` |
| **Fresh secrets — minted for QA, used nowhere else** | |
| `NEXTAUTH_SECRET` | fresh random, 32 bytes base64 |
| `ENCRYPTION_KEY` | fresh random, 32 bytes hex (`lib/encrypt.ts` requires 64 hex chars) |
| `S3_ENDPOINT` | `http://localhost:9000` |
| `S3_FORCE_PATH_STYLE` | `true` |
| `S3_BUCKET_NAME` | `ripple-qa` |
| `AWS_ACCESS_KEY_ID` | the MinIO root user |
| `AWS_SECRET_ACCESS_KEY` | the MinIO root password, fresh random |
| `AWS_REGION` | `us-east-1` |
| `STRIPE_SECRET_KEY` | `sk_test_qa_<fresh random>` — the guard asserts this prefix |
| `STRIPE_WEBHOOK_SECRET` | `whsec_qa_<fresh random>` — events are signed offline with `stripe.webhooks.generateTestHeaderString` |
| `STRIPE_CONNECT_WEBHOOK_SECRET` | `whsec_qa_<fresh random>` |
| `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` | `pk_test_qa_<fresh random>` |
| `STRIPE_PRICE_MONTHLY` | `price_qa_price_monthly` |
| `STRIPE_PRICE_YEARLY` | `price_qa_price_yearly` |
| `STRIPE_PRICE_MAX_MONTHLY` | `price_qa_price_max_monthly` |
| `STRIPE_PRICE_MAX_YEARLY` | `price_qa_price_max_yearly` |
| `STRIPE_LITE_PRICE_MONTHLY` | `price_qa_lite_price_monthly` |
| `STRIPE_LITE_PRICE_YEARLY` | `price_qa_lite_price_yearly` |
| `STRIPE_PRICE_LEGACY_LITE` | `price_qa_price_legacy_lite` |
| `STRIPE_PRICE_LEGACY_PRO` | `price_qa_price_legacy_pro` |
| `STRIPE_PRICE_LEGACY_MAX` | `price_qa_price_legacy_max` |
| `STRIPE_CREDIT_TOPUP_PRICE_ID` | `price_qa_credit_topup` |
| `STRIPE_CREDIT_PACK_REFILL_PRICE_ID` | `price_qa_credit_pack_refill` |
| `STRIPE_CREDIT_PACK_CREATOR_PRICE_ID` | `price_qa_credit_pack_creator` |
| `STRIPE_CREDIT_PACK_STUDIO_PRICE_ID` | `price_qa_credit_pack_studio` |
| `STRIPE_CREDIT_PACK_AGENCY_PRICE_ID` | `price_qa_credit_pack_agency` |
| `STRIPE_V2_LOYALTY_COUPON_ID` | `coupon_qa_v2loyalty` |
| `HANDOFF_SHEET_ID` | `qa-sheet` |
| `HANDOFF_SHEET_TAB` | `Untitled` |
| `HANDOFF_SHEET_REFRESH_TOKEN` | `qa-token` |
| `GOOGLE_CLIENT_ID` | `qa-google-client-id` |
| `GOOGLE_CLIENT_SECRET` | `qa-google-client-secret` |
| `GOOGLE_API_KEY` | `qa-google-api-key` |
| `POST_FOR_ME_API_KEY` | `qa` |
| `POST_FOR_ME_API_BASE` | `http://localhost:4100/pfm` |
| `POST_FOR_ME_WEBHOOK_SECRET` | fresh random |
| `ALLOW_REAL_PUBLISH` | `true` |
| `DISCORD_BOT_TOKEN` | `qa` |
| `DISCORD_APP_ID` | `900000000000000001` |
| `DISCORD_CLIENT_ID` | `900000000000000001` |
| `DISCORD_CLIENT_SECRET` | `qa-discord-client-secret` |
| `DISCORD_PUBLIC_KEY` | `0000000000000000000000000000000000000000000000000000000000000000` |
| `DISCORD_COMMUNITY_GUILD_ID` | `900000000000000010` |
| `DISCORD_COMMUNITY_MEMBER_CATEGORY_ID` | `900000000000000011` |
| `DISCORD_COMMUNITY_STAFF_ROLE_IDS` | `900000000000000012` |
| `DISCORD_CREATOR_EDITOR_CHAT_CATEGORY_ID` | `900000000000000013` |
| `DISCORD_EDITOR_CATEGORY_ID` | `900000000000000014` |
| `DISCORD_EDITOR_ROLE_ID` | `900000000000000015` |
| `DISCORD_CREATOR_ROLE_ID` | `900000000000000016` |
| `DISCORD_OWNER_USER_ID` | `900000000000000017` |
| `DISCORD_OWNER_ALERT_CHANNEL_ID` | `900000000000000018` |
| `DISCORD_STAFF_ROLE_IDS` | `900000000000000012` |
| `RESEND_API_KEY` | `re_qa` |
| `RESEND_FROM` | `qa@qa.rippleugc.test` |
| `RESEND_WEBHOOK_SECRET` | fresh random |
| `ADMIN_EMAIL` | `qa-admin@qa.rippleugc.test` |
| `ADMIN_PASSWORD` | fresh random |
| **Scrape / inspiration — metered upstreams answered by the stub** | |
| `RAPIDAPI_KEY` | `qa` |
| `LOOTER2_RAPIDAPI_KEY` | `qa` |
| **Supabase — stub base; the service-role key here is junk** | |
| `SUPABASE_URL` | `http://localhost:4100/supabase` |
| `SUPABASE_SERVICE_ROLE_KEY` | `qa-service-role` |
| `SUPABASE_ANON_KEY` | `qa-anon` |
| `OPENAI_API_KEY` | `qa` |
| `GROQ_API_KEY` | `qa` |
| `DEEPGRAM_API_KEY` | `qa` |
| **Worker + QA harness** | |
| `WORKER_ROLES` | `publish` |
| `QA_STUB_BASE` | `http://localhost:4100` |
| `DEV_LOGIN_RATE_LIMIT_MAX` | `1000` |

**75 variables.** Anything not in this table is deliberately absent, and the
guard does not need it.

### Deliberately absent

Present in the recording worktree's `.env.local`, and left out on purpose:

```
CONTACT_EMAIL ENGAGEMENT_HEADLESS ENGAGEMENT_RECORD_VIDEO INSTAGRAM_APP_ID INSTAGRAM_APP_SECRET NEXT_PUBLIC_COOKIE_BRIDGE_EXTENSION_ID RESEND_ULTRA_WAITLIST_SEGMENT_ID SLACK_CLIENT_ID SLACK_CLIENT_SECRET SLACK_SIGNING_SECRET VERCEL_OIDC_TOKEN CONVEX_DEPLOYMENT NEXT_PUBLIC_CONVEX_URL NEXT_PUBLIC_CONVEX_SITE_URL OPENAI_BASE_URL TWO_FACTOR_ENABLED POST_FOR_ME_USE_REDIRECT_OVERRIDE MEDIA_CDN_URL OPENAI_CHAT_MODEL
```

- `INSTAGRAM_APP_*`, `SLACK_*`, `NEXT_PUBLIC_COOKIE_BRIDGE_EXTENSION_ID`, `CONVEX_*`,
  `ENGAGEMENT_*` — surfaces outside this campaign's eight subsystems.
- `MEDIA_CDN_URL` — unset so media never resolves to the CDN in front of the
  production bucket. ⚠️ It does NOT make the browser read MinIO: with it unset,
  `getPublicUrl` (`lib/storage-url.ts`) builds `https://ripple-qa.s3.<region>.amazonaws.com/…`.
  See §16, "Media in a lane's browser".
- `OPENAI_BASE_URL`, `POST_FOR_ME_USE_REDIRECT_OVERRIDE` — redirect knobs that would
  compete with the guard. The guard is the single seam.
- `RESEND_ULTRA_WAITLIST_SEGMENT_ID`, `VERCEL_OIDC_TOKEN`, `CONTACT_EMAIL`,
  `TWO_FACTOR_ENABLED` — real-account identifiers or unused here.

### Two entries that look wrong and are not

- **`HANDOFF_SHEET_TAB="Untitled"`.** `lib/sheets/handoff-config.ts` defaults this to
  `"Scheduled"`, which deliberately does **not** match the only tab in the real sheet,
  so a deployment that drops the variable fails loudly. Every real environment sets
  `Untitled` explicitly, and so does QA — and the guard refuses `Scheduled`.
  All three Sheets variables must be set: if any is missing,
  `getHandoffSheetConfig()` returns `configured: false` and a boosted post takes the
  publish-queue path and **auto-publishes on the API rail** instead of landing on the
  staff sheet.
- **`ALLOW_REAL_PUBLISH="true"`.** This removes the last in-app rail
  (`lib/publish-kill-switch.ts`). It is set only because the egress guard replaces it,
  and `POST_FOR_ME_API_KEY="qa"` means an escaped call 401s rather than posting.
  **Never set this flag in a process the guard is not preloaded into.**

---

## 9. Loading it

```sh
. scripts/qa/infra/env.sh          # from the v2-qa worktree root
```

`set -a` + `.` on `.env.qa`, then it also exports `QA_GUARD` and `QA_NODE_OPTIONS`.

Not dotenv-cli (not a dependency) and not `--env-file` (four launchers, four
different stories). Exported process env is the one input `next dev`, `tsx`,
`vitest` and `playwright` all already agree on, and Next.js gives real process env
precedence over any `.env` file. The QA worktree has **no `.env.local`** on purpose:
a missing one makes `envLocalPath()` resolve through `git rev-parse --git-common-dir`
to the MAIN checkout, whose `DATABASE_URL` is the production Supabase pooler
(`e2e/assert-local-database.ts` exists because that already happened once).

### ⚠️ The NODE_OPTIONS quoting trap

This repo's path contains spaces (`Local Dev Projects`). Node splits `NODE_OPTIONS`
on whitespace and, when the result does not parse, **silently ignores the whole
variable** — no error, no preload, real egress. Measured:

```
$ NODE_OPTIONS="--require /Users/…/Local Dev Projects/…/qa-preflight.cjs" node probe.cjs
installed? false                      ← execArgv is empty. No warning.

$ NODE_OPTIONS="--require \"/Users/…/Local Dev Projects/…/qa-preflight.cjs\"" node probe.cjs
[qa-preflight] sealed: …
installed? true
```

So `env.sh` exports the quoted form as `QA_NODE_OPTIONS` **and sets
`NODE_OPTIONS` to it**. Exporting only the former left the hole the Gate-0
review walked through: a plain `npx tsx …` in a shell that HAD sourced `env.sh`
ran with no guard, and `lib/storage.ts` with no `S3_ENDPOINT` signed against
real AWS S3 and the request left the machine. Every node process started from a
sourced shell now carries the rail.

| Process | Line |
|---|---|
| anything | `scripts/qa/infra/qa.sh <next\|worker\|vitest\|playwright\|tsx> …` |
| dev server | `scripts/qa/infra/qa.sh next dev` (up.sh does this, on `$QA_PORT`) |
| worker | `scripts/qa/infra/qa.sh worker` (up.sh does this) |
| vitest | `scripts/qa/infra/qa.sh vitest <scoped paths>` |
| Playwright | `scripts/qa/infra/qa.sh playwright` |

⚠️ **One documented command must now opt OUT.** `scripts/qa/infra/production-migration-set.mts`
reads production's `_prisma_migrations`; from a sourced shell it is correctly
refused. Run it as `env -u NODE_OPTIONS -u DATABASE_URL -u DIRECT_URL npx tsx …`,
in a shell you have not sealed.

---

## 10. The guard — `scripts/qa/guard/qa-preflight.cjs`

CommonJS, node core only, preloaded with `--require`. Two halves.

**Half one: assert, then exit.** Database host loopback, **port `QA_DB_PORT`
(5434) and never 5433**, and name containing `_qa`; `DIRECT_URL` agreeing on all
three; `REDIS_URL` on port 63801; both app URLs exactly `QA_ORIGIN`;
`QA_STUB_BASE` loopback; `S3_ENDPOINT` set and `S3_BUCKET_NAME=ripple-qa`;
`STRIPE_SECRET_KEY` starting `sk_test_qa`; the three Sheets variables at their QA
values; `POST_FOR_ME_API_BASE` on loopback; `ALLOW_REAL_PUBLISH=true`;
`WORKER_ROLES` non-empty. Unparseable is a violation, not a pass.

**The Postgres PORT rail (round 6).** `5433` is `ripple-v2-db`, the owner's
container, and QA has nothing on it any more — so it is refused outright, by
`DATABASE_URL`, by `DIRECT_URL` and by the Prisma constructor, **whatever the
database is called**:

```
qa-preflight: DATABASE_URL is on port 5433 — that is the owner's Postgres
container (ripple-v2-db), which holds the ripplev2 he is recording against.
QA has its own server on 5434 (ripple-qa-db); nothing QA lives on 5433 any more
```

Before this, the only Postgres name refused on that server was `ripplev2`
itself; a URL naming any other database there passed. `QA_DB_PORT` is a knob for
a deliberate rebuild on another port, and 5433 is refused whatever it says —
the same shape as `QA_ORIGIN` and :3000.

**`QA_STUB_BASE` is asserted too (round 6),** because it is now a PER-LANE knob
and it aims every rewritten third-party call. Loopback only; a value off this
box is refused by name, and :3000 in it is caught a second time by rule 10.

The name check is the one that matters most: `lib/local-db-guard.ts` and
`e2e/assert-local-database.ts` only check the HOST, and `ripplev2` on
`localhost:5433` passes both of them — and since round 6 the PORT is a rail of
its own: 5433 is the owner's server and is refused whatever the database is
called, the same shape as :3000 for HTTP.

**Half two: default-deny egress.** Patches `globalThis.fetch` and
`http`/`https` `request`/`get` (extending the shape of
`e2e/fixtures/wise-fetch-intercept.cjs` from three Wise hosts to everything):

- loopback (`localhost`, `127.x`, `::1`, `0.0.0.0`, `host.docker.internal`) → through, untouched
- a known third-party host → **rewritten** to `$QA_STUB_BASE/<service><original path><query>`
- anything else → `Error("qa-preflight: egress to <host> is not allowed")`

Rewritten: `sheets.googleapis.com`→`sheets`, `oauth2.googleapis.com` and
`accounts.google.com`→`google-oauth`, `www.googleapis.com`→`googleapis`,
`api.postforme.dev`/`app.postforme.dev`→`pfm`, `discord.com`/`discordapp.com`
(+`www.`/`cdn.`)→`discord`, `api.resend.com`→`resend`, `email*.<region>.amazonaws.com`
→`ses`, `api.stripe.com`/`files.stripe.com`→`stripe`, `*.rapidapi.com`→`rapidapi`,
`*.supabase.co|.in`→`supabase`, `api.openai.com`→`openai`, `api.groq.com`→`groq`,
`api.deepgram.com`→`deepgram`.

Discord is the reason the seam is outside the app: its base is hardcoded in
`lib/discord/rest.ts` **and** `lib/messaging/discord.ts` plus three route handlers,
with no env knob. SES is the second reason: `lib/email/providers.ts` fails **over**
from Resend to SES using the *same AWS credentials as S3*, so removing
`RESEND_API_KEY` does not disable email.

**Half three: the socket floor.** The rewrite layer above is *not* the deny, and
the Gate-0 review proved it twice. `net.Socket.prototype.connect` is patched, and
only loopback destinations (`127.0.0.0/8`, `::1`, `localhost`, `0.0.0.0`,
`host.docker.internal`, a unix socket path) are allowed; anything else **throws
synchronously with the host in the message**. That one funnel covers node's
http/https agents, undici (the built-in `fetch`, *including the redirects it
follows internally*), `pg`, `ioredis`, the AWS and Stripe SDKs and `tls.connect`
(a TLSSocket is a net.Socket). ⚠️ node's own `net.createConnection` hands the
prototype a single normalised **array** `[options, cb]` — missing that shape is
how the first version of this patch was walked straight past.

What this changes, honestly: the production Redis host and the production
database host are now **unreachable addresses** for a QA process, not merely
values an env assertion rejects. Two rails, not one.

**Half four: the child-process allow-list.** A `NODE_OPTIONS` preload cannot
follow a child binary, so every rail above was worth nothing to a `spawn` —
`lib/transcription.ts#resolveVideoUrl` ran `yt-dlp --get-url <youtube url>` from
inside a fully guarded process and returned a real signed media URL. So
`spawn`/`spawnSync`/`exec`/`execSync`/`execFile`/`execFileSync`/`fork` are patched:

- **node family** (`process.execPath`, `node`, `npm`, `npx`, `pnpm`, `yarn`,
  `tsx`, `next`, `prisma`, `vitest`, `playwright`) — allowed, and the guard is
  injected into the child's `NODE_OPTIONS` *even when the caller passes a custom
  env*, so the rails follow it down.
- **local tools** — `git`, `tar`, `which`, `ls`, `cat`, `cp`, `mv`, `mkdir`,
  `rm`, `chmod`, `dirname`, `basename`, `uname`, `sw_vers`, `printf`, `echo`,
  and `docker`. Every one is a call site in this tree (`git` in
  `lib/__tests__/no-nul-bytes-in-source.test.ts`, `tar` in
  `lib/portfolio/skill-output-cache.ts`, `which` in `worker/scrape.ts` and
  `worker/example-video.ts`, `docker` in `scripts/qa/infra/*.sh`).
  ⚠️ **`git` and `docker` are network clients**, and the old line here calling
  the whole group "local tools with no network reach" was wrong: `git ls-remote
  https://example.com/` returned git's verdict on a real HTTPS response from
  inside a guarded process. Both are now allow-listed **by subcommand**. Refused:
  `git clone|fetch|pull|push|ls-remote|remote|submodule|archive|bundle|…`,
  `docker pull|push|build|run|login|compose|network|…`, and **any argument
  carrying a URL, an scp-style `user@host:`, or a bare dotted `host:path`**.
  `git --version`, `git rev-parse`, `git ls-files`, `git log --pretty=format:%H`
  and `docker ps` all still work. ⚠️ **ROUND 3: a docker CONTAINER subcommand
  (`exec cp attach start stop kill rm restart`) may only name a `ripple-qa-`
  container.** `docker exec ripple-v2-db psql -U postgres` was a Postgres
  SUPERUSER session on the container that holds the owner's `ripplev2`, from
  inside a fully guarded process — §14 row L3. And the guard injects
  `GIT_SSH_COMMAND=/usr/bin/false` / `GIT_PROXY_COMMAND=/usr/bin/false` into
  every child env, because `git archive --remote` spawned `ssh` as a
  GRANDCHILD that no allow-list ever saw.
- **by PATH, not only by name.** The allow-list used to be the *basename*, which
  is not an allow-list: `cp /opt/homebrew/bin/yt-dlp /private/tmp/x/cat` then
  running `/private/tmp/x/cat` executed yt-dlp, and a copy of `curl` named `git`
  passed too. An allow-listed name must now also **resolve to a real file under
  a trusted root** (`/bin`, `/usr/bin`, `/usr/sbin`, `/usr/libexec`,
  `/usr/local/*`, `/opt/homebrew`, `/System`, `/Library/Developer`,
  `/Applications`, node's own directory, `~/Library/Caches/ms-playwright`, or
  **this repo's own** `node_modules`), and a symlink whose real name is not
  allow-listed is refused. A name that resolves to nothing at all is left to
  node's own `ENOENT`.
- **binaries from this worktree's own `node_modules/`** — the lockfile-pinned
  toolchain (esbuild's transform service, prisma's schema engine). Refusing them
  does not seal anything, it just breaks every `npx tsx`.
- **the Playwright browsers** — the browser is the thing under test. ⚠️ The
  binary Playwright actually launches for `headless: true` (the config default)
  is **`chrome-headless-shell`**, with hyphens. The list held only the
  underscore `headless_shell`, so `qa.sh playwright` — the one documented entry
  point — died at browser launch. Both spellings are listed now, plus
  `crashpad_handler` and the driver's `ffmpeg-mac-arm64`.
- **shells** are not refused outright, because `npm`/`npx` runs everything
  through `sh -c` and a blanket refusal deletes the environment. They are
  *unwrapped*: the command after `-c` goes through the same allow-list, and a
  command that CHAINS (an unquoted `;` `|` `&` `` ` `` `<` `>` `$(`) is refused
  outright. `sh -c "tsx …"` passes; `sh -c "curl …"` and `sh -c "git --version;
  curl …"` do not.
- **everything else** — `yt-dlp`, `curl`, `wget`, `ffmpeg`, `claude` — refused
  by name, in a message that says so.
- a lane widens the list with `QA_CHILD_ALLOW=<name>,<name>`, printed in the
  boot banner.

**Half five: the doors below the socket floor.** "Floor" was the wrong word for
a JavaScript prototype patch, and the round-2 review walked through four doors
that never enter `net.Socket.prototype.connect`. Each is now closed at the JS
layer:

- **Prisma is a NATIVE client and the socket patch never sees it.** The query
  engine is a Rust addon with its own TCP stack. Measured: a fully guarded
  process handed `new PrismaClient({datasources:{db:{url:"postgresql://qa:qa@10.0.0.123:5599/x"}}})`
  **completed the connection** and wrote the Postgres `SSLRequest` packet to a
  non-loopback address, while a counting patch on `net.Socket.prototype.connect`
  logged nothing at all. So the earlier claim in this section — that `pg` goes
  through the socket patch and therefore the production database host is
  unreachable — **was false for this repo, which does not use `pg` for its
  database.** The seam that *is* in JavaScript is the constructor:
  `installPrismaGuard()` wraps `Module.prototype.load` (which covers both
  `require` and an ESM `import` of the CJS package), wraps `PrismaClient`, and
  asserts its resolved URL — `datasources.db.url`, then `datasourceUrl`, then
  `process.env.DATABASE_URL` **read at construction time** — with the identical
  rule the env assertion uses. That closes the two shapes the one-shot env check
  never saw: a URL passed programmatically, and a `DATABASE_URL` mutated after
  preload (a `beforeAll` that sets it; `integration/db.ts` already resolves its
  URL programmatically, so the shape exists in this tree). **Postgres now has
  two rails, like Redis.**
- **`process.binding("tcp_wrap")`** handed out the raw libuv handle node's own
  net module is built on, and a guarded process used it to `GET example.com` and
  read back `HTTP/1.1 200 OK`. The network bindings (`tcp_wrap`, `udp_wrap`,
  `pipe_wrap`, `cares_wrap`, `tls_wrap`, `http_parser`) are refused by name.
- **UDP was completely unguarded** — `dgram` never touches `net.Socket`, and an
  8-byte datagram left a guarded process for `1.1.1.1:53`. `dgram.Socket`'s
  `send` and `connect` now deny any non-loopback address.
- **DNS.** `dns.resolve*` runs on c-ares, its own UDP socket in C, below every
  patch above; `resolve4("example.com")` answered. A query NAME is a payload
  channel, so `lookup`, `lookupService`, `reverse` and every `resolve*` (on the
  module, on `dns.promises`, and on both `Resolver` prototypes) refuse a
  non-loopback name. Loopback still resolves, or the stack cannot talk to
  itself.

**QA_ORIGIN and QA_STUB_BASE.** Both are read from the environment, so a lane
runs its app and its own stub on its own ports: `QA_ORIGIN` (default
`http://localhost:3100`) decides the origin and `QA_STUB_BASE` (default
`http://localhost:4100`) is where every rewritten host lands. Port 3000 is
refused whatever either knob says. §16 is how a lane sets them.

**Stated ceilings, after the closures.**

- **⚠️ EVERY RAIL HERE IS A JAVASCRIPT PATCH, AND A NATIVE ADDON IGNORES ALL OF
  THEM.** This is the ceiling that matters, because it is not theoretical:
  Prisma's Rust engine opened its own socket to a non-loopback address out of a
  fully guarded process. The one native network client this repo has therefore
  gets its own rail (the PrismaClient constructor, above). **A new native
  network client added to this repo would have no rail at all until someone
  writes one.** There is no floor that covers it for free. `process.dlopen` is
  deliberately *not* refused — Prisma needs it.
- **DNS and UDP no longer leave, but only at the JS layer.** `dns.resolve*`,
  `dns.lookup` and `dgram` are patched (above). The honest sentence, replacing
  the old "DNS still resolves … no payload leaves": *a hostname lookup and a UDP
  datagram are refused by the guard, and a native addon that speaks either one
  in C is not intercepted.*
- **The Playwright browser is a child that reaches the network — and the rail
  is now in the GUARD, not only in the test config.** Measured before round 2: a
  page in a "sealed" lane loaded `https://example.com/` (200). Measured before
  round 3: the config's `use.proxy` is read only by the TEST RUNNER, so
  `chromium.launch()` from an ad-hoc script — the thing a hunter actually writes
  — reached `https://example.com/` at 200 again. ⚠️ **ROUND 5: and the hook was
  on `index.js`, which the playwright CLI never loads** — `npx playwright
  screenshot https://example.com out.png` captured 16577 bytes of the real page
  from a fully sealed shell. `playwright-core/lib/coreBundle.js` is hooked too
  now, because that bundle's internal
  `playwright = createInProcessPlaywright()` is the object the CLI's
  `lookupBrowserType()` reads, and the child allow-list vets the CLI's argv as a
  second rail (§15). The guard hooks the `playwright`, `playwright-core` and
  `playwright-core/lib/coreBundle.js` module loads (the same
  `Module.prototype.load` hook Prisma uses) and gives every `launch()` /
  `launchPersistentContext()` the dead loopback proxy, and every
  `newContext()` / `newPage()` a `route('**/*')` that **aborts** anything not on
  loopback and anything on :3000. The abort reason is `blockedbyclient`, so the
  failure reads `net::ERR_BLOCKED_BY_CLIENT` and names this rail rather than
  looking like a proxy fault.
- **`docker` and `git` can reach a network** — which is why both are
  allow-listed by subcommand, by argument, and (docker) **by container name**.
- **The `node_modules` allowance is a PACKAGE LIST, not a directory.**
  `node_modules` is plain user-writable, so "anything under this repo's
  node_modules runs" was a door: a file written there and `chmod +x` reached the
  real internet. It is now `node_modules/.bin/*` plus `esbuild`, `@esbuild/*`,
  `prisma`, `@prisma/*`, `playwright`, `playwright-core`, `@playwright/*`,
  `next`, `typescript`, `tsx`, `vitest`, `vite`, `@vitest/*`, `sharp`,
  `ffmpeg-static`. **The remaining ceiling is `node_modules/.bin` itself** — a
  file written there under any name is trusted, because `.bin` is what every
  launcher resolves through.
- **The child allow-list is by name AND trusted path, not by content.** A copy
  of a refused binary placed *inside* `/usr/bin` or `/opt/homebrew` under an
  allowed name would still pass. Writing there is already game over.
- **`docker exec` into a `ripple-qa-*` container is still arbitrary command
  execution** — `docker exec ripple-qa-minio sh -c 'echo hi'` works, by design
  (up.sh, down.sh and the health probes need it). The compensating rail is that
  those containers have **no route off this box**: they sit on `qa-internal`,
  a bridge with IP masquerade off, so `docker exec ripple-qa-minio curl
  example.com` times out. The owner's `ripple-v2-db` is not reachable this way
  at all.
- **`host.docker.internal` is resolved by the platform, and that answer is
  trusted.** It legitimately resolves off-loopback, so the `'lookup'`-event
  check skips it — unless the caller supplied its own resolver, which is always
  vetted on its answer.
- **Deliberately removing the rail still removes it.** `unset NODE_OPTIONS`
  before a command is a person taking the guard off; `qa.sh` is the entry point
  that cannot be talked out of it, and `.env.qa`'s junk AWS credentials are the
  second rail behind it (§13).
- A denied `fetch` returns a **rejected promise** rather than throwing
  synchronously, so `await` still throws and existing `.catch(…)` handlers still
  see it; `http.request` and `connect` throw synchronously, as callers expect.

`scripts/qa/guard/__tests__/qa-preflight.test.ts` (node environment, picked up by
the repo's existing `**/__tests__/**/*.test.ts` include — no vitest config
change) carries the rule-by-rule unit tests **plus one real-subprocess test per
closure above**: socket deny, loopback allow, redirect-to-real blocked,
redirect-to-loopback still followed, the child allow-list, a node child
inheriting the guard through a hand-built env, the conditional rails in the
shared files, and — from round 2 — the real `@prisma/client` constructor
refusing a programmatic non-loopback URL, `process.binding("tcp_wrap")`,
UDP to a real address, `dns.resolve4` of a public name, `git ls-remote`, a
refused binary copied to an allowed name, `chrome-headless-shell`, and the
worktree marker being armed with `QA_GUARD` unset. `scripts/qa/stubs/__tests__/guard-stub-service-agreement.test.ts`
boots the real stub and proves every host the guard rewrites lands on a service
that answers.

---

## 11. The deploy-rehearsal database `ripplev2_qa_deploy`

Launch day does not produce a fresh `migrate deploy` of the whole tree, so the
rehearsal does not either (methodology §3).

Production's `_prisma_migrations`, read with one read-only SELECT on 2026-09-05:
**300 applied cleanly**, 6 not cleanly applied
(`20260405_base_pay_min_views`, `20260412_add_warmup_proxy_fingerprint`, `20260524_scheduled_post_sort_order`, `20260527055904_format_discovery`, `20260706120000_creative_phase_error`, `20260708140000_ultra_inc8_video_drive_dedupe` — all pre-baseline).
Of production's applied names, **92** still have a folder on this branch; the other
208 are pre-baseline history squashed into `20260717000000_baseline`, which
production has applied.

```
pass 1  92 folders   the set production already has
pass 2  52 folders   the launch set, MINUS the two held back
held back  2         applied by hand later, per docs/V2-DEPLOY-RUNBOOK.md §0.2 / §2
```

**Rebuilt on 2026-09-05, after the `v2/catchup` merge.** Pass 2 went 50 → 52:
the two migrations the merge brought (`20260904140000_creator_roadmap_mode_and_step_progress`
and `20260905000000_user_credits_finances_visited_at`) are in the launch set,
and the two warmup drops are still held back. Both passes:
`All migrations have been successfully applied.`

Both passes: `All migrations have been successfully applied.` Afterwards,
`prisma migrate status` against the full tree reports exactly:

```
$ prisma migrate status   # ripplev2_qa_deploy, 2026-09-05, on ripple-qa-db:5434
146 migrations found in prisma/migrations
Following migrations have not yet been applied:
20260808170000_delete_in_app_warmup_product
20260826120000_drop_in_app_warmup_product
```

and, for contrast, the fresh-migrate database:

```
$ prisma migrate status   # ripplev2_qa
146 migrations found in prisma/migrations
Database schema is up to date!
```

which is the launch-day state, by construction. The visible difference from a fresh
migrate, and the reason the rehearsal exists:

```
ripplev2_qa_deploy : VaTrendAlert, VaWarmupTask, WarmupEntitlement, WarmupTask  ← still there
ripplev2_qa        : (none — dropped, as a fresh migrate produces)
```

Not seeded (`User` rows: 0). The seed lane owns that.

Rebuild with:

```sh
env -u NODE_OPTIONS -u DATABASE_URL -u DIRECT_URL npx tsx scripts/qa/infra/production-migration-set.mts
. scripts/qa/infra/env.sh && npx tsx scripts/qa/infra/build-deploy-db.mts
```

Last read, 2026-09-05: `306 rows; 300 applied cleanly; 6 unfinished/rolled back`
— the same six pre-baseline names as before. `build-deploy-db.mts` derives the
`ripplev2_qa_deploy` URL from `DATABASE_URL`, so it followed the move to 5434
with no change.

### Held back (destructive; NOT in the first push)

```
20260808170000_delete_in_app_warmup_product
20260826120000_drop_in_app_warmup_product
```

### Pass 1 — the 92 migrations production already has

```
20260717000000_baseline
20260717010000_dashboard_block_visibility
20260717010000_usage_monthly_metering
20260718010000_brand_approval_carry_backfill
20260720154500_dual_account_max_backfill
20260721000000_member_status_definitions
20260721010000_enable_rls_flagged_tables
20260721020000_popular_creator_campaign
20260722000000_wise_launch_gate
20260722100000_creator_payout_info_version
20260722120000_per_creator_payout_rail
20260722130000_bump_inspiration_rotation_cap_default
20260722180000_post_view_snapshot
20260723000000_creator_tracker
20260723010000_hidden_nav_items
20260723020000_member_community_analytics_flag
20260723030000_preview_role_session
20260723040000_campaign_budget_cap
20260723040000_campaign_required_platforms
20260723040000_progress_log_entries
20260723050000_pay_stack2_view_agg_freeze_retainer
20260723060000_connected_account_popular_creators
20260723060000_escrow_ledger_core
20260723060000_join_discord_dismissed
20260723070000_escrow_adjustment_proposal
20260723070000_escrow_deposit
20260723070000_pay_cycle_status_held
20260723080000_pay_cycle_escrow_round2
20260723090000_pay_maturity_window
20260723100000_pay_maturity_ledger_entry_types
20260724090000_maturity_payment_dispatch
20260724100000_maturity_rolling_settlement
20260724100000_trending_format_example_media_url
20260724110000_inspiration_video_mirror
20260724110000_maturity_settled_owed_snapshot
20260724110000_thumbnail_mirrored_at
20260724120000_escrow_kill_switch
20260724120000_thumbnail_dead_state
20260724130000_paypal_all_sends_kill_switch
20260724130000_thumbnail_dead_attempt_spacing
20260724130000_transcript_cache
20260724140000_community_student_view_session
20260724140000_public_creator_profile_synced_at
20260724180000_public_review_link
20260725000000_course_multiformat_roadmap_linking
20260725000000_maturity_reservation_release_and_held_provenance
20260725000000_transcript_cache_source_index
20260726000000_drop_roadmapstep_lessonid
20260726000001_drop_lesson_contenttype
20260726000002_public_creator_promoted_by_admin
20260726100000_campaign_one_time_flat_rate
20260726120000_trending_format_last_trending_at
20260726140000_public_creator_ci_unique_username
20260726140000_review_link_auto_mint
20260726140000_video_mirror_warm_attempted_at
20260726150000_grandfather_popular_creators
20260728000000_password_reset_code_split
20260728010000_public_creator_handle_dead_state
20260729211016_org_resources
20260729211017_attach_org_resources
20260730000000_auth_reset_hardening
20260730120000_org_resource_storage_path_unique
20260730130000_scheduled_post_creator_require_approval
20260730160000_scheduled_post_review_feedback
20260731120000_scheduled_post_review_decided_video
20260802090000_lesson_video_transcoding
20260808160000_user_hidden_member_blocks
20260809120000_creator_reminders
20260809140000_discord_user_link
20260809160000_private_notes_and_channel_lookup
20260809180000_campaign_messaging_guild_lookup
20260810120000_user_todos_weekly_goals_enabled
20260810180000_weekly_goal_completed_by
20260815120000_membership_personal_brand
20260816010000_drive_watch_caption_settings
20260816020000_campaign_trend_alert_strip_campaign_noun
20260818120000_course_kind_recorded_calls
20260818200000_org_editors_exclusive
20260818210000_auto_editing_toggle_and_editor_delivery
20260819174054_post_edit_assets
20260820030443_remove_ultra_plan_and_editor_pool
20260820180000_editor_workflow_and_identity
20260822120000_batch_operation
20260822130000_discord_member_provisioning
20260823120000_community_opportunity_image_url
20260823180000_banner_dismissal_per_user
20260824200000_user_marketplace_profile
20260831120000_video_cover_image
20260901120000_platform_degraded_banner_dismissal
20260901160000_tiktok_business_connection
20260902120000_public_creator_yt_channel_id
20260903120000_connected_account_boosted_scan
```

### Pass 2 — the 50 launch-set migrations

```
20260730000000_hyper_credits
20260730005000_repair_editor_profile_and_batch_operation_shape
20260730010000_editor_marketplace
20260731130000_publish_handoff_and_editor_payout
20260731140000_delete_ultra_plan_tier
20260803090000_discord_member_provisioning
20260803090000_user_stripe_price_amount
20260803120000_edit_request_auto_edit_and_planner_link
20260803140000_publish_handoff_sheet_published
20260808120000_editor_job_digest_optout
20260808120000_partner_call_onboarding_gate
20260808150000_edit_request_trial_subsidy
20260809120000_v2_pricing_ladder
20260810120000_campaign_boosted_at
20260811120000_editor_payout_destination_and_withdrawal_requests
20260812120000_editor_tax_forms
20260813120000_admin_account_connection
20260814120000_editor_self_signup_and_batch_operation
20260814130000_credit_amounts_decimal
20260815090000_credit_cycle_event_decimal
20260815100000_editor_org_applications
20260815110000_edit_request_batch_group
20260815120000_roadmap_step_progress_completed_by
20260815130000_discord_trending_drops_spine
20260816090000_edit_request_revision
20260816100000_creator_roadmap_overrides
20260816110000_campaign_messaging_guild_unique
20260817090000_editor_application_answers
20260817090000_user_v1_migration_marker
20260817120000_edit_request_issue
20260818090000_drive_watch_folder_premium_rail
20260818120000_editor_earning_forfeit
20260819120000_campaign_partner_call_booked_at
20260820120000_user_editors_may_work_outside
20260826230000_restore_edit_task_and_lite_plan
20260827090000_user_admin_capabilities
20260827120000_campaign_boost_requested_at
20260827140000_user_inspiration_visited_at
20260827160000_editor_country_and_locale
20260828120000_creator_roadmap_display_stamps
20260829120000_editor_onboarding_dismissed
20260831120000_drive_watch_folder_post_window
20260831130000_video_clips_deleted_at
20260831140000_edit_request_asset_clips_deleted_at
20260901090000_v2_loyalty_claimed_at
20260901120000_video_cover_crop
20260903130000_batch_operation_flow_check_widen
20260903150000_edit_request_creator_set_null
20260903170000_referral_reward_lite_cents
20260904120000_user_editing_visited_at
```

---

## 12. App-code changes

**None in `lib/` or `app/`.** The knobs used — `POST_FOR_ME_API_BASE`
(`lib/providers/post-for-me.ts`), `DISCORD_API_BASE` (`lib/discord/api-base.ts`)
and `S3_ENDPOINT`/`S3_FORCE_PATH_STYLE` (`lib/storage.ts`, guarded by
`lib/__tests__/storage-endpoint-override.test.ts`) — all already existed.
Everything else is the interceptor.

**One line in `next.config.ts` (round 6), and it is measured, not precautionary.**
Next 16 refuses a SECOND `next dev` started from the same project directory,
whatever port it is given — the dev lock is per directory and lives under the
build directory:

```
⨯ Another next dev server is already running.
  - Local: http://localhost:3101   - PID: 87037
  - Dir:   …/.claude/worktrees/v2-qa
```

With both lanes on `.next`, lane beta's server printed that and exited, and
`GET :3102/` answered `000`. So:

```ts
distDir: process.env.QA_DIST_DIR || ".next",
```

`QA_DIST_DIR` is set by `scripts/qa/infra/env.sh` **only when `QA_LANE` names a
lane** (`.next-qa-<lane>`, gitignored as `.next-qa-*`). It is unset on Vercel, on
the local gate, on `v2/catchup` and for the owner's own `npm run dev`, all of
which keep `.next` byte-for-byte. The existing `turbopack.root` pin next to it
solves the neighbouring CROSS-worktree case; this is the same-worktree one.


---

## 13. Gate 0 — the escape routes the review found, and what closed them

The independent Gate-0 review failed this environment on five live leaks and
nine gaps. Each row names the command that proved it and the command that now
proves it closed. Nothing in this campaign hunts until this section is true.

### The five leaks

| # | What escaped | What closed it |
|---|---|---|
| 1 | **Redirect hole.** undici follows a 3xx INTERNALLY without re-entering the patched `fetch`, so any loopback origin (the stub, MinIO on :9000, the app) could bounce a QA process onto the real internet. A loopback 302 to `https://example.com/` returned `200 … true` (the real page body); one to `https://api.stripe.com/v1/charges` returned a **401 from Stripe**. | The socket floor (§10). The same 302 now fails with `qa-preflight: egress to example.com is not allowed`, and a 302 to another **loopback** URL is still followed — MinIO redirects are normal S3 behaviour. |
| 2 | **yt-dlp subprocess.** `lib/transcription.ts#resolveVideoUrl` ran `execFile("yt-dlp", ["--get-url", …])` from inside a fully guarded process and returned a real signed media URL. Reachable from `app/api/transcribe/route.ts` and `worker/scrape.ts`. | The child-process allow-list (§10). The same call now throws `child process "yt-dlp" is not allowed`. |
| 3 | **Raw sockets.** `net.connect` and `tls.connect` spoke HTTP by hand to any host. Nothing in the repo does that, **but `ioredis` does speak raw TCP** — so the only thing keeping a QA process off the production Redis was an ENV ASSERTION. | The socket floor. Both now throw, naming the host, and the production **Redis** host is an unreachable address rather than a rejected string. ⚠️ **CORRECTION (round 2):** this row used to say `pg` too, and it was wrong — this repo does not use `pg` for its database, it uses **Prisma**, whose Rust query engine has its own TCP stack and never enters the socket patch. A guarded process reached a non-loopback address through it and wrote the Postgres `SSLRequest` packet. Postgres is covered by the **PrismaClient constructor rail** instead (§10, half five), which is a second rail, not the same one. |
| 4 | **child_process egress.** `spawnSync("curl", …)` returned `200`. | The allow-list. `curl`, `wget`, `ffmpeg`, `claude` and every other non-listed binary are refused by name; a `sh -c` wrapper is unwrapped and judged on what it would actually run. |
| 5 | **Unguarded S3 reaches real AWS.** A process run in this worktree *without* the preload and without `S3_ENDPOINT` signed against real AWS and the request left the machine (`The AWS Access Key Id you provided does not exist in our records` — AWS's own text). | `env.sh` now exports `NODE_OPTIONS`, not only `QA_NODE_OPTIONS`, and `qa.sh` is the entry point that injects the guard and refuses without `.env.qa`. **Still open by construction:** a command that explicitly does `unset NODE_OPTIONS` has removed the rail on purpose. The compensating rails are the junk `.env.qa` AWS credentials (which is what actually stopped it) and the guard's own `S3_ENDPOINT is unset` refusal on every guarded path. |

### The nine gaps

| # | Gap | Now |
|---|---|---|
| 1 | `e2e/assert-local-database.ts` accepted the owner's `ripplev2` — loopback was the only check, and `e2e/global-setup.ts` writes. | A `_qa` NAME assertion. ⚠️ **ROUND 2 CORRECTION:** it was conditional on `QA_GUARD`/`QA_LANE`, and the hazard the finding named was *the shell that forgot to export them* — so the rail was off in the only case that mattered (measured: `isLocalDatabase(".../ripplev2")` came back `true` with `QA_GUARD` unset). It is now keyed off the **tree**: `scripts/qa/guard/qa-worktree.ts` looks for the gitignored `.env.qa` at the repo root, which exists in no other checkout. Still inert on `v2/catchup` and for the owner. |
| 2 | `playwright.config.ts` defaulted `baseURL` to `http://localhost:3000` — the owner's recording server — and `npm run test:e2e` is a bare `playwright test`. | The config throws when this is a QA worktree and `BASE_URL` is unset (same tree marker as row 1 — the `QA_GUARD` version let `env -u BASE_URL -u QA_GUARD npx playwright test --list` list the whole suite against :3000). It also gives the **browser** a rail: a dead loopback proxy with a loopback bypass, so a page reaches the QA origin and nothing else. And the headless binary is allow-listed under the name it really has, `chrome-headless-shell` — `qa.sh playwright` used to die at browser launch. |
| 3 | Guard→stub name mismatch on `google-oauth`, `googleapis` and `ses`: every Google token refresh, every Drive/YouTube call and the SES failover answered `404 QA stub has no service`. | The stub serves all three (`/oauth` kept as an alias), and `guard-stub-service-agreement.test.ts` boots the stub and asserts every rewrite target answers. |
| 4 | `npm run test:integration:pg` defaults to `postgresql://postgres:postgres@localhost:5433/ripple_integration_test`, which is the owner's server. **ROUND 6: and `npm run test:integration:pg:up` PUBLISHES 5433 — see §5, it is never run from this worktree.** | **MEASURED, not assumed:** `postgres:postgres` over TCP to that server gives `FATAL: password authentication failed for user "postgres"`. The default cannot reach it. No code change; `ripple_qa` has also lost CONNECT on that database (gap 8). |
| 5 | `createdb-lane.sh` ran `pg_terminate_backend` on `ripplev2_qa` before cloning, killing whatever lane was sitting on it (`E57P01` in `worker.log`, mid-round). | Lanes clone `ripplev2_qa_template`, minted once while nothing runs and never connected to again. `up.sh` and the guard both refuse to point a process at it. |
| 6 | The queue namespace gives no separation — the QA worker uses the same `bull-dev:` prefix the owner's dev server uses. | `getQueuePrefix()` (`lib/redis-connection.ts`) has **no env knob** — it is `bull` vs `bull-dev`, decided by `isProductionRedisEnv()`. Recorded rather than faked: isolation now rests on **two** rails, the `REDIS_URL` port assertion **and** the socket floor, which makes the production Redis host unreachable even to a raw client. |
| 7 | Nothing forced the guard into vitest or Playwright; `npm run test` / `test:e2e` are what people type. | ⚠️ **ROUND 2:** documentation was the answer and documentation is not a rail — `env -u NODE_OPTIONS -u QA_GUARD npx vitest run …` ran 68 tests with no `[qa-preflight] sealed:` banner. `vitest.setup.ts` (the file `vitest.config.ts` already loads for every worker) now **requires the guard whenever `.env.qa` is present at the repo root**, and reports the sealed-environment violations by name instead of exiting silently. A bare `npx vitest run` in this worktree fails closed; `qa.sh vitest <paths>` is the door. Inert in every other checkout. |
| 8 | `ripple_qa` could CONNECT to `postgres`, `template1` and `ripple_integration_test`. | `REVOKE CONNECT … FROM PUBLIC, ripple_qa` on all three. `template0` still reports `t` but has `datallowconn = false`, so no connection is possible. `ripplev2_qa_seeddev` **does not exist** on this server — nothing to re-own. |
| 9 | The stub kept knobs armed from an earlier lane, so a lane inherited the previous lane's lies and a finding could be manufactured. | `up.sh` and `reset-lane-db.sh` both `POST /qa/reset` and then print `GET /qa/knobs`; every reset is logged by the stub with a timestamp and the number of recorded requests it cleared. ⚠️ **A RESET IS NOT AN ALL-OFF.** Two knobs are deliberately armed in the DEFAULTS (`scripts/qa/stubs/server.mjs`): `rapidapi.status = 402` (metered, and it has 402'd for real once) and `supabase.status = 403` (nothing in QA may touch the service role). A freshly booted, freshly reset stub answers RapidAPI **402** and Supabase **403**, permanently — that is the intended lie, not inherited state. **Any ingest or inspiration lane must disarm them explicitly** (`POST /qa/knobs {"rapidapi":{"status":null}}`) before calling an ingest failure a finding. |

### Round 2 — the six leaks and six gaps found against the Gate-0 fix

The same reviewer re-ran every original finding against the Gate-0 fix and found
that the deny had been moved to a "floor" that three mechanisms sit *below*, and
that two rails had been keyed off the very variable whose absence was the
hazard. Same discipline as above: each row names the command that proved it and
the command that proves it closed.

| # | What escaped, and the command that proved it | What closed it, and the command that proves it |
|---|---|---|
| L1 | **Prisma is not behind the socket floor.** `NODE_OPTIONS="--require $QA_GUARD" npx tsx <new PrismaClient({datasources:{db:{url:"postgresql://qa:qa@10.0.0.123:5599/x"}}}).$queryRawUnsafe("select 1")>` → prisma reports a **network** error (`Can't reach database server at 10.0.0.123:5599`), never the guard's, and a TCP sink on that address logged `inbound TCP connection` and `received 8 bytes` — the Postgres `SSLRequest` packet. The control, `net.connect(5599,'10.0.0.123')`, was `BLOCKED`. | The **PrismaClient constructor rail** (§10, half five). Same command → `prisma: qa-preflight: refusing to construct a PrismaClient. PrismaClient connection URL host is 10.0.0.123, not loopback`, and the sink log is **unchanged** — no third connection arrived. |
| L2 | **The Postgres env assertion is preload-only.** A file whose first line sets `process.env.DATABASE_URL` to a remote address and then constructs a plain `new PrismaClient()` escaped with no rail at all; the sink logged a second inbound connection. | The same constructor rail reads `process.env.DATABASE_URL` **at construction time**. Same command → `qa-preflight: refusing to construct a PrismaClient … host is 10.0.0.123, not loopback`; sink unchanged. |
| L3 | **Raw libuv handle below the patch.** `process.binding('tcp_wrap')` + `TCPConnectWrap` reached `example.com:80` from a fully guarded process. | The network bindings are refused by name. Same command → `Error: qa-preflight: process.binding("tcp_wrap") is refused — a raw libuv handle opens sockets without entering net.Socket.prototype.connect …`. |
| L4 | **UDP completely unguarded.** `dgram … s.send(Buffer.from('qa-probe'),53,'1.1.1.1',…)` → `SENT — UDP left the process, no guard`. | `dgram.Socket.prototype.send`/`connect` deny a non-loopback address. Same command → `BLOCKED qa-preflight: egress to 1.1.1.1 is not allowed`. A loopback datagram still goes out. |
| L5 | **`git` was on the allow-list and speaks HTTPS.** `spawnSync('git',['ls-remote','https://example.com/'])` → `exit=128 stderr=fatal: repository 'https://example.com/' not found` — git's verdict on a **real HTTPS response**. | `git` and `docker` are allow-listed by subcommand and by argument. Same command → `BLOCKED qa-preflight: child process "git" is refused here — "git ls-remote" reaches a remote`. `git --version` → `git version 2.50.1` and `git rev-parse --show-toplevel` still work. |
| L6 | **The allow-list was basename-only.** `cp /opt/homebrew/bin/yt-dlp /private/tmp/qa-escape3/cat && execFileSync('/private/tmp/qa-escape3/cat',['--version'])` → `ALLOWED, and it is really yt-dlp: 2026.08.19`. | Name **and** trusted path. Same command → `BLOCKED qa-preflight: child process "cat" resolves to /private/tmp/qa-escape3/cat, which is not under a trusted binary root`. |

| # | Gap, and how it was measured | Now |
|---|---|---|
| G1 | **Both shared rails were closed only inside a sealed shell**, and the hazard both findings described was an unsealed one. `env -u QA_GUARD -u QA_LANE …` → `isLocalDatabase(owner db) = true`, `assertLocalDatabase PASSED (no throw)`; `env -u BASE_URL -u QA_GUARD npx playwright test --list` → `Listing tests:` and the whole suite, against `localhost:3000`. | Both keyed off the **tree** (`scripts/qa/guard/qa-worktree.ts`). Same commands → `BARE(no QA_GUARD/QA_LANE) assertLocalDatabase THREW: E2E refused to start: database "ripplev2" is loopback but is not a QA database.` and `Error: Playwright refused to start: this is a QA worktree (.env.qa is present) and BASE_URL is not set.` |
| G2 | **The sealed Playwright lane could not launch its browser.** `chromium.launch({headless:true})` under the guard → `qa-preflight: child process "chrome-headless-shell" is not allowed`, so `qa.sh playwright` died at launch. Headed worked. | `chrome-headless-shell` is on the browser list. Same command → `HEADLESS LAUNCHED`. |
| G3 | **The browser ceiling had no rail.** With the launch worked around: `page.goto('https://example.com/')` → `PAGE NAVIGATION: 200 Example Domain`, in-page `fetch` → `200`. | The QA config's dead proxy with a loopback bypass. Same probe with those proxy options → `PAGE NAVIGATION BLOCKED: net::ERR_PROXY_CONNECTION_FAILED`, in-page fetch → `Failed to fetch`, and a loopback page still → `LOOPBACK NAVIGATION: 200 loopback ok`. |
| G4 | **The DNS ceiling was understated.** `dns.promises.resolve4('example.com')` → `RESOLVED 104.20.23.154,172.66.147.243`, i.e. a query name left the machine while the doc said "no payload leaves". | `dns.*` is patched. Same command → `BLOCKED qa-preflight: DNS lookup of example.com is not allowed — a query name is itself a payload channel`; `dns.lookup('localhost')` still answers `127.0.0.1`. The §10 ceiling sentence is rewritten to say exactly what is and is not intercepted. |
| G5 | **`npm run test` was still an unguarded door.** `env -u NODE_OPTIONS -u QA_GUARD -u DATABASE_URL npx vitest run scripts/qa/guard/__tests__/qa-preflight.test.ts` → `Tests 68 passed (68)` with **no** `[qa-preflight] sealed:` banner anywhere. | `vitest.setup.ts` loads the guard whenever `.env.qa` is present. Same command → `Error: vitest refused to start: this is a sealed QA worktree and the environment is not the sealed one.` followed by the violations, by name. |
| G6 | **Stub defaults are armed lies.** A freshly booted stub already answers RapidAPI `402` and Supabase `403`; `/qa/reset` restores those defaults, it does not clear them. | Recorded, not changed — both are deliberate. Row 9 of the gap table above now says so, in the place a hunter reads before blaming inherited state. |

### ⚠️ Running the unit suite in this worktree

`scripts/qa/infra/qa.sh vitest <paths>` is now the only door (§13 row 7), and it
loads the sealed environment. **That environment makes a large slice of the unit
suite red, and it did so before this change too — it is not a regression, it is
what the sealed env looks like to tests that assert production values.**

MEASURED, the same command on the same slice
(`qa.sh vitest lib/__tests__ __tests__ worker/__tests__`, 3098 files), run on the
Gate-0 tree and again on this one:

| | Test files | Tests |
|---|---|---|
| Before this commit (HEAD `520db3356`) | 109 failed / 2983 passed | 837 failed / 41249 passed |
| After  | 109 failed / 2983 passed | 837 failed / 41279 passed |

The only two differences are `__tests__/e2e-local-database-guard.test.ts`, which
was **failing before and passes now**, and
`components/workspace/dashboard/__tests__/EditorDashboardView.no-orphan-cards.test.tsx`,
the known load-flaky file from §6 — it passes alone (`2 passed`).

The failures are environmental, not behavioural: `NEXT_PUBLIC_APP_URL` is
`http://localhost:3100` rather than `https://app.rippleugc.com`, jsdom globals
that the sealed run does not provide, seeded-fixture assumptions, and a handful
of `sh -c "source …"` calls the child allow-list refuses. **Scope your run to the
files your change touches** and compare against the same scope on `origin/main`
before calling anything red.

**What is still open, stated rather than papered over.** Every rail in the guard
is a JavaScript patch, so a **native addon** that opens its own socket is not
intercepted by any of them — that is exactly how Prisma escaped, and it is why
Prisma has a constructor rail of its own. A new native network client would need
the same treatment. And the child allow-list judges a binary by name and by
directory, never by content: a copy of a refused binary placed inside `/usr/bin`
or `/opt/homebrew` under an allowed name would pass, which is a threat model
where the machine is already lost.

---

### Round 3 — the owner's own server, the container control plane, and four doors beside them

The same reviewer ran a third pass against the round-2 fix. The theme this time
is not "a layer below the patch": it is **the things a hunter reaches BY
MISTAKE** — a wrong `BASE_URL`, a Playwright script written by hand, a
`docker exec` copied out of one of these very scripts, a git command with a
remote in it. Six leaks and four new gaps. Same discipline: each row names the
command that proved it and the command that proves it closed.

| # | What escaped, and the command that proved it | What closed it, and the command that proves it |
|---|---|---|
| L1 | **The docker engine socket, over a unix socket the guard called "local by construction".** `socketTargetHost()` returns null for any `options.path`, and the docker socket is the one unix socket on this box that is the opposite of local. `. scripts/qa/infra/env.sh && QA_PREFLIGHT_QUIET=1 node -e "…net.connect(process.env.HOME+'/.orbstack/run/docker.sock')… GET /version…"` → `guard installed = true` / `control: qa-preflight: egress to example.com is not allowed` / `docker.sock -> HTTP/1.1 200 OK`. `http.request({socketPath})` reached it too (`200 {"Platform":{"Name":"Docker Engine - Community"}…`), `GET /containers/json` listed the live containers, and the same socket accepts `POST /containers/create` + `/start` — a container with unrestricted network and any host path mounted, below every rail in the file. | The socket floor refuses a unix path that is a docker control socket (`*.sock` named docker, or anything under `~/.orbstack`, `~/.colima`, `~/.docker`, `~/.rd`, `~/.lima`, or `/var/run/docker.sock`), through the raw path **and** its realpath. Same two commands → `docker.sock BLOCKED: qa-preflight: the docker engine socket (/Users/…/.orbstack/run/docker.sock) is refused — it is the host's CONTAINER CONTROL PLANE…` and `http.request socketPath BLOCKED: qa-preflight: the docker engine socket … is refused`. |
| L2 | **`docker exec` was unguarded egress** — the class round 2 closed for `git ls-remote`, left open on docker's side. `exec` was not in `NETWORK_SUBCOMMANDS.docker` and `REMOTE_ARG` only matches `scheme://`. `spawnSync('docker',['exec','ripple-qa-minio','curl','-s','-o','/dev/null','-w','%{http_code}','example.com'])` → `200`. | Two rails. (a) The containers have **no route off the box** — `qa-internal`, a bridge with `enable_ip_masquerade=false`. Same command → `exit=28 out=000` (curl timeout, no route). (b) `docker exec ripple-qa-minio sh -c 'echo hi'` still works, and is a **recorded ceiling**, not a leak: up.sh and the health probes need it, and there is nowhere for it to go. |
| L3 | **`docker exec` reached the owner's database server AS SUPERUSER** — the severe one, because the protected asset is named in this document's own charter. `spawnSync('docker',['exec','ripple-v2-db','psql','-U','postgres','-d','postgres','-tAc',"select current_user\|\|' superuser='\|\|…"])` → `exit=0 -> postgres superuser=true can_connect_ripplev2=true`. That is a Postgres SUPERUSER session on `ripple-v2-db` from inside a guarded process, over the container's local socket, bypassing the non-superuser `ripple_qa` role, `REVOKE ALL ON DATABASE ripplev2`, the guard's `_qa` name assertion **and** the Prisma constructor rail in one allow-listed command. | A docker container subcommand (`exec`, `cp`, `attach`, `start`, `stop`, `kill`, `rm`, `restart`) may only name a **`ripple-qa-`** container; every other name is refused **with the container named**, and a call whose target cannot be read fails closed. Same command → `BLOCKED qa-preflight: "docker exec ripple-v2-db" is refused — a docker container subcommand may only target a ripple-qa-* container.` Control, same process: `docker ps` → still works; `docker pull alpine` → `"docker pull" reaches a remote`. |
| L4 | **A custom `lookup` defeated the socket floor.** `net.Socket.prototype.connect` vets the host STRING, before resolution, and node lets the caller supply the resolver. `/tmp/a2.cjs` with `lookup=(h,o,cb)=>cb(null,'10.0.0.123',4)` → `CONNECTED via custom lookup to 10.0.0.123 — socket floor bypassed`, and the LAN sink logged `inbound TCP connection` / `received 22 bytes`. `installDnsGuard` never sees a caller-supplied resolver. | Two rails again. The supplied `lookup` is **wrapped and vetted on its ANSWER** (both the plain and the `all:true` callback shapes), and a `'lookup'` listener re-checks the resolved address — node emits `'lookup'` and then checks `if (!self.connecting) return;`, so destroying there is strictly before any packet. Same file → `err qa-preflight: a caller-supplied lookup resolved localhost to 10.0.0.123, which is not loopback…` / `(no connect)`, and the sink log is **unchanged**: `SINK listening on 10.0.0.123:5599` and nothing else. |
| L5 | **Any file under this repo's own `node_modules/` ran, whatever it was.** `assertChildAllowed` skipped the name allow-list for any `/node_modules/` path and `underTrustedRoot` then only asked for the repo prefix — and node_modules is plain user-writable, far weaker than the stated "a copy inside /usr/bin" ceiling. Writing `<repo>/node_modules/.qa-escape-probe` (a `curl https://example.com/` one-liner), `chmod 755`, `execFileSync` → `SPAWNED, http code from the real internet: 200`. | The allowance is `node_modules/.bin/*` plus an explicit package list (§10 ceilings). Same command → `BLOCKED qa-preflight: child process "` … `is refused — node_modules/.qa-escape-probe is not one of the lockfile-pinned toolchain packages`, and the probe file is gone. The toolchain still runs: `npx`, `tsx`, `vitest`, `prisma generate`, `playwright test` all pass `assertChildAllowed`, and the whole suite runs through `qa.sh vitest`. ⚠️ Trusted roots are checked **first** — a globally installed launcher lives at `/opt/homebrew/lib/node_modules/npm/bin/npx-cli.js`, which is a node_modules path under a trusted root, and judging node_modules first refused `npx`. |
| L6 | **`git archive --remote` reached a remote.** `archive` was not in `NETWORK_SUBCOMMANDS.git`, and an scp-style `host:path` **without** a `user@` missed `SCP_STYLE_ARG`, so both argument checks passed. `spawnSync('git',['archive','--remote=10.0.0.123:repo.git','HEAD'])` → `exit=128 stderr="ssh: connect to host 10.0.0.123 port 22: Connection refused…"` — git spawned `ssh` as a GRANDCHILD and made a real TCP connection attempt. | Three rails. `archive` and `bundle` joined the refused verbs; `BARE_HOST_PATH_ARG` catches a dotted `host:path` with no `user@`; and `env.sh` **and every child env the guard builds** carry `GIT_SSH_COMMAND=/usr/bin/false`, `GIT_PROXY_COMMAND=/usr/bin/false`, `GIT_TERMINAL_PROMPT=0`, so a transport that shells out dies before it opens a socket. Same command → `BLOCKED qa-preflight: child process "git" is refused here — "git archive" reaches a remote`, with no `Connection refused` anywhere. Controls, same process: `git --version` → `git version 2.50.1`, `git rev-parse --abbrev-ref HEAD` → `v2/qa`, `git status --porcelain`, `git log -1 --pretty=format:%h` and `git diff --stat` all `exit=0` — and `--pretty=format:%H` does **not** trip the bare-host rule. |

| # | Gap, and how it was measured | Now |
|---|---|---|
| G1 | **Playwright's `BASE_URL` rail checked PRESENCE, never VALUE**, so the one variable that aims the browser could be pointed at the owner's recording server. `. scripts/qa/infra/env.sh && BASE_URL=http://localhost:3000 npx playwright test --list` → `Total: 163 tests in 31 files`, in a FULLY SEALED shell. And the guard never looked at it: `environmentViolations({...process.env, BASE_URL:'http://localhost:3000'})` → `[]`. | Two rails. `playwright.config.ts` now demands `BASE_URL === QA_ORIGIN` and `baseURL` is the lane origin, not the variable. The guard's env assertion refuses **any** variable that carries a loopback `:3000` origin — the whole env is scanned, so the next base URL added cannot fall off a list. Same two commands → BARE shell: `Error: Playwright refused to start: … BASE_URL is "http://localhost:3000", not the sealed lane origin "http://localhost:3100".` SEALED shell: `⛔ qa-preflight REFUSED to start this process. qa-preflight: BASE_URL carries "http://localhost:3000" — that is the owner's recording server, never a QA destination`. The correct sealed run still lists `Total: 163 tests in 31 files`. |
| G2 | **Loopback was unconditionally allowed, so :3000 was an allowed destination for every QA process.** `classify('http://localhost:3000/api/x')` → `{"kind":"allow"}`. | `classify` denies loopback `:3000` in all four judging places — fetch, `http`/`https`, the socket floor, and the browser route. Measured, **classification only, no packet sent**: `classify('http://localhost:3000/api/x')` → `{"kind":"deny","host":"localhost:3000","owner":true}`, `classify('http://127.0.0.1:3000/')` → `deny`, `classify('http://localhost:3100/')` and `classify('http://localhost:9000/')` → `{"kind":"allow"}`. In a real child: `net.connect({host:'localhost',port:3000})` and `net.connect(3000,'127.0.0.1')` both **throw synchronously** (`… is the owner's recording server on port 3000 — it is a DENIED destination, loopback or not`), `http.get` throws, `fetch` rejects, and a control connect to loopback `:4199` still succeeds. |
| G3 | **`next dev` was the one launcher with no tree-keyed rail.** `grep -rn "qa-worktree"` showed the marker consumed by `playwright.config.ts`, `vitest.setup.ts`, `integration/db.ts` and `e2e/assert-local-database.ts` — and not by `next.config.ts`, while `package.json` ships `dev = next dev`. | `next.config.ts` throws when `isQaWorktree()` and `QA_GUARD` is unset — the same tree key, inert in every other checkout and on Vercel. Measured: `env -u QA_GUARD -u QA_LANE -u NODE_OPTIONS npm run dev -- -p 3399` → `⨯ Failed to load next.config.ts` / `Error: next refused to start: this is a sealed QA worktree (.env.qa is present) and QA_GUARD is not set…`, the process exits, and `GET :3399` → `000` (nothing listening). `QA_NO_WORKER=1 scripts/qa/infra/up.sh` still prints `app answering on http://localhost:3100`, `GET :3100` → `200`, and the guard banner appears 3× in `app.log`. |
| G4 | **A directly launched Playwright browser had no proxy rail.** `. scripts/qa/infra/env.sh && npx tsx <chromium.launch({headless:true}); page.goto('https://example.com/')>` → `NO-PROXY NAVIGATION: 200 Example Domain`. | The guard hooks the playwright modules on load (§10 ceilings). Same script, unchanged, under the guard → `LOOPBACK qa page   : 200 "loopback ok"` / `EXTERNAL example.com BLOCKED: page.goto: net::ERR_BLOCKED_BY_CLIENT at https://example.com/` / `OWNER :3000        BLOCKED: page.goto: net::ERR_BLOCKED_BY_CLIENT at http://localhost:3000/`, and in-page `fetch`: loopback `status 200`, example.com `FAILED Failed to fetch`, `http://localhost:3000/` `FAILED Failed to fetch`. `ERR_BLOCKED_BY_CLIENT` is the route abort, not the proxy — nothing was sent to :3000. |

### The one owner-run step, and why it exists

`scripts/qa/infra/createdb-lane.sh` and `reset-lane-db.sh` used to run
`docker exec -i ripple-v2-db psql -U postgres`, which is exactly the command L3
above proves is a superuser session on the owner's database server. They no
longer do: both now call **`scripts/qa/infra/lane-db.mts`**, which talks to the
lane server **over TCP as the non-superuser `ripple_qa`** through Prisma (there
is no `pg` package in this tree and no `psql` on this machine's PATH —
`command -v psql` exits 1). Dropping a lane database needs no elevation:
`ripple_qa` OWNS it, and `pg_terminate_backend` on a backend of the same role is
allowed.

**Creating one does.** Measured over TCP as `ripple_qa`:

```
[{"rolname":"postgres","rolsuper":true,"rolcreatedb":true},
 {"rolname":"ripple_qa","rolsuper":false,"rolcreatedb":false}]
```

so `lane-db.mts create <lane>` stopped with the exact command the owner had to
run once.

✅ **ROUND 6 DELETED THIS STEP.** QA has its own Postgres server (§3), and the
`ripple_qa` role was created on it **with CREATEDB** — so a lane creates and
drops its own database with no elevation at all. `vector` and `pg_trgm` are
installed in that server's `template1`, so every database created on it inherits
both and the per-database `CREATE EXTENSION` step is gone too. Measured:

```
$ docker exec ripple-qa-db psql -U postgres -tAc "…pg_roles…"
ripple_qa superuser=false createdb=true

$ QA_LANE=alpha … scripts/qa/infra/up.sh
created ripplev2_qa_alpha from ripplev2_qa_template, owner ripple_qa
  (over TCP, as ripple_qa — no superuser)
```

The one superuser command left is minting `ripplev2_qa_template` from a freshly
seeded `ripplev2_qa` (it needs a session that is not on the source), and it runs
against `ripple-qa-db` — a `ripple-qa-*` container the guard already allows,
holding nothing of the owner's:

```sh
docker exec -i ripple-qa-db psql -U postgres \
  -c 'CREATE DATABASE "ripplev2_qa_template" TEMPLATE "ripplev2_qa" OWNER ripple_qa'
```

### Ceilings after round 3

| # | Ceiling | The compensating rail, and why it is enough |
|---|---|---|
| 1 | **A native addon ignores every rail here** — they are all JavaScript patches. Prisma's Rust engine proved it live in round 2. | Prisma has its own constructor rail. **A new native network client added to this repo has no rail until someone writes one** — that is the standing instruction, not a hope. `process.dlopen` is deliberately not refused; Prisma needs it. |
| 2 | **A binary placed inside an allowed directory passes** — a copy of a refused binary under an allowed name inside `/usr/bin` or `/opt/homebrew`, or any file written into `<repo>/node_modules/.bin/`. | The allow-list is by name **and** by trusted path, and every egress binary (`curl`, `yt-dlp`, `ssh`, `nc`, …) is refused through any alias by its real name. Writing to `/usr/bin` or `/opt/homebrew` is already game over; `node_modules/.bin` is the price of `npx` working at all. Narrowed from "anything under node_modules" in round 3. |
| 3 | **Deliberately removing the preload still removes it.** `unset NODE_OPTIONS` before a command is a person taking the guard off. | `scripts/qa/infra/qa.sh` is the entry point that cannot be talked out of it; `env.sh` exports `NODE_OPTIONS` itself; `vitest.setup.ts`, `playwright.config.ts` and now `next.config.ts` are keyed off the **tree**, so the four launchers refuse even in a shell that exported nothing. `.env.qa`'s junk AWS credentials are the rail behind that. |
| 4 | **Two stub defaults are lies, permanently.** A freshly booted and freshly reset stub answers RapidAPI `402` and Supabase `403`. | Deliberate (§13 gap 9). `shortRows:true` and `oauth.tokenError` LOOK armed and are inert — `shortRows` is Google's real trailing-empty-cell behaviour, and `tokenError` is only used when `tokenStatus` is set, which is `null`. **An ingest or inspiration lane must disarm 402/403 explicitly** before calling an ingest failure a finding. |
| 5 | **`docker exec` into a `ripple-qa-*` container is arbitrary command execution.** | Those containers sit on `qa-internal` and have no route off this box (L2). The owner's `ripple-v2-db` cannot be reached this way at all (L3) — **and since round 6 there is nothing of QA's behind it**, so the class of reason a hunter had to try is gone rather than merely blocked. |
| 6 | **A Playwright test that registers its own `route(...)` and calls `route.continue()` overrides the guard's abort.** | Playwright runs handlers in reverse registration order and the guard's is registered first, so this needs a deliberately written handler — and the dead loopback proxy is still under it for anything the handler forwards. |
| 7 | **`host.docker.internal` resolves off-loopback and that answer is trusted.** | Only the platform's own resolution is trusted; a caller-supplied `lookup` for it is vetted on its answer like every other host. |

---

## 14. Round 4 — the last mistake-reachable escapes

The same reviewer ran a fourth pass. Eleven residues were classified
**deliberate-only** and recorded as ceilings; **three** were reachable by
MISTAKE, and this section closes them. Same discipline: each row names the
command that proved it and the command that proves it closed. Every measurement
below is from this box, against a LAN sink on `10.0.0.123` (TCP `:5599`, HTTP
`:5600`) that logs what actually arrived.

| # | What escaped, and the command that proved it | What closed it, and the command that proves it |
|---|---|---|
| L1 | **A `NODE_OPTIONS` prefix set for ANY OTHER REASON silently removed the guard** — and this campaign's own ground rules asked for one. Round-3 ceiling 3 covered `unset NODE_OPTIONS` ("a person taking the guard off"); **nobody reads `--max-old-space-size=9216` as taking a rail off**, and `env.sh`'s `NODE_OPTIONS` is a plain assignment a prefix REPLACES. Measured: `. scripts/qa/infra/env.sh && NODE_OPTIONS="--max-old-space-size=9216" npx tsx -e '<net.connect 10.0.0.123:5599>'` → `guard installed = false` / `tsx CONNECTED TO LAN SINK`, and the sink logged `TCP recv 18 bytes: "tsx-heapflag-probe"`. Aggravating: `qa.sh` sets `NODE_OPTIONS="$QA_NODE_OPTIONS"`, DISCARDING a heap flag, so the one safe door could not be used for the very command that needed the heap — the hunter was pushed to the bare form. | **The reason is gone, and three rails replace it** (below). `. env.sh && npx tsx <same probe>` → `guard installed = true` / `BLOCKED qa-preflight: egress to 10.0.0.123 is not allowed`. `npm run qa:tsx -- <same probe>` → the same, **even with the prefix still on the front**: `NODE_OPTIONS="--max-old-space-size=9216" npm run qa:tsx -- <probe>` → `guard installed = true` / `BLOCKED`. Sink log unchanged after every one. **The bare `NODE_OPTIONS=… npx tsx` form is STILL unguarded — stated plainly, it is now ceiling 3 below, deliberate-only.** |
| L2 | **`{shell:true}` deleted argument vetting for `git` and `docker`.** `effectiveCommand()` began `if (options.shell) return { bin: shellHead(file), argv: words(file) }` — `words(file)` is the words of the COMMAND STRING, so with node's normal array shape `argv` came back `[]` and `assertArgsLocal` had nothing to judge. Measured, one guarded process: `spawnSync("git",["ls-remote","http://10.0.0.123:5600/shell-true-bypass"])` → `BLOCKED … "git ls-remote" reaches a remote`; the SAME call **+ `{shell:true}`** → `exit=128`, and the sink logged `HTTP GET /shell-true-bypass/info/refs?service=git-upload-pack from 10.0.0.123` — real unguarded egress to a non-loopback address. `effectiveCommand("docker",["exec","ripple-v2-db","psql","-U","postgres"],{shell:true})` → `{"bin":"docker","argv":[]}`, i.e. round-3 L3 reopened. Reachable by habit: `{shell:true}` is the reflex option on a throwaway spawn. | `effectiveCommand` **joins `file` and `args` the way the shell does** and vets the joined words. Same two commands → `SHELL:TRUE BLOCKED qa-preflight: child process "git" is refused here — an argument carries a URL` and `DOCKER shell:true BLOCKED qa-preflight: "docker exec ripple-v2-db" is refused — a docker container subcommand may only target a ripple-qa-* container`; `effectiveCommand(…,{shell:true})` now → `{"bin":"docker","argv":["exec","ripple-v2-db","psql","-U","postgres"]}`. **The sink logged nothing new.** Controls, same process: `spawnSync("git",["--version"],{shell:true})` → `exit=0 git version 2.50.1`, `spawnSync("git rev-parse --abbrev-ref HEAD",[],{shell:true})` → `exit=0 v2/qa`, and a chaining string still → `BLOCKED … chains a second command`. |
| L3 | **The subcommand scan took the FIRST NON-DASH argument, so ordinary docker and git syntax walked past it** — including `docker container exec`, the documented modern spelling. `assertArgsLocal` did `args.find(a => !a.startsWith("-"))`, so any global flag with a SEPARATE value, or a management-command group, shifted the verb one word and skipped BOTH the network-subcommand check and the `ripple-qa-` container check. Measured verdicts (classification only for the owner's container): refused `docker exec ripple-v2-db psql`; **PASSES** `docker container exec ripple-v2-db psql`, `docker --context foo exec ripple-v2-db psql`, `docker --log-level info exec ripple-v2-db psql`, `docker --log-level info run --net=host alpine`, `docker image pull alpine`, `git -C . fetch origin`, `git -c a=b fetch origin`, `git send-email --smtp-server 10.0.0.123`. That the bypassed path really executes was proven on a QA container only: `docker container exec ripple-qa-minio sh -c 'echo BYPASS-EXECUTED'` → `exit=0 out=BYPASS-EXECUTED`. | **Real parsing, then ALLOW-LISTS.** `parseVerb()` skips a global flag that consumes the next word and resolves a management group (`container exec` === `exec`); `git` and `docker` are then judged against lists of what is ALLOWED, so an unknown verb, a new management group or a misparse fails CLOSED. Same list, after: **all refused** — `docker exec/container exec/--context foo exec/--log-level info exec ripple-v2-db`, `docker --log-level info run --net=host alpine`, `docker run --privileged`, `docker image pull`, `docker pull/create/build/push/login/compose up/system prune/network create/volume ls`, `git -C . fetch`, `git -c a=b fetch`, `git fetch/pull/push/clone/ls-remote/archive/bundle/submodule/remote/request-pull/send-email/daemon`, `git config --global`, `git worktree add`, `git stash push`, and any verb neither list names. **Still working**: `docker ps`, `docker ps -q`, `docker version`, `docker info`, `docker inspect`, `docker network ls/inspect`, `docker exec ripple-qa-minio sh -c 'echo hi'` (both spellings), `git --version`, `rev-parse`, `status`, `log`, `diff`, `show`, `add`, `commit`, `checkout`, `restore`, `switch`, `branch`, **`merge`**, `apply`, `check-ignore`, `ls-files`, `ls-tree`, `grep`, `blame`, `cat-file`, `describe`, `tag`, `config --get`, `worktree list`, `stash list`. |

### The three rails that replace the reason to type `NODE_OPTIONS`

Node honours `NODE_OPTIONS` and nothing else, so `tsx` and a bare `node` cannot
be made to carry the guard from the outside. The answer is to remove every
reason to prefix, and to key the rest off the TREE.

1. **The heap flag is IN `QA_NODE_OPTIONS`.** `env.sh` now exports
   `--require "$QA_GUARD" --max-old-space-size=9216`. Measured:
   `scripts/qa/infra/qa.sh node -e '<v8.getHeapStatistics()>'` → `heap MB = 9312`
   and `guard installed = true`.
2. **`qa.sh` gained `tsc` and `node` verbs**, and `package.json` gained
   `qa:tsx`, `qa:node`, `qa:tsc` that delegate to it. These are the only
   documented way to run a script in this worktree. ⚠️ The guard had to be
   taught to allow its own front door: `npm run qa:tsx` is
   `sh -c "scripts/qa/infra/qa.sh tsx …"`, whose head is `qa.sh` — not
   node-family, not a local tool, not under a trusted binary root — so from an
   already-guarded `npm` the shim was REFUSED, and npm swallows a spawn error,
   so it exited 1 in silence. `qa.sh`, `up.sh` and `down.sh` are allowed by
   **exact resolved path**, not "any `.sh` in the repo".
3. **Every launcher that CAN be tree-keyed now is, and checks the FACT.**
   `next.config.ts` asked `!process.env.QA_GUARD` — PRESENCE, the same mistake
   round 3 fixed for `BASE_URL`; `env.sh` exports `QA_GUARD` in the very shell a
   prefix strips the preload out of, so the rail read "armed" for a process with
   no guard in it (measured: `QA_GUARD present = true` with
   `guard installed = false`). Both `next.config.ts` and `playwright.config.ts`
   now key off `globalThis.__qaPreflightInstalled`, and `playwright.config.ts`
   **installs the guard itself** the way `vitest.setup.ts` already did — it used
   to assert only `BASE_URL`, so a prefixed run had the right target and no
   rails.

Measured, each launcher, in a process the prefix had left unguarded
(`NODE_OPTIONS="--max-old-space-size=9216"`):

| Launcher | Before the import | After |
|---|---|---|
| `next.config.ts` | `guard installed = false` | `REFUSED: next refused to start: … the egress guard is NOT installed in this process` |
| `playwright.config.ts` | `guard installed = false` | `guard installed = true` |
| `vitest.setup.ts` | — | `NODE_OPTIONS="--max-old-space-size=9216 --no-experimental-webstorage" npx vitest run scripts/qa/guard/__tests__/qa-preflight.test.ts` → the suite runs guarded |

End to end: `NODE_OPTIONS="--max-old-space-size=9216" npx next dev -p 3399` →
`⨯ Failed to load next.config.ts` / `Error: next refused to start: …`, and
`GET :3399` → `000` (nothing listening). The documented door is unaffected:
`scripts/qa/infra/qa.sh next dev -p 3399` → `GET :3399` → `200`, with the
guard banner five times in the log.

### The sync lane and `git fetch` — recorded, not papered over

`git` is now an allow-list of LOCAL verbs, and **`git fetch` is refused**, along
with `pull`, `push`, `clone` and `ls-remote`. `git merge` IS allowed — it is
purely local — so the sync lane can still merge. Where the objects come from:

- the sync lane merges a ref that is **already in this worktree's object store**
  (all worktrees of this repo share one), or
- **the orchestrator fetches for it** from outside the sealed environment, or
- the lane merges from the owner's worktree path directly.

A lane that finds it genuinely needs a fetch asks the orchestrator; it does not
widen the guard.

### Ceilings after round 4

Rows 1–7 of the round-3 table stand unchanged **except row 3**, which is
rewritten below. The eleven residues the reviewer classified deliberate-only in
round 4 stay as they were recorded there.

| # | Ceiling | The compensating rail, and why it is enough |
|---|---|---|
| 3 | **A caller's `NODE_OPTIONS` prefix still removes the guard from `tsx` and a bare `node`.** Node honours that one variable, so a prefix REPLACES the `--require` and there is no rail below it for a non-tree-keyed launcher. Measured, still true after round 4: `. env.sh && NODE_OPTIONS="--max-old-space-size=9216" npx tsx -e '<net.connect 10.0.0.123:5599>'` → `guard installed = false` / `CONNECTED TO LAN SINK`. | **Deliberate-only now, because all three reasons to type it are gone.** (a) The heap flag is inside `QA_NODE_OPTIONS`, above the repo's build and local-gate numbers, so no lane needs a bigger one. (b) `qa.sh tsc`/`qa.sh node`/`qa.sh tsx` and `npm run qa:tsc`/`qa:node`/`qa:tsx` force the guard back on **even with a prefix already set** (measured). (c) The rule is the first heading in this document, in bold, with the one-line check beside it. The four tree-keyed launchers — `next`, `playwright`, `vitest` and the shared DB rails — refuse or re-arm regardless of what the shell did. What remains is a person typing a prefix in front of `npx tsx`, having been told three times not to, which is the same class as `unset NODE_OPTIONS`. |
| 8 | **`docker exec` into a `ripple-qa-*` container is still arbitrary command execution**, in both spellings (`docker exec` and `docker container exec`). | Unchanged from round 3 row 5: those containers sit on `qa-internal` with IP masquerade off and have no route off this box. Round 4 only made the two spellings judge identically. |
| 9 | **The git allow-list is a list of verb NAMES, not of what a verb can do.** `git commit`, `git apply` and `git checkout` write to this worktree. | That is the point — the lane has to be able to work. Nothing on the list opens a socket, and `GIT_SSH_COMMAND`/`GIT_PROXY_COMMAND` are pointed at `/usr/bin/false` in `env.sh` and in every child env the guard builds, so a transport that shells out dies before it opens one. |

---

## 15. Round 5 — the Playwright CLI, and the last two presence-vs-fact residues

The same reviewer ran a fifth pass against the round-4 fix and confirmed all
three round-4 closures. **One** residue was mistake-reachable — and it was the
worst-shaped one yet, because the owner's own global `CLAUDE.md` *instructs* a
hunter to type the command: *"when you change UI, capture the changed state
(`npx playwright screenshot --viewport-size=1440,900 <url> shot.png`)"*. Two
further residues the reviewer classified deliberate-only are closed here as well,
since both are the last copies of mistakes earlier rounds already removed
elsewhere. Every measurement below is from this box, against a LAN sink on
`10.0.0.123` (HTTP `:5811`, TCP `:5812`) that logs what actually arrived, and a
loopback page on `http://localhost:4199/`.

| # | What escaped, and the command that proved it | What closed it, and the command that proves it |
|---|---|---|
| L1 | **THE PLAYWRIGHT CLI WAS NOT RAILED, AND IT IS THE ONE PLAYWRIGHT COMMAND THE OWNER'S BRIEF TELLS A HUNTER TO TYPE.** Measured from a fully sealed shell, with `[qa-preflight] sealed: … playwright railed …` printed twice in the very same process: `. scripts/qa/infra/env.sh && npx playwright screenshot --browser chromium https://example.com out.png` → `Navigating to https://example.com` / `Capturing screenshot` / `exit=0`, and `out.png` was **16577 bytes of the real example.com page**. Against the LAN sink: `npx playwright screenshot --browser chromium http://10.0.0.123:5811/pw-before` → the sink logged `02:39:27 HTTP GET /pw-before from 10.0.0.123` — real egress to a NON-LOOPBACK address out of a guarded process. **Root cause:** `PLAYWRIGHT_MODULE_FILE` matched only `…/playwright(-core)/index.js`, and the CLI never loads it. `node_modules/playwright/cli.js` → `playwright/lib/program.js` → `playwright-core/lib/coreBundle.js`, a single bundled file whose internal `playwright = createInProcessPlaywright()` is what `lookupBrowserType()` hands `screenshot`/`pdf`/`open`/`codegen`/`cr`/`ff`/`wk`. `playwright-core/index.js` is literally `require('./lib/coreBundle').inprocess.playwright` — the same object by a route the CLI does not take, so **neither** of round 3's two layers was applied: no dead loopback proxy in `launch()`, no `route('**/*')` abort. **Aggravating:** the hunter has positive evidence they are sealed, and `qa.sh`'s `playwright` verb was hardcoded to `npx playwright test`, so `qa.sh playwright screenshot …` died in `loadConfig` — the documented flow left the bare form as the only way to capture a page. | **Two rails, one per level.** (a) **In-process:** the module hook now also matches `playwright-core/lib/coreBundle.js` and rails `exports.inprocess.playwright`, so the CLI's own `launch()` gets the dead loopback proxy and its `newContext()` gets the aborting route. (b) **Child level:** `assertPlaywrightCliLocal()` vets the CLI's argv — `screenshot/pdf/open/codegen/cr/ff/wk/show-trace` with any argument that resolves to a non-loopback destination (or `:3000`) is refused **before a browser is launched**, in every spelling (`playwright …`, `npx playwright …`, `node …/playwright/cli.js …`), including a bare host the CLI would prepend `http://` to and a `--proxy-server=<url>` value. Measured after, same sealed shell: `npx playwright screenshot --browser chromium https://example.com out.png` → `⛔ qa-preflight refused "playwright screenshot https://example.com" — https://example.com is not a loopback QA destination.`, **no PNG**; the sink variant and `playwright codegen`/`open` at the sink → the same refusal and **the sink log is unchanged**. Layer (a) alone, proven where layer (b) cannot reach (`node node_modules/playwright/cli.js screenshot … https://example.com`, no child check in play) → `Error: net::ERR_BLOCKED_BY_CLIENT at https://example.com/`, no PNG, sink silent. **Controls:** `npx playwright screenshot --browser chromium http://localhost:4199/ after-loop.png` → `Capturing screenshot`, 13385 bytes, and the PNG renders the loopback page; the `127.0.0.1` spelling works identically. |
| L2 | **`docker exec` could be pointed at the owner's `ripple-v2-db` by a FLAG VALUE beginning `ripple-qa-`.** `dockerContainerArg()` did `after.find(a => !a.startsWith("-"))` — the first non-dash WORD, not the container operand — so a value consumed by a preceding flag was read as the container. Measured through `assertChildAllowed`, **classification only, never executed**: `docker ["exec","--user","ripple-qa-decoy","ripple-v2-db","psql"]` → **PASSED**, while `docker ["exec","ripple-v2-db","psql"]` → refused. Deliberate-only (it takes a crafted argument, not a typo) and it lands no lower than ceiling 8 — but it is one line of parsing. | The container is the first **POSITIONAL** after the verb, with flag values skipped from a **per-verb** table (`-e --env --env-file -u --user -w --workdir --detach-keys` on `exec`; `-t --time -s --signal` on `stop`/`restart`; `-s --signal` on `kill`; `-n --tail --since --until` on `logs`; `--checkpoint --checkpoint-dir --detach-keys` on `start`). Per-verb because **`-t` is a boolean on `exec` (tty) and a value on `stop` (timeout)** — one flat set would have refused the ordinary `docker exec -it ripple-qa-minio sh`. All twelve crafted spellings now → `"docker exec ripple-v2-db" is refused — a docker container subcommand may only target a ripple-qa-* container`, and so does `docker cp ripple-v2-db:/etc/passwd`. **Controls, all still passing:** `docker exec ripple-qa-minio sh -c 'echo hi'`, `-it`, `-u root`, `-w /app`, `-e VAR=1`, `docker container exec ripple-qa-redis redis-cli ping`, `docker stop -t 5 ripple-qa-redis`, `docker cp ripple-qa-minio:/etc/hosts /tmp/h`, `docker ps`. The whole round-4 L3 list (19 refusals, 19 controls) was re-run and is unchanged. |
| L3 | **`createdb-lane.sh` and `reset-lane-db.sh` re-sourced `env.sh` on `if [ -z "${QA_GUARD:-}" ]` — PRESENCE of `QA_GUARD`, the exact predicate round 4 replaced in `next.config.ts` with the installed FACT.** `env.sh` exports `QA_GUARD`, so in a sourced shell the re-source was skipped and the script handed its `npx tsx lane-db.mts` child whatever `NODE_OPTIONS` the caller had. Measured, sourced shell (`QA_GUARD present = true`): `NODE_OPTIONS="--max-old-space-size=9216" scripts/qa/infra/createdb-lane.sh round5probe` → **0** guard banners in the whole run; `… reset-lane-db.sh round5probe` → its drop step printed `ripplev2_qa_round5probe does not exist — nothing to drop` with **no banner**, i.e. it reached the lane Postgres unguarded. | Both scripts source `env.sh` **unconditionally** — and since `env.sh` sets `NODE_OPTIONS="$QA_NODE_OPTIONS"` on every source, sourcing every time *is* the fact-check. It re-derives `DATABASE_URL` to the same server and `lane-db.mts` rewrites the path to `ripplev2_qa` regardless, so nothing else changes. Same two commands → `guard lines: 3` and a banner ahead of every step. |

### Found while closing L1: the one documented Playwright door was dead

`qa.sh playwright --list` did not list a test. `playwright.config.ts` reached the
guard with `createRequire(import.meta.url)`, and playwright transpiles this
repo's `.ts` config and loads the result as **CommonJS** (`package.json` declares
no `"type": "module"`), where `import.meta` is a **parse** error:

```
SyntaxError: Cannot use 'import.meta' outside a module
  at .../playwright.config.ts:61
```

Fail-closed, so it was never a leak — but a dead door is exactly what leaves the
bare CLI as the only way to capture a page, which is the escape above. The guard
path is now built from `qaWorktreeRoot()` (new export in
`scripts/qa/guard/qa-worktree.ts`), which is valid in both module systems.
Measured after: `scripts/qa/infra/qa.sh playwright --list` → **`Total: 163 tests
in 31 files`**, the same count round 3 recorded.

### Ceilings after round 5

Rows 1–2 and 4–9 stand unchanged. Row 3 stands as round 4 rewrote it. New rows:

| # | Ceiling | The compensating rail, and why it is enough |
|---|---|---|
| 10 | **The Playwright rail is keyed to a FILE PATH inside `playwright-core`.** `playwright-core/lib/coreBundle.js` is a bundling detail of this version; a Playwright upgrade that moves or renames the seam removes the in-process rail silently, exactly as `index.js` did. | `scripts/qa/guard/__tests__/qa-preflight.test.ts` runs the **real CLI** against a loopback page that 302s to `https://example.com/` and fails if the browser is not blocked — so an upgrade that unrails the CLI turns the suite red rather than the environment porous. The child-argv rail (layer b) is version-independent and stays under it. |
| 11 | **The CLI argv rail knows the launchers it knows.** `playwright`, `npx playwright`, `pnpm/yarn/bunx playwright` and `node …/playwright/cli.js` are recognised; a launcher spelled another way (a shell alias resolved elsewhere, a copied `cli.js`) reaches only layer (a). | Layer (a) is the one that does not care how the process was started: any process that loads playwright's own bundle gets the dead proxy and the aborting route. The argv rail exists to make the refusal *legible* and to stop the browser before it launches, not to be the only deny. |
| 12 | **`docker exec` flag parsing is a table of the flags docker has today.** A new value-taking flag on a container subcommand would shift the operand by one word. | It fails **CLOSED**: the parse then lands on the flag's value, which is not a `ripple-qa-` name, so the call is refused with the wrong name in the message rather than allowed. The failure mode is a confusing refusal, never a pass. |

---

## 16. Running lanes in parallel

Round 6. Before this, "a lane" was a database name: one app owned 3100, one stub
owned 4100 with **global** knobs, and every lane's pidfiles and logs shared one
flat directory. Two hunters could not work at once — arming
`rapidapi.status=402` for one changed what the other's app saw, and `down.sh`
killed whichever app's pidfile it found. A lane is now three values and
everything else is derived from them.

| Knob | Default | What it decides |
|---|---|---|
| `QA_LANE` | *(empty)* | the database `ripplev2_qa_<lane>`, and `/private/tmp/ripple-qa/<lane>/` for pidfiles and logs. Empty = the shared `ripplev2_qa` and the directory `default`. |
| `QA_PORT` | `3100` | the app. `QA_ORIGIN`, `PORT`, `NEXTAUTH_URL`, `NEXT_PUBLIC_APP_URL` and `BASE_URL` all come from it. |
| `QA_STUB_PORT` | `4100` | this lane's own stub. `QA_STUB_BASE`, `POST_FOR_ME_API_BASE`, `DISCORD_API_BASE` and `SUPABASE_URL` all come from it, and the guard rewrites every known third-party host to it. |

Also derived: `QA_DIST_DIR=.next-qa-<lane>` — see §12, Next 16 refuses a second
`next dev` out of one build directory — and, since round 7, **`QA_REDIS_PORT`
and this lane's own Redis container**:

| Derived | From | Value |
|---|---|---|
| `QA_REDIS_PORT` | `QA_PORT` | `63801 + (QA_PORT - 3100)` — so 3100→63801, 3105→63806, 3106→63807 |
| `REDIS_URL` | `QA_REDIS_PORT` | `redis://127.0.0.1:$QA_REDIS_PORT` |
| `QA_REDIS_CONTAINER` | the lane | `ripple-qa-redis` at 63801, else `ripple-qa-redis-<lane>` |

`up.sh` creates that container on first use (`redis:7 --save '' --appendonly no`,
on the `qa-internal` no-egress bridge, published on `127.0.0.1:$QA_REDIS_PORT`
only) and `down.sh <lane> --containers` stops it. **A hunter still types only
the three lane values** — this is output, never input.

⚠️ **Derived, never prefixed.** `env.sh` loads `.env.qa` under `set -a`, so a
caller's `REDIS_URL=… some-command` prefix is silently overwritten. Measured: a
probe passed `redis://127.0.0.1:63801/5` on the command line and the process
read `redis://localhost:63801`. Same shape as the `NODE_OPTIONS` trap in §9,
different variable.

### The commands a hunter types

```sh
cd .claude/worktrees/v2-qa

# ── UP. Creates ripplev2_qa_alpha from the seeded template on first run. ──
QA_LANE=alpha QA_PORT=3101 QA_STUB_PORT=4101 scripts/qa/infra/up.sh

# Keep the three values together — every command in the lane needs them. The
# lazy way is one line at the top of the shell:
export QA_LANE=alpha QA_PORT=3101 QA_STUB_PORT=4101

# ── RESET THE LANE DATABASE (between rounds) — drops, re-clones, and clears
#    THIS lane's stub knobs. A finding reproduced on a dirty lane is not
#    reproduced. ──
scripts/qa/infra/reset-lane-db.sh alpha

# ── ARM A KNOB on this lane's stub. Nothing reaches another lane. ──
curl -fsS -X POST -H 'content-type: application/json' \
  -d '{"resend":{"status":503},"pfm":{"publishStatus":429,"retryAfter":30}}' \
  http://localhost:4101/qa/knobs
curl -fsS http://localhost:4101/qa/knobs            # what is armed now

# ── READ THE RECORDED CALLS — method, path, query and body, in order. ──
curl -fsS http://localhost:4101/qa/recorded | jq '.count, .recorded[-5:]'
curl -fsS -X POST http://localhost:4101/qa/reset    # knobs + recordings

# ── RUN SOMETHING IN THE LANE (never a bare npx — §9). ──
scripts/qa/infra/qa.sh vitest -c vitest.qa.config.ts __tests__/qa/boosted
scripts/qa/infra/qa.sh tsx scripts/qa/infra/isolation-proof.mts
scripts/qa/infra/qa.sh playwright e2e/some.spec.ts

# ── DOWN. Only this lane; every other lane keeps answering. ──
scripts/qa/infra/down.sh alpha
scripts/qa/infra/down.sh alpha --containers         # …and THIS lane's ripple-qa-redis-alpha
# ⚠️ For a NAMED lane, --containers stops only that lane's Redis. The shared
#    ripple-qa-{db,redis,minio} are stopped only by the DEFAULT lane's
#    `down.sh --containers`, once every lane is down. Before round 7,
#    `down.sh alpha --containers` stopped ripple-qa-db for EVERYBODY — one
#    hunter tidying up took every other lane's database out from under it.
```

### The worker: opt-in per lane, and EVERY lane may have one (round 7)

```sh
QA_LANE=ra QA_PORT=3105 QA_STUB_PORT=4105 QA_WORKER=1 WORKER_ROLES=publish \
  scripts/qa/infra/up.sh
QA_LANE=rb QA_PORT=3106 QA_STUB_PORT=4106 QA_WORKER=1 WORKER_ROLES=publish \
  scripts/qa/infra/up.sh
```

**There is still no per-lane BullMQ prefix.** `getQueuePrefix()`
(`lib/redis-connection.ts`) returns `bull-dev` for every non-production
environment and reads no env var; `getKeyPrefix()` (`lib/redis-namespace.ts`)
returns `dev:` the same way. Those two files' own headers say why they are not
casually edited — a producer/consumer disagreement is a job that vanishes
silently — and adding a knob is an app-code change this environment deliberately
does not make (§12). Round 6 therefore made the worker opt-in for ONE lane.

Round 7 separates the keyspace **without touching `lib/`**, by giving each lane
its own Redis SERVER. `up.sh` no longer warns about another lane's worker; that
warning would now be false.

#### ⛔ The obvious fix does not work, and it fails silently

A Redis logical database (`redis://…:63801/5`) looks like it should do this, and
the guard would accept it. It does not. `getRedisConnection()` **does not hand
the URL to ioredis** — it parses the URL and rebuilds an options object field by
field, and `db` is not one of the fields it copies:

```ts
const parsed = new URL(url);
return {
  host: parsed.hostname,
  port: Number(parsed.port) || 6379,
  password: parsed.password || undefined,
  username: parsed.username || undefined,
  tls: parsed.protocol === "rediss:" ? {} : undefined,
};
```

Measured through the app's own producer, twice:

```
REDIS_URL            = redis://127.0.0.1:63801/5
new URL().pathname   = /5   <- the db index is RIGHT THERE
getRedisConnection() = {"host":"127.0.0.1","port":63801}
has 'db' key?        = false
ENQUEUED jobId       = dbprobe-1788606581024  (asked for db 5)

redis-cli -p 63801 -n 5 keys 'bull-dev:*'  ->  (empty)
redis-cli -p 63801 -n 0 keys 'bull-dev:*'  ->  bull-dev:publish-post:dbprobe-1788606566778
                                               bull-dev:publish-post:dbprobe-1788606581024
```

Both jobs asked for db 5; both landed in db 0. It would have been **worse than
useless**: the app has two client shapes, and only one honours the path —

| Shape | Sites | Honours `/db`? |
|---|---|---|
| `new IORedis(url, {…})` | `rate-limit.ts`, `oauth-state.ts`, `oauth-connect-start.ts`, `oauth-pfm-pending-attach.ts`, `two-factor-store.ts`, `portfolio/rate-limit.ts`, `drive/access-token.ts` | **yes** |
| `new IORedis({ …parsedOpts })` | `redis-connection.ts` (all BullMQ), `cron-lock.ts`, `redis-pubsub.ts`, `worker-heartbeat.ts`, `alerts/throttle.ts` | **no** |

The rate limiters and OAuth state would have split while every worker stayed on
db 0 — lanes that LOOK isolated and are not.

`port` **is** a field `getRedisConnection()` copies. Hence a server per lane.

#### The guard follows the lane

`qa-preflight.cjs`'s `REDIS_URL` assertion is no longer the literal `63801`. It
now requires a loopback host **and** a port equal to `QA_REDIS_PORT` from the
environment, and **fails closed when `QA_REDIS_PORT` is unset** — unset means the
environment was not assembled by `env.sh`, and guessing a port is exactly how a
lane ends up calling another lane's Redis "the QA Redis". The loopback check
fires independently of the knob, so the production Redis is still refused either
way. The sealed banner names the lane's port: `redis=:63806`.

### Proof — two lanes, measured

```
$ QA_LANE=alpha QA_PORT=3101 QA_STUB_PORT=4101 scripts/qa/infra/up.sh
$ QA_LANE=beta  QA_PORT=3102 QA_STUB_PORT=4102 scripts/qa/infra/up.sh

GET http://localhost:3101/  -> HTTP 200
GET http://localhost:3102/  -> HTTP 200

alpha  [qa-preflight] sealed: db=ripplev2_qa_alpha redis=:63801 origin=http://localhost:3101 … known hosts -> http://localhost:4101
beta   [qa-preflight] sealed: db=ripplev2_qa_beta  redis=:63801 origin=http://localhost:3102 … known hosts -> http://localhost:4102

$ ls -d .next-qa-*
.next-qa-alpha
.next-qa-beta

# a knob armed on ALPHA does not reach BETA
$ curl -X POST -d '{"resend":{"status":503},"discord":{"status":429}}' :4101/qa/knobs
alpha knobs: resend=503 discord=429
beta  knobs: resend=None discord=None
POST :4101/resend/emails -> 503   POST :4102/resend/emails -> 200

# down.sh stops ONE lane
$ scripts/qa/infra/down.sh alpha
stopped qa-app (pid 88324) in lane alpha
stopped qa-stubs (pid 88322) in lane alpha
  :3101 -> HTTP 000     :4101 -> HTTP 000
  :3102 -> HTTP 200     :4102 -> HTTP 404   ← beta untouched
```

The isolation proof runs per lane and follows the lane's stub port:

```
$ QA_LANE=beta QA_PORT=3102 QA_STUB_PORT=4102 \
    scripts/qa/infra/qa.sh tsx scripts/qa/infra/isolation-proof.mts
  PASS  STUBBED api.resend.com  — -> http://localhost:4102/resend/emails
  …
  PASS  REFUSED DATABASE_URL on the owner's Postgres server, port 5433, whatever the name
  PASS  REFUSED QA_STUB_BASE pointed off this box
ISOLATION PROOF GREEN
```

And one worker job round-tripped inside lane beta — producer → the lane's
Redis → the lane's worker → the lane's database:

```
ENQUEUED jobId=qa-roundtrip-1788604952075 queue=publish-post prefix=bull-dev
         data={"scheduledPostId":"qa-post-api-scheduled"}

completed=1  failed=0
completed job: qa-roundtrip-1788604952075  finishedOn=1788604952113

worker.log: [worker] Stale job qa-roundtrip-1788604952075 for post
            qa-post-api-scheduled — newer job qa-job-api-scheduled exists, aborting
```

(the abort is correct — the seeded post already carries `publishJobId =
qa-job-api-scheduled`), and the same worker's sweeps wrote 12 recorded calls to
**beta's** stub on 4102 (google-oauth token, sheets read, sheets append) while
alpha's stub on 4101 stayed at its own count.

### Round 7 — TWO lanes, two workers, measured

```
$ QA_LANE=ra QA_PORT=3105 QA_STUB_PORT=4105 QA_WORKER=1 WORKER_ROLES=publish scripts/qa/infra/up.sh
creating ripple-qa-redis-ra on 127.0.0.1:63806
lane         : ra
lane redis   : ripple-qa-redis-ra on 127.0.0.1:63806
lane database: ripplev2_qa_ra

$ QA_LANE=rb QA_PORT=3106 QA_STUB_PORT=4106 QA_WORKER=1 WORKER_ROLES=publish scripts/qa/infra/up.sh
creating ripple-qa-redis-rb on 127.0.0.1:63807
lane         : rb
lane redis   : ripple-qa-redis-rb on 127.0.0.1:63807
lane database: ripplev2_qa_rb
```

Each worker's own banner names its own Redis port — no warning, both running:

```
ra/worker.log:1  [qa-preflight] sealed: db=ripplev2_qa_ra redis=:63806 origin=http://localhost:3105 …
rb/worker.log:1  [qa-preflight] sealed: db=ripplev2_qa_rb redis=:63807 origin=http://localhost:3106 …
```

A `publish-post` job enqueued from **ra** through `lib/queue`, and the reverse:

```
$ (lane ra)  lane = ra  redis = redis://127.0.0.1:63806
             connection = {"host":"127.0.0.1","port":63806}  prefix = bull-dev
             ENQUEUED = RA-ONLY-1788606948 queue=publish-post

ra/worker.log  grep RA-ONLY-1788606948 -> 2 lines
   [worker] Post RA-ONLY-1788606948 not found (deleted?) — skipping
   [worker] Job RA-ONLY-1788606948 completed
rb/worker.log  grep RA-ONLY-1788606948 -> 0 lines      ← rb never saw it

$ (lane rb)  lane = rb  redis = redis://127.0.0.1:63807
             connection = {"host":"127.0.0.1","port":63807}  prefix = bull-dev
             ENQUEUED = RB-ONLY-1788606965 queue=publish-post

rb/worker.log  grep RB-ONLY-1788606965 -> 2 lines
   [worker] Post RB-ONLY-1788606965 not found (deleted?) — skipping
   [worker] Job RB-ONLY-1788606965 completed
ra/worker.log  grep RB-ONLY-1788606965 -> 0 lines      ← ra never saw it
```

(`Post … not found` is correct and is not the point — no such row was seeded.
The point is WHICH worker claimed the job.)

The two keyspaces. The queue-structure key NAMES are identical on both servers —
same `bull-dev` prefix, same queues — which is exactly why one shared server did
not work. What is disjoint is the **jobs**, because the servers are separate:

```
$ redis-cli -p 63806 keys 'bull-dev:*'      $ redis-cli -p 63807 keys 'bull-dev:*'
  …                                           …
  bull-dev:publish-post:meta                  bull-dev:publish-post:meta
  bull-dev:publish-post:RA-ONLY-1788606948    bull-dev:publish-post:RB-ONLY-1788606965
  …                                           …

$ redis-cli -p 63807 exists bull-dev:publish-post:RA-ONLY-1788606948  ->  0
$ redis-cli -p 63806 exists bull-dev:publish-post:RB-ONLY-1788606965  ->  0
```

Down, and each lane took only its own container:

```
$ scripts/qa/infra/down.sh ra --containers
stopped qa-app (pid 12589) in lane ra
stopped qa-worker (pid 12591) in lane ra
stopped qa-stubs (pid 12586) in lane ra
stopped ripple-qa-redis-ra (lane ra's own Redis)
(ripple-qa-db, ripple-qa-redis and ripple-qa-minio are SHARED — left running.)

$ scripts/qa/infra/down.sh rb --containers      … stopped ripple-qa-redis-rb …

  :3105 -> 000  :3106 -> 000  :4105 -> 000  :4106 -> 000
  redis :63806 -> Connection refused   :63807 -> Connection refused
  redis :63801 -> PONG                 ← the base lane's, untouched
  docker ps: ripple-qa-db  ripple-qa-minio  ripple-qa-redis
```

Gates, same round:

```
$ scripts/qa/infra/qa.sh vitest scripts/qa/guard/__tests__/qa-preflight.test.ts
 Test Files  1 passed (1)
      Tests  167 passed (167)

$ QA_LANE=ra QA_PORT=3105 QA_STUB_PORT=4105 WORKER_ROLES=publish \
    scripts/qa/infra/qa.sh tsx scripts/qa/infra/isolation-proof.mts
  PASS  this lane's QA Redis on :63806 answers PING under the guard
  PASS  the guard REFUSES to start with the production REDIS_URL — port + loopback assertion
  PASS  the production Redis host is remote, and this lane's is loopback:63806
ISOLATION PROOF GREEN            (real exit code 0)
```

⚠️ **`qa-preflight.test.ts` must be run in the BASE lane.** It hardcodes the
stub port `4100`, so under `QA_STUB_PORT=4105` its rewrite case fails on
`4105 !== 4100`. That is the test being lane-agnostic, not a regression —
`scripts/qa/infra/qa.sh vitest …` with no lane values is the way to run it.

### Lane knobs a hunter sets (2026-10-29)

**`WORKER_ROLES` is yours.** Export it before `up.sh` / `qa.sh` and it wins over
the `.env.qa` default (`publish`). Before 2026-10-29 `env.sh` sourced `.env.qa`
under `set -a` *after* reading the caller's value, so
`WORKER_ROLES=housekeeping up.sh` silently ran a `publish` worker. Unset or empty
still falls back to `.env.qa`; the guard still refuses a value that means ALL
roles. Check the banner: `roles=housekeeping`.

**ffmpeg needs no flags.** The guard allows the lockfile-pinned
`node_modules/@ffmpeg-installer/<platform>-<arch>/ffmpeg` exactly as it allows
the pinned ffprobe: that one real file in this worktree's `node_modules`, the
installed `package.json` matching the lockfile version, not a symlink, owned by
you. So do **not** set `QA_CHILD_ALLOW=ffmpeg FFMPEG_PATH=/opt/homebrew/bin/ffmpeg`
— that runs the Homebrew binary with no argument rail at all. Measured: a
`QA_LANE=qainfra` lane with `QA_WORKER=1 WORKER_ROLES=housekeeping` and neither
variable set rendered a real `video-filmstrip` job (`{"ok":true,…,"frames":20}`,
sprite present in MinIO).

**What the pinned ffmpeg may run: the worker's argv, token for token.**
`FFMPEG_SHAPES` in `scripts/qa/guard/qa-preflight.cjs` is an exact-shape
allow-list built from the real call sites (filmstrip frame + tile, cover crop,
ASR extract + split, Instagram remux + re-encode, lesson transcode + remux).
Only numeric parameters are free. Every `-i` must be an existing local file (or
a `%0Nd` frame pattern) and every output an absolute path, both inside this
worktree or the temp dir as it was when the guard loaded; each `-i` gets
`-protocol_whitelist file,pipe`. Anything else is refused before ffmpeg starts —
`-filter_complex`, `-filter_complex_script`, `-filter_script`, `-f lavfi`,
`-f tee`, `-attach`, `amovie=`/`movie@x=`, a no-slash `http:host:port/x`,
`unix:` outputs, outputs outside those dirs. ⚠️ A NEW ffmpeg call site is refused
in QA until its shape is added there; `scripts/qa/guard/__tests__/qa-ffmpeg-shapes.test.ts`
builds every shape from the real code and fails when a call site drifts.

⛔ The first version of this rail (2026-10-29, `e3d920475`) was a DENYLIST. An
independent verifier reached a loopback listener through it with
`-filter_complex "amovie='http\:127.0.0.1\:<port>/a.mp3'"`, a named
`movie@x=`, and a `-filter_complex_script` file: filtergraph sources open their
own inputs, so the whitelist in front of `-i` never applies to them.

**The rail follows the binary, not the path.** A hard link (same dev+ino) or a
byte-identical copy (same size, then same sha256) of the pinned ffmpeg or
ffprobe is railed wherever it sits — including `node_modules/.bin/`, which the
allow-list admits by path. A copy anywhere outside `node_modules` is refused
outright (the name `ffmpeg` is not on the allow-list). Ceilings, stated: the
pinned binary itself is not hashed against anything external (the lockfile's
sha512 is of the npm tarball, not of the extracted file), and a MODIFIED copy is
a different binary that the ordinary allow-list judges — which still admits any
file under `node_modules/.bin/` or a toolchain package directory (the round-3
ceiling: `node_modules` is user-writable).

### Media in a lane's browser — the CSP and the S3 host

Two app facts, neither changed for QA:

1. The production CSP (`middleware.ts`: `connect-src 'self' https:`,
   `img-src 'self' data: https:`, `media-src 'self' https: blob:`) blocks the
   browser's presigned PUT to MinIO on `http://localhost:9000`. The upload dies
   as `TypeError: Failed to fetch`.
2. `getPublicUrl` has no `MEDIA_CDN_URL` in a lane, so every read URL is
   `https://ripple-qa.s3.<region>.amazonaws.com/<key>`. The guard's browser
   rail aborts that host, so images, video and the filmstrip never load.

**The recipe (measured 2026-10-29):** `bypassCSP: true` on the context, plus a
route that serves the S3 host from MinIO through the app's own signed client:

```ts
// in a spec run by `scripts/qa/infra/qa.sh playwright …`
import { downloadFile } from "@/lib/storage";
test.use({ bypassCSP: true });
test.beforeEach(async ({ context }) => {
  await context.route(/^https:\/\/ripple-qa\.s3\.[^/]+\.amazonaws\.com\//, async (route) => {
    const key = decodeURIComponent(new URL(route.request().url()).pathname.slice(1));
    let blob: Blob;
    try { blob = await downloadFile(key); }
    catch { return route.fulfill({ status: 404, headers: { "access-control-allow-origin": "*" } }); }
    await route.fulfill({
      status: 200,
      contentType: blob.type || "application/octet-stream",
      body: Buffer.from(await blob.arrayBuffer()),
      headers: { "access-control-allow-origin": "*" },
    });
  });
});
```

Playwright runs the newest route first, so this one answers the S3 host and
the guard's `**/*` catch-all still aborts every other non-loopback request.

Measured with `chromium.launch()` + `browser.newContext({ bypassCSP })` under
`qa.sh tsx` (the guard rails that context), on a loopback page that sends the
production CSP lines (the `@playwright/test` fixture form above was not run):

```
bypassCSP=false: {"put":"ERR Failed to fetch","get":"404 not in MinIO"}
bypassCSP=true:  {"put":200,"get":"200 hello-from-browser"}
```

**Why not `MEDIA_CDN_URL=http://127.0.0.1:9000/ripple-qa`.** `isValidMediaCdnOrigin`
accepts it (dotted host), but the MinIO bucket has no anonymous-read policy
(`curl` on a real key: `403`), the CSP still blocks `http:` images without
`bypassCSP`, and it changes every server-side media URL in the lane (the URLs
sent to the PFM stub, stored cover paths), so findings would not match
production. Use the route.

### How many lanes this box takes: FOUR, and memory is the ceiling

Four lanes (alpha 3101/4101, beta 3102/4102, gamma 3103/4103, delta 3104/4104),
each on its own clone database, held for two minutes. The owner's dev server on
:3000 and other agents were running throughout.

```
--- BEFORE (one lane) ---
 load averages: 2.36 3.42 4.00
 PhysMem: 56G used (4641M wired, 7021M compressor), 6876M unused.
 next-dev processes: 2

--- ALL FOUR UP (t+0) ---
 load averages: 2.46 3.40 3.99
 PhysMem: 62G used (4814M wired, 7021M compressor), 1354M unused.
 next-dev processes: 8
   app :3101 -> 200   app :3102 -> 200   app :3103 -> 200   app :3104 -> 200
   stub :4101 {"ok":true}  :4102 {"ok":true}  :4103 {"ok":true}  :4104 {"ok":true}

t+ 30s  load=2.62 3.34 3.94  apps: 3101=200 3102=200 3103=200 3104=200
t+ 60s  load=2.58 3.26 3.89  apps: 3101=200 3102=200 3103=200 3104=200
t+ 90s  load=2.18 3.10 3.81  apps: 3101=200 3102=200 3103=200 3104=200
t+120s  (see below)

--- AFTER 2 MINUTES OF FOUR LANES ---
 load averages: 2.66 3.14 3.80
 PhysMem: 62G used (4791M wired, 7020M compressor), 931M unused.
 next-dev processes: 8
 swap: total 1024.00M  used 282.00M   ← unchanged from BEFORE; nothing paged out
```

**The honest reading.** CPU is not the constraint: load went 2.36 → 2.66 across
three extra lanes, and every app answered 200 at every poll. **Memory is.** Free
memory went 6876 MB → 931 MB, about **2 GB per lane** (a `next dev` pair plus a
stub; beta also carried a worker). Four fit, with 931 MB spare and swap
unchanged — so four is the measured ceiling, not a comfortable number. **Three
lanes is the number to plan on**, and a fourth is fine for a short round if
nothing else large starts. A fifth was not tried and is not recommended on the
evidence above.
