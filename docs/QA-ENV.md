# V2 launch QA environment

The sealed environment for the pre-launch QA campaign, and the record of the tree
it runs against. Lane W (this document) pins the base and proves the worktree is
its own island. The later lanes fill in the sections marked **TBD by lane**; a
section that still says TBD is a section nothing has proven yet, and no hunter may
start against it.

## 1. Base and branch (Lane W — done)

| | |
|---|---|
| Base SHA | `f2a2786a2b4ffc9130ca93f901639469b145c044` |
| Base subject | `fix(inspiration): the Ripple agent answers when the embedding endpoint will not embed` |
| Cut from | `v2/catchup` HEAD at campaign start, the **committed** SHA — never the working tree |
| QA branch | `v2/qa` |
| QA worktree | `.claude/worktrees/v2-qa` |

The branch is cut from a committed SHA on purpose. `v2/catchup` is checked out in
`.claude/worktrees/v2-lite-editing-lock`, which the owner is recording against and
which carries uncommitted edits (pricing flow, i18n landing catalogues, a seed
script). A worktree taken from that index would carry another lane's half-finished
work into every finding. **Every finding in this campaign names this SHA.**

Not under test at this SHA, and the launch report must say so: the sequential
onboarding rebuild (parked in scratchpad, including its
`creator_roadmap_mode_and_step_progress` migration, which the owner's local
`ripplev2` has *already applied* — expect `prisma migrate status` drift there and
nowhere else), typeform results, and anything landing after the cut. The campaign
re-runs its golden paths on the final launch SHA.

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

Ports and hosts. **TBD by the environment lane** except where marked done.

| Piece | QA value | Status |
|---|---|---|
| App origin | `http://localhost:3100` (`NEXTAUTH_URL`, `NEXT_PUBLIC_APP_URL`) | TBD |
| Owner's recording server | `http://localhost:3000` — **off limits**, never drive it | done |
| Postgres | `ripple-v2-db` on 5433; role `ripple_qa` with **no** rights on `ripplev2` | TBD |
| Hunt databases | `ripplev2_qa`, `ripplev2_qa_deploy`, `ripplev2_qa_<lane>` per hunter | TBD |
| Redis | own container `ripple-qa-redis`, redis:7 on **63801**, `--save '' --appendonly no` | TBD |
| Object storage | `ripple-qa-minio` on 9000/9001, bucket `ripple-qa`, via the existing `S3_ENDPOINT` + `S3_FORCE_PATH_STYLE` | TBD |
| Stub server | one process on **4100**: Sheets, Google token, Post-for-Me, Discord, Resend, Stripe, RapidAPI | TBD |
| Egress guard | `scripts/qa/guard/qa-preflight.cjs`, preloaded with `NODE_OPTIONS=--require` into dev server, worker, vitest and Playwright | TBD |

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

## 4. Isolation proof

**TBD by the environment lane.** Nothing else starts until a scripted negative run
shows each production host (sheets, oauth2, PFM, Discord, Resend, Stripe, RapidAPI,
Supabase), the production Redis host and the production DB host all throw under the
guard, and that the guard refuses database `ripplev2`, an unset `S3_ENDPOINT`, a
live-looking Stripe key and unset `WORKER_ROLES`.

## 5. Rules that hold for every lane

- Do not restart, drive or write to the owner's dev server on 3000, its database
  `ripplev2`, or any shared Redis. No `FLUSHALL`, no `KEYS`.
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
