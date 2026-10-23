# RippleUGC Production Deployment Guide

This document covers every step needed to deploy RippleUGC to production. The stack consists of a Next.js 16 app (Vercel) and a BullMQ worker process (Railway).

---

## Table of Contents

1. [Vercel Deployment (Main App)](#1-vercel-deployment-main-app)
2. [Worker Deployment (Railway)](#2-worker-deployment-railway)
3. [Webhook URLs to Update](#3-webhook-urls-to-update)
4. [OAuth Redirect URLs to Update](#4-oauth-redirect-urls-to-update)
5. [Database Migration](#5-database-migration)
6. [Supabase Storage](#6-supabase-storage)
7. [Resend Email Setup](#7-resend-email-setup)
8. [Manual Testing Checklist](#8-manual-testing-checklist-post-deployment)
9. [Platform App Submissions](#9-platform-app-submissions)
10. [Wise Payout Launch — Production Preflight & Phased Rollout](#10-wise-payout-launch--production-preflight--phased-rollout)

---

## 1. Vercel Deployment (Main App)

### Step-by-step Setup

1. Go to [vercel.com](https://vercel.com) and sign in
2. Click **Add New Project** and import the Auto-Poster repository from GitHub
3. Configure the following build settings:
   - **Framework Preset:** Next.js
   - **Build Command:** `next build` (default)
   - **Output Directory:** `.next` (default)
   - **Install Command:** `npm install` (default)
   - **Node.js Version:** 20.x
4. Add all environment variables listed below
5. Click **Deploy**

### Domain Setup

1. Go to **Settings > Domains** in the Vercel dashboard
2. Add your custom domain (e.g., `app.rippleugc.com`)
3. Follow Vercel's DNS instructions (add CNAME or A record at your registrar)
4. Wait for SSL certificate provisioning (automatic)
5. Update `NEXTAUTH_URL` env var to match your production domain

### Environment Variables

Set every variable below in **Vercel > Project > Settings > Environment Variables**. Apply to **Production** (and optionally Preview/Development).

#### Database (Supabase PostgreSQL)

| Variable | Description | Example |
|---|---|---|
| `DATABASE_URL` | Supabase pooler connection string (port 6543, `?pgbouncer=true`). Used at runtime by Next.js. | `postgresql://postgres.xxx:PASSWORD@aws-1-us-east-1.pooler.supabase.com:6543/postgres?pgbouncer=true` |
| `DIRECT_URL` | Supabase direct connection string (port 5432). Used by `prisma migrate` and `prisma db push`. | `postgresql://postgres.xxx:PASSWORD@aws-1-us-east-1.pooler.supabase.com:5432/postgres` |

#### NextAuth

| Variable | Description | Example |
|---|---|---|
| `NEXTAUTH_URL` | Full production URL (no trailing slash). Must match your deployed domain exactly. Used to construct OAuth redirect URIs. | `https://app.rippleugc.com` |
| `NEXTAUTH_SECRET` | Random 32+ character secret for JWT signing. Generate with `openssl rand -base64 32`. | `M6M15J2p9us5AHd4WFR...` |

#### Google OAuth

| Variable | Description | Example |
|---|---|---|
| `GOOGLE_CLIENT_ID` | OAuth 2.0 Client ID from Google Cloud Console. | `634455409010-xxx.apps.googleusercontent.com` |
| `GOOGLE_CLIENT_SECRET` | Corresponding client secret. | `GOCSPX-xxx` |

> Update the **Authorized redirect URI** in Google Cloud Console to: `https://yourdomain.com/api/auth/callback/google`

#### Supabase Storage

| Variable | Description | Example |
|---|---|---|
| `SUPABASE_URL` | Supabase project URL. Found in Project Settings > API. | `https://xxx.supabase.co` |
| `SUPABASE_ANON_KEY` | Supabase anonymous/public key. | `eyJhbG...` |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase service role key (server-side only, never expose to client). | `eyJhbG...` |

#### Redis (BullMQ)

| Variable | Description | Example |
|---|---|---|
| `REDIS_URL` | Redis connection URL. Use `rediss://` for TLS (Upstash). Used by BullMQ to enqueue jobs from the Next.js app. | `rediss://default:TOKEN@host.upstash.io:6379` |

#### Instagram / Facebook

| Variable | Description | Example |
|---|---|---|
| `INSTAGRAM_APP_ID` | Facebook App ID (from developers.facebook.com). | `1362030712625343` |
| `INSTAGRAM_APP_SECRET` | Facebook App Secret. | `f30808b2f4f0...` |

#### TikTok

| Variable | Description | Example |
|---|---|---|
| `TIKTOK_CLIENT_KEY` | TikTok app Client Key (from developers.tiktok.com). | `sbawlx4os2kw0bbrr9` |
| `TIKTOK_CLIENT_SECRET` | TikTok app Client Secret. | `xRA7sA4AWU1S...` |

#### Stripe

| Variable | Description | Example |
|---|---|---|
| `STRIPE_SECRET_KEY` | Stripe secret key. Use `sk_live_` for production. | `sk_live_51R8ruc...` |
| `STRIPE_WEBHOOK_SECRET` | Webhook signing secret from Stripe Dashboard > Webhooks. | `whsec_xxx` |
| `STRIPE_PRICE_MONTHLY` | Stripe Price ID for the $30/month plan. | `price_1TECW3FDe...` |
| `STRIPE_PRICE_YEARLY` | Stripe Price ID for the $240/year plan. | `price_1THcWgFDe...` |

#### Email (Resend)

| Variable | Description | Example |
|---|---|---|
| `RESEND_API_KEY` | API key from resend.com. | `re_dUcQ3q9v_...` |
| `RESEND_FROM` | Sender address. Must use a verified domain in production (not `onboarding@resend.dev`). | `RippleUGC <noreply@rippleugc.com>` |

#### Encryption

| Variable | Description | Example |
|---|---|---|
| `ENCRYPTION_KEY` | 32-byte hex key for AES-256-GCM encryption of OAuth tokens. Generate with `openssl rand -hex 32`. Separate from NEXTAUTH_SECRET. | `5c3599418913d2bf...` |

#### Admin

| Variable | Description | Example |
|---|---|---|
| `ADMIN_PASSWORD` | Password for the admin panel login. | `vXT54Lz8RN2D...` |

#### Engagement Bot

| Variable | Description | Example |
|---|---|---|
| `ENGAGEMENT_HEADLESS` | Run Playwright browser in headless mode. Set to `true` in production. | `true` |
| `ENGAGEMENT_RECORD_VIDEO` | Record engagement session videos. Set to `false` in production to save disk. | `false` |

#### RapidAPI (Inspiration Scraping)

| Variable | Description | Example |
|---|---|---|
| `RAPIDAPI_KEY` | RapidAPI key for Instagram/TikTok scraping APIs. | `852c461e78msh...` |

#### Discord Integration

| Variable | Description | Example |
|---|---|---|
| `DISCORD_CLIENT_ID` | Discord application Client ID. | `1487913023745036308` |
| `DISCORD_CLIENT_SECRET` | Discord application Client Secret. | `eJlP51_dvpTSq...` |
| `DISCORD_PUBLIC_KEY` | Discord application Public Key (for interaction signature verification). | `4371d57b9a913d5d...` |
| `DISCORD_BOT_TOKEN` | Discord bot token for sending approval messages. | `MTQ4NzkxMzAy...` |
| `DISCORD_STAFF_ROLE_IDS` | **Authorisation control.** Comma-separated Discord role ids that count as STAFF for the `/remind` and `/note` slash commands. **Fails closed:** unset ⇒ those commands are refused for anyone without a linked Ripple owner/manager account. Never falls back to "anyone in the guild" (students are in these servers). See `docs/DISCORD_SLASH_COMMANDS.md`. | `1122334455667788990,1122334455667788991` |

#### Slack Integration

| Variable | Description | Example |
|---|---|---|
| `SLACK_CLIENT_ID` | Slack app Client ID. | `10481915048791.107...` |
| `SLACK_CLIENT_SECRET` | Slack app Client Secret. | `483a92694edb...` |
| `SLACK_SIGNING_SECRET` | Slack signing secret for verifying incoming webhook requests. | `2efe3c4be479...` |

#### Google AI (Gemini)

| Variable | Description | Example |
|---|---|---|
| `GOOGLE_API_KEY` | Google AI API key (used for Gemini-based features). | `AIzaSyD8iNulk...` |

#### Groq (Video Transcription)

| Variable | Description | Example |
|---|---|---|
| `GROQ_API_KEY` | Groq API key for video-to-text transcription (Whisper `whisper-large-v3-turbo`). Get at console.groq.com. | `gsk_abc123...` |

---

## 2. Worker Deployment (Railway)

The BullMQ worker (`worker/index.ts`) runs as a **separate long-lived Node.js process**. It cannot run on Vercel because Vercel functions are serverless and time out after 10-60 seconds. The worker processes three job queues and runs cron tasks:

- `publish-post` queue -- publishes videos to Instagram/TikTok
- `engagement-session` queue -- runs Playwright-based engagement bot sessions
- `match-videos` queue -- cross-platform video deduplication hashing and matching
- **Cron: Token refresh** -- daily at 02:00, refreshes expiring OAuth tokens
- **Cron: Token expiry alerts** -- daily at 09:00, emails users about tokens expiring within 7 days
- **Cron: Inspiration refresh** -- hourly check, runs daily scrape of public creators

### Railway Setup

1. Go to [railway.app](https://railway.app) and create a new project
2. Click **Deploy from GitHub Repo** and select the Auto-Poster repository
3. In **Service Settings**, configure:
   - **Start Command:** `npx tsx worker/index.ts`
   - **Build Command:** `npm install`
   - **Root Directory:** `/` (default)
   - **Watch paths:** `worker/**`, `lib/**` (optional, for auto-redeploy)
4. Railway will install dependencies and start the worker

> **Note:** The `npm run worker` script uses `dotenv -e .env.local` which is only for local dev. On Railway, env vars are injected automatically, so use `npx tsx worker/index.ts` directly.

> **Local transcription:** run `npm run dev:worker` — it starts ONLY `worker/scrape.ts` (which owns the `transcribe-video` queue) with `.env.local` loaded. Use this and not `npm run worker`: the full `worker/index.ts` also polls the LIVE staff Google Sheet and would publish real posts from a laptop. Without it running, a local transcribe job is enqueued and nothing ever picks it up, so the UI polls until it gives up.

### Required Environment Variables (Worker)

The worker only needs a subset of the main app's variables. Set these in Railway's **Variables** tab:

| Variable | Why the worker needs it |
|---|---|
| `DATABASE_URL` | Prisma client reads/writes post statuses, tokens, engagement sessions |
| `DIRECT_URL` | Required by Prisma schema (even if not running migrations on Railway) |
| `REDIS_URL` | BullMQ connects to Redis to consume jobs |
| `ENCRYPTION_KEY` | Decrypts OAuth access tokens and browser cookies before publishing |
| `RESEND_API_KEY` | Sends failure notification emails and token expiry alerts |
| `RESEND_FROM` | Sender address for notification emails |
| `SUPABASE_URL` | Generates signed download URLs for videos |
| `SUPABASE_ANON_KEY` | Supabase client authentication |
| `SUPABASE_SERVICE_ROLE_KEY` | Server-side Supabase operations (signed URLs) |
| `INSTAGRAM_APP_ID` | Needed by the Instagram token refresh logic |
| `INSTAGRAM_APP_SECRET` | Needed by the Instagram token refresh logic |
| `TIKTOK_CLIENT_KEY` | Needed by the TikTok token refresh logic |
| `TIKTOK_CLIENT_SECRET` | Needed by the TikTok token refresh logic |
| `RAPIDAPI_KEY` | Inspiration scraping cron uses RapidAPI |
| `ENGAGEMENT_HEADLESS` | Set to `true` -- engagement bot must run headless on Railway |
| `ENGAGEMENT_RECORD_VIDEO` | Set to `false` -- no local storage for recordings on Railway |
| `GROQ_API_KEY` | Video transcription for inspiration videos + pasted-link transcription |

### Health Monitoring

- Railway provides built-in logs at **Deployments > View Logs**
- The worker logs `[worker] Started. Waiting for jobs...` on startup -- verify this appears
- Monitor for `[worker] Job <id> failed` log lines
- Set up Railway alerts for crash/restart events
- Consider adding an Upstash Redis dashboard to monitor queue depth

---

## 3. Webhook URLs to Update

After deploying to your production domain, update these webhook endpoints in the respective dashboards:

### Stripe Webhook

1. Go to [Stripe Dashboard > Developers > Webhooks](https://dashboard.stripe.com/webhooks)
2. Click **Add endpoint**
3. Set URL to: `https://yourdomain.com/api/stripe/webhook`
4. Select these events:
   - `checkout.session.completed`
   - `invoice.paid`
   - `customer.subscription.updated`
   - `customer.subscription.deleted`
5. Copy the **Signing Secret** (`whsec_...`) and set it as `STRIPE_WEBHOOK_SECRET` in Vercel

### Discord Interactions Endpoint

1. Go to [Discord Developer Portal > Your App > General Information](https://discord.com/developers/applications)
2. Set **Interactions Endpoint URL** to: `https://yourdomain.com/api/webhooks/discord`
3. Discord will send a PING to verify -- the app handles this automatically
4. Make sure `DISCORD_PUBLIC_KEY` is set correctly in Vercel for signature verification

### Slack Interactivity URL

1. Go to [Slack API > Your App > Interactivity & Shortcuts](https://api.slack.com/apps)
2. Toggle **Interactivity** to ON
3. Set **Request URL** to: `https://yourdomain.com/api/webhooks/slack`
4. Make sure `SLACK_SIGNING_SECRET` is set correctly in Vercel for signature verification

---

## 4. OAuth Redirect URLs to Update

Both Instagram and TikTok OAuth flows construct redirect URIs from `NEXTAUTH_URL`. You must register the production URLs in each platform's developer console.

### Instagram (Facebook Developer Console)

1. Go to [Facebook Developer Console](https://developers.facebook.com) > Your App
2. Navigate to **Instagram > Basic Display** (or Instagram API settings)
3. Under **Valid OAuth Redirect URIs**, add:
   ```
   https://yourdomain.com/api/oauth/instagram/callback
   ```
4. Under **Deauthorize Callback URL** and **Data Deletion Request URL**, add your domain equivalents if required
5. Scopes used: `instagram_business_basic`, `instagram_business_content_publish`

### TikTok (TikTok Developer Console)

1. Go to [TikTok Developer Portal](https://developers.tiktok.com) > Your App
2. Under **Login Kit** configuration, set the **Redirect URI** to:
   ```
   https://yourdomain.com/api/oauth/tiktok/callback
   ```
3. Scopes used: `user.info.basic`, `user.info.profile`, `user.info.stats`, `video.list`, `video.publish`, `video.upload`

### Google OAuth (Google Cloud Console)

1. Go to [Google Cloud Console > APIs & Services > Credentials](https://console.cloud.google.com)
2. Edit the OAuth 2.0 Client ID
3. Under **Authorized redirect URIs**, add:
   ```
   https://yourdomain.com/api/auth/callback/google
   ```

---

## 5. Database Migration

The Prisma schema uses a **direct URL** (port 5432) for migrations and a **pooler URL** (port 6543) for runtime queries. Migrations must use the direct connection.

### Run Migrations Against Production

```bash
# Set the production database URLs
export DATABASE_URL="postgresql://postgres.xxx:PASSWORD@aws-1-us-east-1.pooler.supabase.com:6543/postgres?pgbouncer=true"
export DIRECT_URL="postgresql://postgres.xxx:PASSWORD@aws-1-us-east-1.pooler.supabase.com:5432/postgres"

# Deploy all pending migrations
npx prisma migrate deploy

# Verify the schema is up to date
npx prisma migrate status
```

### Verify Schema

```bash
# Generate the Prisma client (happens automatically during build, but good to verify)
npx prisma generate

# Optionally open Prisma Studio to inspect data
npx prisma studio
```

> **Warning:** Never run `prisma migrate dev` against production. Use `prisma migrate deploy` which only applies pending migrations without generating new ones.

---

## 6. Supabase Storage

### Create the `videos` Bucket

1. Go to your [Supabase Dashboard](https://supabase.com/dashboard) > Storage
2. Click **New Bucket**
3. Name: `videos`
4. Set **Public** to OFF (videos are accessed via signed URLs)
5. Set file size limit as needed (e.g., 500MB for video uploads)

### Bucket Policies

Add RLS (Row Level Security) policies to control access:

1. Go to **Storage > Policies** for the `videos` bucket
2. Add a policy for **INSERT** (uploads):
   - Name: `Allow authenticated uploads`
   - Target roles: `authenticated`
   - Policy: `true` (or restrict by path prefix matching `auth.uid()`)
3. Add a policy for **SELECT** (downloads via signed URLs):
   - The service role key bypasses RLS, so signed URL generation from the server works without a SELECT policy
   - If you need client-side reads, add a policy scoped to `auth.uid()`
4. Add a policy for **DELETE**:
   - Name: `Allow users to delete own videos`
   - Target roles: `authenticated`
   - Policy: Restrict to paths matching the user's ID

### Profile Images

If profile image uploads also use Supabase Storage, ensure the bucket and policies exist for that as well (check if it uses the same `videos` bucket or a separate one).

---

## 7. Resend Email Setup

The app uses the [Resend SDK](https://resend.com) for sending emails (failure notifications, token expiry alerts, email verification).

### Verify a Custom Domain

1. Go to [resend.com/domains](https://resend.com/domains)
2. Click **Add Domain** and enter your domain (e.g., `rippleugc.com`)
3. Add the DNS records Resend provides (SPF, DKIM, DMARC)
4. Wait for verification (usually a few minutes)
5. Once verified, update the `RESEND_FROM` env var in both Vercel and Railway:
   ```
   RESEND_FROM="RippleUGC <noreply@rippleugc.com>"
   ```

> **Critical:** The default `onboarding@resend.dev` sender only delivers to the account owner's email. You **must** verify a custom domain to send emails to arbitrary users (registration verification, failure alerts, etc.).

---

## 8. Manual Testing Checklist (Post-Deployment)

After deployment, verify every feature works end-to-end in production:

### Authentication
- [ ] User registration with email and password
- [ ] Email verification code is received and works
- [ ] Google OAuth login/registration
- [ ] Login with email/password
- [ ] Logout
- [ ] Password reset flow (request reset, receive email, set new password)

### Subscriptions and Billing
- [ ] Fix and verify creator registration: current password/Google paths still start a native trial and grant credits before the Decide choice
- [ ] Accepting a fresh Decide offer starts a seven-day MAX trial and grants 30 credits once (five edits plus twenty platform posts); verify persisted acceptance and expiration
- [ ] Continuing an active native trial preserves its end date and existing grant; retries do not grant credits twice
- [ ] Unused trial credits do not extend trial access past its seven-day end; an explicit paid-plan choice can complete it earlier
- [ ] Trial limits are enforced (post count, campaign count)
- [ ] Stripe checkout for $30/month plan completes and activates PRO
- [ ] Stripe checkout for $240/year plan completes and activates PRO
- [ ] Subscription cancellation schedules downgrade at period end (`planExpiresAt` set)
- [ ] Stripe webhook fires and updates user plan in DB (check Stripe Dashboard > Webhooks > Recent events)

### Social Account Connections
- [ ] Instagram OAuth connect -- redirects to Instagram, callback stores account
- [ ] Instagram OAuth disconnect -- removes connected account
- [ ] TikTok OAuth connect -- redirects to TikTok, callback stores account
- [ ] TikTok OAuth disconnect -- removes connected account

### Video Management
- [ ] Video upload to Supabase Storage (verify file appears in bucket)
- [ ] Video list displays uploaded videos with thumbnails
- [ ] Video deletion removes from storage and DB

### Post Scheduling and Publishing
- [ ] Schedule a post for a future time (verify BullMQ job is created)
- [ ] Post publishes to Instagram at scheduled time (check worker logs)
- [ ] Post publishes to TikTok at scheduled time (check worker logs)
- [ ] Multi-target post (same video to IG + TikTok simultaneously)
- [ ] Post cancellation before scheduled time
- [ ] Failed post sends failure notification email

### Content and Analytics
- [ ] View sync/refresh pulls latest view counts from IG/TikTok APIs
- [ ] Calendar page displays scheduled and published posts correctly
- [ ] Finances page shows earnings from campaigns with payment-per-video and view bonuses
- [ ] Dashboard stats (scheduled count, published today, failed total) are accurate

### Admin Panel
- [ ] Admin login with `ADMIN_PASSWORD`
- [ ] User management: view users, search, filter
- [ ] Plan toggle: switch user between FREE and PRO
- [ ] Onboarding reset: clear user's `onboardingCompleted` flag
- [ ] Site settings: update scroll mins, refresh limits, maintenance mode
- [ ] Debug requests: view, update status, add admin notes

### User Experience
- [ ] Onboarding tutorial flow completes for new users (driver.js tour)
- [ ] Profile image upload and display
- [ ] Gamification: XP gains, level/tier changes, streak tracking

### Engagement Bot
- [ ] Engagement session starts when a post is published (if cookies are linked)
- [ ] Browser cookies can be linked to a connected account
- [ ] Engagement actions (likes, follows, scrolls) are recorded in DB
- [ ] Sessions run headless without errors on Railway

### Inspiration
- [ ] Add a public creator as an inspiration source
- [ ] Inspiration video scraping pulls videos from the creator
- [ ] Video transcription via Groq works
- [ ] Cron-based auto-refresh runs (check worker logs for `[cron] Running daily public creator inspiration refresh`)

### Debugging and Error Reporting
- [ ] Debug request submission from the app captures error details
- [ ] Admin can view and manage debug requests

### Messaging Integrations
- [ ] Discord bot can be added to a server
- [ ] Discord approval flow: post notification sent, approve/reject buttons work
- [ ] Slack app can be installed to a workspace
- [ ] Slack approval flow: post notification sent, approve/reject buttons work

### Instagram-Specific Debugging
- [ ] Verify Instagram token is not expired (check `tokenExpiresAt` in DB)
- [ ] Confirm app is not in sandbox mode (sandbox limits to test users only)
- [ ] Verify required permissions: `instagram_business_basic`, `instagram_business_content_publish`
- [ ] Check for API error codes in post logs if sync is not pulling videos
- [ ] Token refresh cron runs daily at 02:00 (check worker logs)

---

## 9. Platform App Submissions

Instagram (Facebook) and TikTok APIs require app review and approval before they work for public users in production.

- **Instagram/Facebook:** Submit for App Review at [developers.facebook.com](https://developers.facebook.com) with the required permissions (`instagram_business_basic`, `instagram_business_content_publish`). Include demo videos and detailed use-case descriptions.
- **TikTok:** Submit for approval at [developers.tiktok.com](https://developers.tiktok.com) with required scopes (`video.publish`, `video.upload`, etc.). TikTok's Content Posting API requires explicit approval.

Refer to the separate platform submission guide for detailed steps, screenshots, and approval tips.

---

## 10. Wise Payout Launch — Production Preflight & Phased Rollout

Source of truth for the design decisions this section implements: `WISE-DESIGN-SPEC.md`
§8 (repo root). This is the **evidence-gathering checklist**, not a one-time setup —
run it again before every launch-relevant deploy (a new switch flip, an allowlist
change, or a code change touching `lib/payout/`, `lib/pay-cycle-service.ts`, or
`lib/site-settings.ts`). Every check below is a **read-only query or log
inspection** unless explicitly marked as a write.

Every claim here was verified against the code at the time this doc was written; where
the design spec describes intended behavior the current code does not yet fully
implement, that gap is called out explicitly rather than asserted as fact — see
"Known gaps to close before Phase 3/4" at the end of this section.

### 10.1 Env parity — Vercel ↔ Railway

The Wise launch touches money seams on **both** platforms (Vercel serves the brand
UI + manual Pay-Now API; Railway's `worker/index.ts` runs the automatic batch +
reconciliation crons under the `housekeeping` role). A value present on one
platform and missing/different on the other is a split-brain risk. Verify every
row below is set and **identical** (same DB, same key) on Vercel **and** on every
non-portfolio Railway service (Scheduler-Poster, Inspiration-Scraper,
prepost-warmup — **not** Portfolio-builder, which runs `WORKER_ROLE=portfolio` /
`worker/portfolio.ts` and never touches payouts):

| Variable | Vercel | Railway (non-portfolio) | Must match across platforms? |
|---|---|---|---|
| `DATABASE_URL` | required | required | Yes — same DB, or writes and reads diverge |
| `DIRECT_URL` | required (build-time `prisma migrate deploy`) | required (Prisma schema declares it even if this service never migrates) | Yes |
| `ENCRYPTION_KEY` | required | required | Yes — a mismatch means Wise API tokens encrypted by one process 500 when decrypted by the other (`lib/encrypt.ts`) |
| `REDIS_URL` | required (enqueues `wise-batch-payouts` jobs on close) | required (the worker that consumes them) | Yes — same Redis instance |
| `PAYMENT_MODE` | required, `sandbox` for phase 1–2 | required, `sandbox` for phase 1–2 | Yes — a Vercel/Railway PAYMENT_MODE split means the manual Pay-Now route (Vercel) and the automatic batch (Railway) pick different Wise base URLs for the SAME brand (`lib/payout/wise-payouts.ts:30-33`, `lib/payout/wise-client.ts:19-21`) |
| `NEXT_PUBLIC_PAYMENT_MODE` | required, matches `PAYMENT_MODE` | n/a (client-only) | n/a — see the `.env.example` note: this only affects a UI badge, never actual routing |
| `RESEND_API_KEY` / `RESEND_FROM` | required (payout failure/notification emails) | required (the same crons run on Railway) | Yes |
| `ADMIN_ALERT_EMAILS` | optional override | optional override | Should match — see 10.7 |
| `WORKER_ROLES` | n/a (Vercel doesn't run the worker) | see 10.4 | n/a |

Verify with `vercel env ls production` and Railway's **Variables** tab per service
(or `railway variables --service <name>`), diffed by hand — there is no automated
parity checker.

### 10.2 Migration status verification

Run against the **direct** URL (port 5432 — the pooler on 6543 does not support the
prepared statements the migration engine uses; see `docs/RUNBOOK.md`):

```bash
export DATABASE_URL="<pooler URL>"
export DIRECT_URL="<direct URL>"
npx prisma migrate status
```

Confirm:
1. Output reads **"Database schema is up to date"** — no pending migrations.
2. The Wise-launch migration is applied: `20260722000000_wise_launch_gate` (adds
   `wiseAutoBatchEnabled`/`wiseAllSendsEnabled`/`payoutLaunchAllowlist` to
   `SiteSettings`, `WiseSpendReservation`, `PayoutDispatch`,
   `CreatorPayoutInfoHistory`, and the `Payment.providerEnvironment` /
   `recipientFingerprint` / `payoutInfoVersion` columns).
3. The cutover trigger is present (baseline-carried, not a separate migration —
   see `docs/RUNBOOK.md` "Wise-eligibility cutover shim"):
   ```sql
   SELECT tgname, tgenabled FROM pg_trigger
   WHERE tgname = 'tmp_wise_eligibility_cutover' AND NOT tgisinternal;
   -- Expect exactly one row. Its absence means a fresh/mis-seeded DB never got
   -- the close-time wiseEligibleAtClose stamp for legacy code paths.
   ```

### 10.3 `SiteSettings` explicit-OFF assertions

**There is currently no admin UI wired for `wiseAllSendsEnabled` or
`payoutLaunchAllowlist`.** Verified: `app/api/admin/settings/route.ts`'s PATCH
schema (line ~95) only exposes the legacy field name `wisePayoutsEnabled` — it does
not expose `wiseAllSendsEnabled` or `payoutLaunchAllowlist` at all. Until that route
is extended, both are read/write **only** via direct SQL (or `prisma studio`)
against the `SiteSettings` table. Note the automatic-batch switch's underlying
Postgres **column** is still named `wisePayoutsEnabled` (`@map` in
`prisma/schema.prisma`) even though the Prisma Client / app-code field is
`wiseAutoBatchEnabled` — the raw SQL below uses the real column name.

Read (must return exactly this before Phase 1 deploys):

```sql
SELECT id,
       "wisePayoutsEnabled"     AS wise_auto_batch_enabled,  -- Prisma: wiseAutoBatchEnabled
       "wiseAllSendsEnabled"    AS wise_all_sends_enabled,
       "payoutLaunchAllowlist"  AS payout_launch_allowlist,
       "stripeConnectEnabled"   AS stripe_connect_enabled
FROM "SiteSettings" WHERE id = 'default';
```

Expected for Phase 1 (dark, sandbox): `wise_auto_batch_enabled = false`,
`wise_all_sends_enabled = false`, `payout_launch_allowlist = {}` (empty array).
`stripe_connect_enabled` is a pre-existing production rail — leave it whatever
production already has it set to; it is untouched by this launch
(`lib/payout/launch-gate.ts`: `CONNECT` is not gated by the allowlist).

If the row is **missing entirely** (unseeded DB / deploy-ordering race before the
seed migration runs), `lib/site-settings.ts`'s `absentRowFailClosedSettings()`
already fails every money seam closed in code — but confirm the row exists anyway;
an absent row is itself a preflight finding, not something to rely on long-term.

To fix a non-compliant row (write — get sign-off first):

```sql
UPDATE "SiteSettings"
SET "wisePayoutsEnabled" = false,
    "wiseAllSendsEnabled" = false,
    "payoutLaunchAllowlist" = ARRAY[]::text[]
WHERE id = 'default';
```

To add a brand to the launch allowlist later (Phase 3, one brand only):

```sql
UPDATE "SiteSettings"
SET "payoutLaunchAllowlist" = array_append("payoutLaunchAllowlist", '<brandId>')
WHERE id = 'default' AND NOT ('<brandId>' = ANY("payoutLaunchAllowlist"));
```

### 10.4 Worker-role ownership

Confirm `WORKER_ROLES` on every non-portfolio Railway service (see `.env.example`
and `lib/worker/roles.ts`):

1. Each service's Railway **Variables** tab shows either `WORKER_ROLES` unset (=
   ALL five roles, the unchanged default) or an explicit comma-list.
2. If any service sets `WORKER_ROLES`, confirm **every** role
   (`publish,warmup,scrape,enrich,housekeeping`) is active on **at least one**
   service — a role active on zero services means its queues/crons never register
   anywhere (the coverage invariant `lib/worker/roles.ts` documents; enforced by
   `lib/worker/__tests__/worker-roles.test.ts`, not by anything at runtime).
   **2026-08-08: `warmup` is a RETIRED-BUT-VALID token.** The in-app warmup
   product was deleted, so it now owns zero queues and zero crons. Do NOT remove
   it from `lib/worker/roles.ts` before removing it from the Scheduler-Poster's
   `WORKER_ROLES` — `parseWorkerRoles` fails loud on an unknown token, so the
   service would crash-loop at boot.
3. For the canary specifically, confirm **exactly one** service has `housekeeping`
   active (owns `stripe-connect-payouts`, `wise-batch-payouts`,
   `media-url-backfill`, `email-outbox`). This is an **operational preference**,
   not a correctness requirement — the Wise batch is safe with multiple
   housekeeping consumers because BullMQ job claims are atomic and Wise spend is
   additionally serialized per-brand via a Postgres advisory lock
   (`lib/payout/wise-brand-lock.ts`) — but a single owner makes canary logs/alerts
   unambiguous to read.
4. Tail each service's boot log for the announcement line:
   `[worker] WORKER_ROLES active: <roles> (from env|DEFAULT=ALL)` — confirms the
   parse succeeded (an invalid token exits 1 **before** this line ever prints, so
   its absence on a service that should have booted is itself the failure signal).

### 10.5 Redis health

- **TLS/auth**: `REDIS_URL` uses `rediss://` (TLS) in production; confirm the
  worker log shows a successful connection (no repeated `ECONNRESET`/auth-error
  lines) on boot.
- **Persistence**: confirm the Redis provider has persistence (RDB/AOF) enabled —
  an in-memory-only Redis loses queued-but-unclaimed `wise-batch-payouts` jobs on
  restart, silently stranding a just-closed cycle's dispatch.
- **Eviction policy**: must NOT be `allkeys-lru`/`allkeys-random` — job data and
  the `worker:heartbeats` hash (`lib/worker-heartbeat.ts`) must never be evicted
  under memory pressure. Prefer `noeviction` and alert on OOM instead.
- **Memory / queue depth snapshot**: record current memory used and the pending
  job count for `wise-batch-payouts`/`stripe-connect-payouts` (via `redis-cli INFO
  memory` and `LLEN`/BullMQ's own queue-depth APIs) as the pre-launch baseline —
  compare against this after Phase 1 to confirm nothing is silently backing up.

### 10.6 Data anomaly scan (read-only — repair + sign-off per non-zero count)

Run each query; a non-zero count is a **finding**, not automatically a blocker —
document the count, investigate, and get explicit sign-off before proceeding if
non-zero.

```sql
-- 1. Link-only creator payout records: UI/API historically accepted a
--    wise.com/pay/me link with no email, but batch eligibility and manual payout
--    BOTH require a real wiseEmail (parseWiseEmail, lib/payout/wise-eligibility.ts)
--    -- these rows are accepted-but-unusable (spec G12). `details` is encrypted so
--    this can only be counted app-side, not filtered in SQL:
--    for each CreatorPayoutInfo where method = 'WISE', decrypt(details) and count
--    rows where wisePaymentLink is set and wiseEmail is empty/absent.
SELECT method, count(*) FROM "CreatorPayoutInfo" WHERE method = 'WISE' GROUP BY method;
-- (manual decrypt pass required for the link-only subset — see lib/encrypt.ts)

-- 2. CLOSED WISE_BATCH cycles with rows still PENDING/APPROVED and
--    wiseEligibleAtClose = true (a batch that never ran to completion, or ran
--    before the automatic switch was on, or was halted mid-batch by the
--    emergency stop -- lib/payout/wise-batch.ts:617-628):
SELECT pc.id AS "payCycleId", pc."brandId", count(p.id) AS stuck_rows
FROM "PayCycle" pc
JOIN "Payment" p ON p."payCycleId" = pc.id
WHERE pc.status = 'CLOSED'
  AND pc."payoutRoute" = 'WISE_BATCH'
  AND p.status IN ('PENDING', 'APPROVED')
  AND p."wiseEligibleAtClose" = true
GROUP BY pc.id, pc."brandId"
ORDER BY count(p.id) DESC;

-- 3. SENT rows with a NULL providerPayoutId (a MANDATORY persist per
--    lib/payout/wise-batch.ts's module doc -- its absence means the Wise webhook
--    can never join reconciliation to this row -- permanently stuck):
SELECT id, "brandId", "creatorId", "sentAt" FROM "Payment"
WHERE provider = 'WISE' AND status = 'SENT' AND "providerPayoutId" IS NULL
ORDER BY "sentAt" ASC;

-- 4. FAILED rows that still carry a providerPayoutId (ambiguous outcome that
--    later resolved definitively FAILED -- confirm each was genuinely rejected,
--    not a funding-indeterminate row someone force-marked FAILED prematurely):
SELECT id, "brandId", "creatorId", "providerPayoutId", "failureReason"
FROM "Payment" WHERE provider = 'WISE' AND status = 'FAILED'
  AND "providerPayoutId" IS NOT NULL;

-- 5. Orphaned WiseSpendReservation rows: COMMITTED reservations with no
--    corresponding open work (their cycle is no longer CLOSED-with-pending-rows,
--    or their paymentId's Payment is already terminal) -- these hold balance
--    that should have been released. See docs/RUNBOOK.md "Reservation
--    accumulation" for why this can currently only be fully swept by hand.
SELECT r.id, r."brandId", r."payCycleId", r."paymentId", r."amountCents", r.state, r."createdAt"
FROM "WiseSpendReservation" r
WHERE r.state = 'COMMITTED'
ORDER BY r."createdAt" ASC;
```

### 10.7 Alert delivery verified end-to-end

`recordAlert` (`lib/alerts/record.ts`) writes a `SystemAlert` row — it does **not**
send email itself. The `health-alert-digest` cron (runs every 10 minutes, see
`.env.example` "Ops alerting" section) reads open `SystemAlert` rows and emails the
recipient set: every `User.adminRole = ADMIN` email, **union** the
`ADMIN_ALERT_EMAILS` env override if set. Verify end-to-end before launch:

1. Confirm `ADMIN_ALERT_EMAILS` (or at least one real `adminRole=ADMIN` user) is
   set on the Railway service that owns the `housekeeping` role — the digest cron
   is `HEARTBEAT_OWNER`-mapped to `housekeeping` (`lib/worker/roles.ts`).
2. Trigger a synthetic alert (lowest-risk: temporarily point `REDIS_URL` at an
   unreachable host on a non-production service and observe the resulting
   connection-error alert, or use an existing WARN-severity alert code like
   `WISE_BATCH_KILLED_BY_SWITCH` by flipping a switch off with an eligible cycle —
   see 10.9 Phase 2) and confirm a real inbox receives the digest email within one
   10-minute cycle.
3. Confirm the digest email's deep link (`/brand/payments/<paymentId>` style links
   embedded in Wise alert `context`) resolves to a real page — the design spec
   flags (G7) that some pre-launch deep links pointed at routes that didn't exist;
   spot-check at least one Wise-sourced alert's link.

### 10.8 Backup / PITR checkpoint

1. Confirm Supabase Point-in-Time Recovery is enabled on the production project
   and note the current retention window.
2. Take (or confirm the existence of) a fresh manual backup/snapshot immediately
   before the Phase 1 migration runs.
3. Rehearse the migration + rollback on a prod-sized snapshot/staging clone before
   touching production: apply `20260722000000_wise_launch_gate`, confirm the app
   boots against it, then rehearse the platform-rollback procedure in
   `docs/RUNBOOK.md` §5 (roll Vercel + Railway back to the prior SHA while leaving
   the additive schema in place — never a schema rollback).

### 10.9 Phased rollout — go/no-go per phase

Each phase's go/no-go gate (spec §8): **zero duplicate sends, a durable provider
id on every SENT row, the expected creator/brand notification fired, a signed
webhook received, a successful poll fallback where exercised, a fresh
`wise-batch-payouts` heartbeat (see `docs/RUNBOOK.md` "Batch stuck"), an empty
unexplained queue depth, and zero open CRITICAL/ERROR alerts scoped to Wise
(`ALERT_SOURCES.WISE_BATCH_PAYOUTS` / `API_BRAND_WISE_PAYOUT` / `API_WISE_WEBHOOK`,
`lib/alerts/registry.ts`).** Any red finding → `docs/RUNBOOK.md` §5 rollback.

- **Phase 1 — dark, sandbox.** Deploy the clean release with both switches OFF and
  the allowlist empty (10.3). Confirm: app boots, `prisma migrate status` clean on
  both platforms, exactly one `wise-batch-payouts` heartbeat source (10.4), the UI
  correctly reports the feature not enabled for any brand (no dead "Coming soon"
  string, no hidden network calls — `PaymentIntegrationsCard.tsx`).
- **Phase 2 — sandbox proof.** With `PAYMENT_MODE=sandbox` still set, run the
  promoted sandbox smoke script (`scripts/smoke-wise-payout.ts`, `.env.example`
  `WISE_SANDBOX_*` block) against a real Wise sandbox account: recipient → quote →
  transfer → fund all succeed, the sandbox webhook fires and is verified
  (`lib/payout/wise-webhook.ts`), and a deliberately wrong signature is correctly
  rejected 401 (not 5xx).
- **Phase 3 — live manual canary** *(deferred — requires a live Wise token, a
  funded live balance, and a controlled recipient, none of which exist yet; do not
  attempt until all three are in hand)*. Add exactly one allowlisted brand (10.3
  step 2), keep `wiseAutoBatchEnabled` OFF, and send **one** minimal manual payout
  via the brand's own Pay-Now flow. **Known gap (see below): the manual Pay-Now
  route does not yet re-check the launch allowlist or `wiseAllSendsEnabled` at
  send time** — for this phase, the allowlist is enforced only indirectly (a
  non-allowlisted brand cannot *connect* Wise at all, since
  `app/api/brand/integrations/wise/route.ts` does call the gate), so restrict the
  canary to the one brand you deliberately connected and watch it manually rather
  than relying on the switches to contain scope.
- **Phase 4 — automatic canary.** One tiny, independently-checked cycle closed
  with `wiseAutoBatchEnabled` ON for the canary brand. Hold for at least one
  hourly reconciliation pass (24h preferred) before widening the allowlist.

### Known gaps to close before Phase 3/4 (verified against code, not assumed)

These are launch-relevant findings from reading the current code against
`WISE-DESIGN-SPEC.md`'s stated invariants — flagged here so this preflight doesn't
assert a safety property the code doesn't yet enforce. None of these block Phase 1
(dark) or Phase 2 (sandbox-only, no real brand data at risk), but should be closed
(or explicitly risk-accepted) before Phase 3:

1. **`resolvePayoutRoute` does not consult the launch allowlist.**
   `lib/pay-cycle-service.ts:709-739` routes a brand to `WISE_BATCH` based solely on
   `brandPayoutMethod = 'WISE'`, the `wiseAutoBatchEnabled` switch, and a
   `CONNECTED` integration status — it never calls
   `resolveEffectivePayoutGate`/`assertPayoutLaunchAllowed`. A brand that was
   allowlisted, connected Wise, and is later **removed** from the allowlist still
   closes cycles as `WISE_BATCH` until its integration is separately disconnected.
2. **The manual Wise Pay-Now route does not call the launch gate or the emergency
   stop.** `app/api/brand/payments/[id]/payout/wise/route.ts` never calls
   `assertPayoutLaunchAllowed` and never reads `wiseAllSendsEnabled` — it calls
   `sendWisePayout` without the `beforeFund` hook that the automatic batch wires to
   `getWiseAllSendsEnabled` (contrast `lib/payout/wise-batch.ts:206,617`). **In the
   current code, flipping `wiseAllSendsEnabled` OFF does NOT stop a manual Pay-Now
   click** — see `docs/RUNBOOK.md` "Wise payout rollback / emergency stop" for the
   reliable per-brand stop today (disconnect the integration).
3. **The manual Pay-Now route does not take the per-brand spend
   lock/reservation.** Only `lib/payout/wise-batch.ts` calls
   `acquireBatchSpendReservation`; nothing under `app/api/` does. A manual Pay-Now
   racing an automatic batch for the same brand can each read the balance before
   the other commits — the all-or-nothing guarantee currently covers
   batch-vs-batch, not manual-vs-batch.
4. **The admin settings PATCH route doesn't expose the new switches** (10.3) — no
   admin-UI regression risk (there's no UI wired to it either), but plan the
   direct-SQL workflow above until it's added.

None of these are gaps in a plan — they are the accurate current state of the code
this document describes. Re-run this check after each subsequent lane's PR merges
and delete resolved items.

---

## Quick Reference: Post-Deployment Verification

After everything is deployed, run through this minimal smoke test:

1. Visit `https://yourdomain.com` -- app loads without errors
2. Register a new account -- verification email arrives
3. Verify email -- redirects to dashboard
4. Connect an Instagram account -- OAuth flow completes
5. Upload a video -- appears in video library
6. Schedule a post for 2 minutes from now -- job appears in Redis
7. Wait for publish -- check Railway worker logs for success
8. Verify post appears on Instagram
9. Check Stripe webhook log -- no errors for test subscription events
