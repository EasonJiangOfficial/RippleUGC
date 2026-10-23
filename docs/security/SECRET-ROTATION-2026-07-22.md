# Secret Rotation Runbook — 2026-07-22

> **SUPERSEDED for `ENCRYPTION_KEY` (2026-10-22).** This runbook names the
> deleted `Portfolio-builder` service and a 13-column inventory (6 models), and
> its "ENCRYPTION_KEY last, in a freeze window" ordering (sections E3/E4) no
> longer applies. The app now has a decrypt-only fallback key,
> `ENCRYPTION_KEY_PREVIOUS` (`lib/encrypt.ts`, `lib/email/unsubscribe.ts`), and
> `scripts/rotate-encryption-key.ts` covers 15 columns with compare-and-swap
> writes. Rotate `ENCRYPTION_KEY` with no freeze, in this order, on **every**
> carrier (Vercel and every Railway worker) before the next step:
>
> 0. Confirm every carrier runs a build that contains the dual-key change
>    (`lib/encrypt.ts` reads `ENCRYPTION_KEY_PREVIOUS`). Check the deployed
>    commit on Vercel and on each Railway worker; workers deploy separately. A
>    carrier on older code ignores PREVIOUS: after step 2 it would write NEW but
>    could not read any OLD row until the script finishes.
> 1. Set `ENCRYPTION_KEY_PREVIOUS=NEW` everywhere and redeploy. Hosts still
>    encrypt with OLD but can already read NEW.
> 2. Swap: `ENCRYPTION_KEY=NEW` and `ENCRYPTION_KEY_PREVIOUS=OLD` everywhere,
>    redeploy. Both keys read; new writes use NEW.
> 3. Run the script with that same env (it falls back to
>    `ENCRYPTION_KEY`/`ENCRYPTION_KEY_PREVIOUS`): `--dry-run`, then a real run.
>    The log names the env var each key came from. `raced` and `notCiphertext`
>    (ConnectedAccount.accessToken on META_DIRECT rows only) are expected and
>    not errors; `unexpectedPlaintext` anywhere else fails the run. Check that
>    `notCiphertext` is 3 (the META_DIRECT plaintext tokens on production); a
>    higher count needs a look before step 5. `raced` on
>    DriveWatchFolder is expected noise: an in-flight app refresh then misses
>    its own compare-and-swap, re-reads, and calls Google once more. No data is
>    lost. A "keys are backwards" warning on a first run means step 2 is not
>    done. If a host logs `ENCRYPTION_KEY_PREVIOUS is set but is not a
>    64-character hex key`, fix that value (often a trailing newline) first.
> 4. Verify: `--verify-only` must report `verifyFailed=0`.
> 5. Drop `ENCRYPTION_KEY_PREVIOUS` everywhere and redeploy. In a **leak**
>    rotation (the Railway incident), do this right after verify passes: while
>    PREVIOUS=OLD is set, whoever holds the leaked key can still forge
>    unsubscribe links, and ciphertext made with it still decrypts. Accept that
>    unsubscribe links emailed under OLD stop working (the Settings toggle still
>    works). Keep PREVIOUS longer only in a routine, no-leak rotation.
>
> Payout recipient fingerprints (`lib/payout/recipient-fingerprint.ts`) still
> use `ENCRYPTION_KEY` alone. The rest of this document is kept as history.

**Trigger:** 11 production secret **values** were printed into a local agent
transcript. Exposure is **local-machine transcripts only** (no known third-party
access). The owner authorized rotation. This runbook rotates every exposed
secret, ordered by blast radius.

**Exposed names (Railway service `Inspiration-Scraper`, project
`stellar-courtesy/production`):**
`APIFY_TOKEN`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`,
`CLAUDE_CODE_OAUTH_TOKEN`, `DATABASE_URL` (incl. DB password),
`DEEPGRAM_API_KEY`, `ENCRYPTION_KEY`, `GROQ_API_KEY`, `NEXTAUTH_SECRET`,
`OPENAI_API_KEY`, `POST_FOR_ME_API_KEY`.

---

## 0. Ground rules (read first)

- **Never echo a secret.** Every command below writes/reads values through
  **files or stdin**, never as a shell argument (argv is visible in `ps` and
  shell history). No `railway variable set KEY=<value>` — always `--stdin`.
- **Strip trailing newlines** when generating/saving a value — a stray `\n`
  silently corrupts the credential. Every generate/save command below pipes
  through `tr -d '\n'`.
- **Shred + scrub after each secret:** `rm -P <file>` (macOS secure delete) and
  clear the value from shell history (`history -d <n>`, or run the whole rotation
  in a shell started with `HISTFILE=/dev/null` / `setopt HIST_IGNORE_SPACE` and a
  leading space on each command).
- **This is a macOS operator machine** (`pbpaste`, `rm -P` assume that).
- **Order is by blast radius, low → high.** Do sections in order. `ENCRYPTION_KEY`
  is LAST and is coupled to the re-encryption migration.

### Platform ↔ secret matrix (reconstructed live, values-blind, 2026-07-22)

Which platform/service actually carries each name — update **only** these.
Railway = project `stellar-courtesy/production`. Three worker services:
`Inspiration-Scraper` (IS), `Scheduler-Poster` (SP), `Portfolio-builder` (PB).
(`Redis` is the datastore image and carries none of these.)

| Secret | Vercel `ripple-ugc` | IS | SP | PB |
|---|:--:|:--:|:--:|:--:|
| APIFY_TOKEN | ✓ | ✓ | — | — |
| AWS_ACCESS_KEY_ID | ✓ | ✓ | ✓ | ✓ |
| AWS_SECRET_ACCESS_KEY | ✓ | ✓ | ✓ | ✓ |
| CLAUDE_CODE_OAUTH_TOKEN | ✓ | ✓ | ✓ | ✓ |
| DATABASE_URL | ✓ | ✓ | ✓ | ✓ |
| DIRECT_URL | ✓ | — | ✓ | ✓ |
| DEEPGRAM_API_KEY | ✓ | ✓ | ✓ | — |
| ENCRYPTION_KEY | ✓ | ✓ | ✓ | ✓ |
| GROQ_API_KEY | ✓ | ✓ | ✓ | — |
| NEXTAUTH_SECRET | ✓ | ✓ | — | — |
| OPENAI_API_KEY | ✓ | ✓ | ✓ | — |
| POST_FOR_ME_API_KEY | ✓ | ✓ | — | ✓ |

### One-time setup

```bash
# Link the Railway CLI to the project ONCE (per shell/dir). Subsequent commands
# then only need --service. (railway 5.27.1 also accepts --project stellar-courtesy.)
railway link --project stellar-courtesy --environment production

# The Vercel CLI is already linked to project `ripple-ugc` in the repo root.
# Run all `vercel env …` commands from the repo root.
```

### The values-blind update helper (mental model for every third-party key)

```bash
# 1. Create the new key in the provider dashboard, COPY it.
# 2. Save it to a file WITHOUT it touching history/argv (paste buffer → file, no newline):
pbpaste | tr -d '\n' > /tmp/rot.key         # or: printf %s 'PASTED' > /tmp/rot.key

# 3. Vercel prod: replace (rm then add-from-stdin):
vercel env rm NAME production -y && vercel env add NAME production < /tmp/rot.key

# 4. Railway: set on each carrying service via stdin (value never on argv):
railway variable set NAME --stdin --service <svc> --environment production < /tmp/rot.key

# 5. Shred:
rm -P /tmp/rot.key
```

`vercel env add … production` reads the value from stdin (the file) when stdin is
not a TTY. `railway variable set NAME --stdin` reads the value from stdin. Neither
puts the value on the command line.

> **Redeploys:** `railway variable set` triggers a redeploy of that service by
> default. That is fine for single-key rotations. For coordinated multi-var
> updates (DATABASE_URL) add `--skip-deploys` to every `set`, then trigger one
> redeploy at the end. Vercel env changes take effect on the **next deployment** —
> run `vercel --prod` (or redeploy the latest) after a batch so the app picks them up.

---

## A. Low-risk third-party keys (rotate first)

Each is independent; a brief mismatch only degrades one integration. Rotate,
update the platforms in its matrix row, verify, then revoke the old key in the
dashboard.

### A1. APIFY_TOKEN — carriers: Vercel, IS
Dashboard: <https://console.apify.com/account/integrations> → **API tokens** →
create new token (revoke old after cutover).
```bash
pbpaste | tr -d '\n' > /tmp/apify.key
vercel env rm APIFY_TOKEN production -y && vercel env add APIFY_TOKEN production < /tmp/apify.key
railway variable set APIFY_TOKEN --stdin --service Inspiration-Scraper --environment production < /tmp/apify.key
rm -P /tmp/apify.key
```

### A2. DEEPGRAM_API_KEY — carriers: Vercel, IS, SP
Dashboard: <https://console.deepgram.com/> → project → **API Keys** → Create Key.
```bash
pbpaste | tr -d '\n' > /tmp/dg.key
vercel env rm DEEPGRAM_API_KEY production -y && vercel env add DEEPGRAM_API_KEY production < /tmp/dg.key
railway variable set DEEPGRAM_API_KEY --stdin --service Inspiration-Scraper --environment production < /tmp/dg.key
railway variable set DEEPGRAM_API_KEY --stdin --service Scheduler-Poster    --environment production < /tmp/dg.key
rm -P /tmp/dg.key
```
Revoke the old key in the Deepgram console after cutover.

### A3. GROQ_API_KEY — carriers: Vercel, IS, SP
Dashboard: <https://console.groq.com/keys> → Create API Key.
```bash
pbpaste | tr -d '\n' > /tmp/groq.key
vercel env rm GROQ_API_KEY production -y && vercel env add GROQ_API_KEY production < /tmp/groq.key
railway variable set GROQ_API_KEY --stdin --service Inspiration-Scraper --environment production < /tmp/groq.key
railway variable set GROQ_API_KEY --stdin --service Scheduler-Poster    --environment production < /tmp/groq.key
rm -P /tmp/groq.key
```

### A4. OPENAI_API_KEY — carriers: Vercel, IS, SP
Dashboard: <https://platform.openai.com/api-keys> → Create new secret key.
```bash
pbpaste | tr -d '\n' > /tmp/oai.key
vercel env rm OPENAI_API_KEY production -y && vercel env add OPENAI_API_KEY production < /tmp/oai.key
railway variable set OPENAI_API_KEY --stdin --service Inspiration-Scraper --environment production < /tmp/oai.key
railway variable set OPENAI_API_KEY --stdin --service Scheduler-Poster    --environment production < /tmp/oai.key
rm -P /tmp/oai.key
```
Delete the old secret key in the OpenAI dashboard after cutover.

### A5. POST_FOR_ME_API_KEY — carriers: Vercel, IS, PB
Dashboard: Post-For-Me account → API keys (regenerate). ⚠️ PFM webhooks are
signed/authorized with this key — after rotation, re-verify the webhook
registration (`scripts/register-pfm-webhook.ts`) still authenticates.
```bash
pbpaste | tr -d '\n' > /tmp/pfm.key
vercel env rm POST_FOR_ME_API_KEY production -y && vercel env add POST_FOR_ME_API_KEY production < /tmp/pfm.key
railway variable set POST_FOR_ME_API_KEY --stdin --service Inspiration-Scraper --environment production < /tmp/pfm.key
railway variable set POST_FOR_ME_API_KEY --stdin --service Portfolio-builder   --environment production < /tmp/pfm.key
rm -P /tmp/pfm.key
```

### A6. AWS_ACCESS_KEY_ID + AWS_SECRET_ACCESS_KEY (rotate as a PAIR) — carriers: Vercel, IS, SP, PB
A new IAM access key generates **both** values at once. Rotate them together.
Console: IAM → Users → *(the app's programmatic user)* → **Security credentials**
→ **Create access key**. Save both, then update every carrier, verify, and
finally **deactivate then delete** the old key.
```bash
# Save the new pair (paste each; no newline):
pbpaste | tr -d '\n' > /tmp/aws_id.key       # AWS_ACCESS_KEY_ID (copy this first)
pbpaste | tr -d '\n' > /tmp/aws_secret.key   # AWS_SECRET_ACCESS_KEY (then copy this)

# Vercel:
vercel env rm AWS_ACCESS_KEY_ID production -y     && vercel env add AWS_ACCESS_KEY_ID production     < /tmp/aws_id.key
vercel env rm AWS_SECRET_ACCESS_KEY production -y && vercel env add AWS_SECRET_ACCESS_KEY production < /tmp/aws_secret.key

# Railway — all three services:
for S in Inspiration-Scraper Scheduler-Poster Portfolio-builder; do
  railway variable set AWS_ACCESS_KEY_ID     --stdin --service "$S" --environment production < /tmp/aws_id.key
  railway variable set AWS_SECRET_ACCESS_KEY --stdin --service "$S" --environment production < /tmp/aws_secret.key
done
rm -P /tmp/aws_id.key /tmp/aws_secret.key
```
Verify S3 access (an upload/presign path) works, then **deactivate** the old
access key in IAM; **delete** it a day later once nothing errors.

---

## B. CLAUDE_CODE_OAUTH_TOKEN — carriers: Vercel, IS, SP, PB

This is a Claude Code OAuth token (used by the worker/agent tooling), not a
user-facing app secret — no data is encrypted with it. Re-authenticate to mint a
fresh token, then push it to every carrier.

```bash
# Re-auth flow (on the operator machine) — generates a new token:
claude setup-token          # follow the browser OAuth; copy the emitted token
#   (equivalently: run `claude` → `/login`, complete OAuth, then copy the token
#    from the CLI credentials it stores.)

pbpaste | tr -d '\n' > /tmp/cc.key
vercel env rm CLAUDE_CODE_OAUTH_TOKEN production -y && vercel env add CLAUDE_CODE_OAUTH_TOKEN production < /tmp/cc.key
for S in Inspiration-Scraper Scheduler-Poster Portfolio-builder; do
  railway variable set CLAUDE_CODE_OAUTH_TOKEN --stdin --service "$S" --environment production < /tmp/cc.key
done
rm -P /tmp/cc.key
```
Revoke the old token from the Anthropic console (Claude Code / API keys) after
cutover.

---

## C. DATABASE_URL password — carriers: Vercel (+DIRECT_URL), IS, SP (+DIRECT_URL), PB (+DIRECT_URL)

**Blast radius: HIGH — a brief full outage.** The DB password is embedded in the
connection string. `DATABASE_URL` (pooled) and `DIRECT_URL` (direct, used for
migrations) **both** embed the same password and must be updated together. While
the password is reset but before every service has the new URL, all DB
connections fail. Do this in a single tight window, off-peak.

**Ordering (one window):**

1. **Prepare both new URLs offline first** so the cutover is just paste-and-set.
   In Supabase → Project → **Database** → **Reset database password**. Copy the
   new password. Build both connection strings into files (keep the host/port/db;
   only the password changes). Pooled vs direct differ by host/port
   (pooled `…pooler…:6543` with `?pgbouncer=true`; direct `…:5432`).
   ```bash
   # Paste each fully-formed URL (no newline):
   pbpaste | tr -d '\n' > /tmp/db_url.env       # new DATABASE_URL (pooled)
   pbpaste | tr -d '\n' > /tmp/direct_url.env   # new DIRECT_URL (direct)
   ```
2. **Reset the password in Supabase** (this is the moment old connections start
   failing — move quickly).
3. **Update Vercel** (both) — takes effect on next deploy:
   ```bash
   vercel env rm DATABASE_URL production -y && vercel env add DATABASE_URL production < /tmp/db_url.env
   vercel env rm DIRECT_URL   production -y && vercel env add DIRECT_URL   production < /tmp/direct_url.env
   ```
4. **Update Railway** — `--skip-deploys` so we redeploy once at the end.
   `DATABASE_URL` on all three; `DIRECT_URL` on SP + PB only (IS has no DIRECT_URL):
   ```bash
   for S in Inspiration-Scraper Scheduler-Poster Portfolio-builder; do
     railway variable set DATABASE_URL --stdin --skip-deploys --service "$S" --environment production < /tmp/db_url.env
   done
   for S in Scheduler-Poster Portfolio-builder; do
     railway variable set DIRECT_URL --stdin --skip-deploys --service "$S" --environment production < /tmp/direct_url.env
   done
   ```
5. **Redeploy / restart everything** so the new URLs load: `vercel --prod` (Vercel)
   and redeploy each Railway service (`railway redeploy --service <svc>` or via the
   Railway UI).
6. **Update local `.env.local`** (`DATABASE_URL` + `DIRECT_URL`) so local dev/scripts
   keep working.
7. Shred: `rm -P /tmp/db_url.env /tmp/direct_url.env`.
8. Verify: app health check + one worker log line show successful DB connections.

> The outage window is only steps 2→5 (seconds to a couple of minutes if the URL
> files were prepared in step 1). Do it when traffic is lowest.

---

## D. NEXTAUTH_SECRET — carriers: Vercel, IS

**Generate:**
```bash
openssl rand -base64 32 | tr -d '\n' > /tmp/nas.key
```

**Consequence — all sessions are invalidated.** NextAuth JWTs are signed with
`NEXTAUTH_SECRET`; rotating it logs **every user out** (they simply re-login). Two
short-lived HMAC token classes also break and self-heal: retry-email links
(`lib/posts/retry-token.ts`, 7-day TTL) and in-flight OAuth connect state
(`lib/messaging/oauth-state.ts`, 10-min TTL). One class does **not** self-heal:
VA calendar-feed URLs (`lib/va/calendar-token.ts`) are stable/no-expiry and fall
back to `NEXTAUTH_SECRET` **only if `CALENDAR_TOKEN_SECRET` is unset** — after
rotation, subscribed VA calendars 404 until each VA re-subscribes. (Set a
dedicated `CALENDAR_TOKEN_SECRET` beforehand to decouple this.)

### ⚠️ Legacy-ciphertext dependency — VERIFIED IN CODE

**Verdict: the legacy `NEXTAUTH_SECRET` decrypt path is STILL WIRED IN.**
`lib/encrypt.ts` `decrypt()` routes any ciphertext that does **not** start with
`gcm:` to `decryptLegacy()`, which uses **raw `NEXTAUTH_SECRET`** as the CryptoJS
passphrase (`lib/encrypt.ts` lines 59–91). Legacy-format detection **exists** (the
`gcm:` prefix check at line 61). Therefore **rotating `NEXTAUTH_SECRET` will
permanently orphan (make undecryptable) any stored ciphertext that is not
`gcm:`-prefixed.**

Two clarifying facts from git history (commit `9d266712`, 2026-04-06,
"comprehensive security hardening"):
- That commit **removed** the old `ENCRYPTION_KEY → SHA-256(NEXTAUTH_SECRET)`
  key-derivation fallback, so **GCM ciphertext is NOT tied to `NEXTAUTH_SECRET`** —
  only the legacy CryptoJS path is.
- So the ONLY thing a `NEXTAUTH_SECRET` rotation can orphan on the encryption side
  is surviving pre-GCM legacy CryptoJS values.

**Whether any legacy rows still exist is unknowable from code alone — it needs a
values-blind DB count.** The re-encryption migration's `--dry-run` reports it
exactly: its `legacy` + `legacyNoSecret` totals = the number of non-`gcm:` rows.

**Rule:** Do **not** rotate `NEXTAUTH_SECRET` until Section E's `--dry-run` shows
`legacy + legacyNoSecret = 0` (either it already is 0, or the Section E migration
has converted every legacy row to `gcm:` under the new `ENCRYPTION_KEY`). In
practice: **do Section E first, then this.**

**Apply (after the legacy count is 0):**
```bash
vercel env rm NEXTAUTH_SECRET production -y && vercel env add NEXTAUTH_SECRET production < /tmp/nas.key
railway variable set NEXTAUTH_SECRET --stdin --service Inspiration-Scraper --environment production < /tmp/nas.key
# Update local .env.local NEXTAUTH_SECRET too.
rm -P /tmp/nas.key
# Redeploy Vercel (vercel --prod) and Inspiration-Scraper so the new secret loads.
```

---

## E. ENCRYPTION_KEY — LAST, coupled to the re-encryption migration

**Never rotate `ENCRYPTION_KEY` by swapping the env var alone** — every encrypted
column in the DB is ciphertext under the OLD key and would become undecryptable.
It must be rotated **together with** `scripts/rotate-encryption-key.ts`, which
re-encrypts every ciphertext column from OLD → NEW (and sweeps any legacy CryptoJS
value into `gcm:` under the NEW key, which is what clears Section D's dependency).

**Encrypted columns the migration covers** (verified against `prisma/schema.prisma`
— 6 models, 13 columns):
`ConnectedAccount`.{accessToken, refreshToken, pageAccessToken, browserCookies,
proxyUrl}; `CampaignMessaging`.{botAccessToken, slackBotToken};
`DriveWatchFolder`.{driveAccessToken, driveRefreshToken};
`PaymentIntegration`.{paypalClientId, paypalClientSecret, wiseApiToken};
`CreatorPayoutInfo`.details.

### E1. Generate the NEW key + a temp env file (values-blind)

The script reads keys **from env only** (`OLD_ENCRYPTION_KEY`,
`NEW_ENCRYPTION_KEY`, optional `NEXTAUTH_SECRET`) — never argv. Feed them through a
temp dotenv file that also carries the **production** `DATABASE_URL` and the
current `NEXTAUTH_SECRET` (needed to decrypt any legacy rows).

```bash
openssl rand -hex 32 | tr -d '\n' > /tmp/enc.new        # 64 hex = 32 bytes

# Build /tmp/rotate.env (paste values in; do NOT echo). It must contain:
#   OLD_ENCRYPTION_KEY=<current prod ENCRYPTION_KEY>
#   NEW_ENCRYPTION_KEY=<contents of /tmp/enc.new>
#   NEXTAUTH_SECRET=<current prod NEXTAUTH_SECRET>   (so legacy rows decrypt)
#   DATABASE_URL=<PROD pooled or direct URL>          (run against PRODUCTION)
#   DIRECT_URL=<PROD direct URL>
# Use an editor or: printf 'OLD_ENCRYPTION_KEY=%s\n' "$(cat …)" >> /tmp/rotate.env  (mind history)
chmod 600 /tmp/rotate.env
```

> ⚠️ **This runs against PRODUCTION data** — the `DATABASE_URL` in `/tmp/rotate.env`
> must be the prod DB, not local. The script only reads/rewrites ciphertext columns.

### E2. DRY RUN (writes nothing; reports counts incl. legacy)

```bash
npx dotenv -e /tmp/rotate.env -- npx tsx scripts/rotate-encryption-key.ts --dry-run
```
Read the final `DONE totals:` line (counts only):
- `migrated` = GCM rows currently under OLD that will be re-encrypted.
- `legacy` + `legacyNoSecret` = **non-`gcm:` rows** → this is the number that
  gates Section D. If `legacyNoSecret > 0`, add `NEXTAUTH_SECRET` to
  `/tmp/rotate.env` and re-run.
- `undecryptable` **MUST be 0.** If not, STOP and investigate — a nonzero value
  means rows decryptable by neither OLD key nor the legacy secret (bad key, or
  corrupted data). Do not proceed until it is 0.

### E3. Cut over (brief maintenance window — primary procedure)

The running app decrypts with the OLD key; once a row is re-encrypted to NEW, the
still-OLD app can't read it. So freeze writes during the migration:

1. **Checkpoint — freeze:** put the app into maintenance/read-only (or accept a
   short window off-peak). This prevents new OLD-key ciphertext being written
   mid-migration.
2. **Migrate (writes, batched transactions, resumable):**
   ```bash
   npx dotenv -e /tmp/rotate.env -- npx tsx scripts/rotate-encryption-key.ts
   ```
   Progress is logged by COUNT only. It is idempotent — if it crashes, just
   re-run; rows already under NEW are skipped. The built-in **verification pass**
   runs automatically at the end and logs `verify ok=… failed=…` per model;
   `failed` must be 0. (Re-verify anytime with `--verify-only`.)
3. **Checkpoint — verify:** confirm the final `DONE totals:` shows
   `undecryptable=0 verifyFailed=0`.
4. **Swap `ENCRYPTION_KEY` env everywhere** to the NEW value (Vercel + all three
   Railway services):
   ```bash
   vercel env rm ENCRYPTION_KEY production -y && vercel env add ENCRYPTION_KEY production < /tmp/enc.new
   for S in Inspiration-Scraper Scheduler-Poster Portfolio-builder; do
     railway variable set ENCRYPTION_KEY --stdin --service "$S" --environment production < /tmp/enc.new
   done
   # Update local .env.local ENCRYPTION_KEY too.
   ```
5. **Redeploy** Vercel (`vercel --prod`) and restart all three Railway services so
   the NEW key loads.
6. **Checkpoint — smoke test:** exercise one decrypt path per surface (e.g. load a
   ConnectedAccount token, a payout-info read) — they must succeed under the NEW
   key. Then **unfreeze**.
7. **Shred:** `rm -P /tmp/enc.new /tmp/rotate.env` and scrub history.

### E4. (Optional) Zero-downtime variant

To avoid the freeze, first ship a **temporary dual-key decrypt** in `lib/encrypt.ts`
(try NEW `ENCRYPTION_KEY`, fall back to an `ENCRYPTION_KEY_OLD`), deploy it, run
the migration live, swap the primary key to NEW, then remove the fallback in a
follow-up deploy. This needs a code change to `lib/encrypt.ts` (outside this kit —
schedule separately). Without it, use the maintenance window in E3.

### E5. After E: recheck Section D

Re-run the E2 dry-run — `legacy + legacyNoSecret` should now be **0**. Section D
(`NEXTAUTH_SECRET`) is now safe to rotate.

---

## Appendix — companion cleanups already performed (2026-07-22, values-blind)

Done by the remediation-kit executor at kit-build time:

- **Railway housekeeping ownership (G5), boolean-only check** — for
  `WORKER_ROLES contains "housekeeping"`:
  `Inspiration-Scraper = false`, `Scheduler-Poster = true`. → **Scheduler-Poster
  owns the housekeeping role.**
- **Vercel dead-var cleanup** — `WORKER_ROLE` and `WORKER_ROLES` were removed from
  Vercel `ripple-ugc` production (no Next.js consumer; every `WORKER_ROLE(S)`
  reference lives under `lib/worker/**`, `lib/worker-heartbeat.ts`, `worker/**`,
  which run only on Railway). Confirmed absent post-removal. **They remain LIVE on
  Railway** (`WORKER_ROLE` on Portfolio-builder; `WORKER_ROLES` on IS + SP) — do
  **not** remove them there.
```
