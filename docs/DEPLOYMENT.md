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
- [ ] 7-day free trial activates on registration (check `trialEndsAt` in DB)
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
