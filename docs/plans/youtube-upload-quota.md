# YouTube "daily upload limit": what burns it, and the quota request

Measured 2026-09-30 from production (read-only). Owner action items are at the bottom.

## What the error really is

Every YouTube quota failure in the last 30 days (80 PostLog lines, 31 posts) is the
same Google error:

> 429 Quota exceeded for quota metric 'Video Uploads', limit 'Video Uploads per day',
> service youtube.googleapis.com, consumer project_number:&lt;N&gt;

- One project number, every time.
- It is **not Ripple's Google Cloud project**. It matches neither our OAuth client
  (`GOOGLE_CLIENT_ID`) nor our Data API key (`GOOGLE_API_KEY`), which are both in
  Ripple's own project. Checked on 2026-09-30.
- All 148 YouTube accounts are on `POST_FOR_ME`. The other 3 are `PARTNER`, and
  `YOUTUBE_DIRECT` has 0 accounts. So the uploads run on **Post for Me's shared
  YouTube app**, and the quota that runs out is PFM's. It is shared with every other
  PFM customer.
- The metric counts **uploads**, not Data API units. Ripple's reads (inspiration
  refresh, boosted-views refresh; about 3 units per creator per refresh, capped at
  9,000 units/day by `lib/scrape/youtube-data-budget.ts`) spend units on **Ripple's**
  project. They cannot touch this limit. No read-path change can fix it, so none was made.

## Ripple's own volume is not what exhausts it

| PT day | Ripple YT uploads | quota failures (posts) | first failure (PT) |
|---|---|---|---|
| 09-01 | 20 | 2 | 21:32 |
| 09-02 | 25 | 1 | 22:33 |
| 09-04 | 10 | 8 | 16:31 |
| 09-05 | 16 | 5 | 16:53 |
| 09-23 | 0 | 2 | 20:26 |
| 09-26 | 2 | 2 | 17:01 |
| 09-29 | 0 | 2 | 14:49 |

On 09-29 Ripple uploaded **zero** videos, but the limit was already gone by 14:49 PT.
Other PFM customers drain it during the day. It resets at midnight Pacific. Over the last
14 days Ripple averaged about 2 uploads/day, with a peak of 25/day on 09-02.

## What shipped in code (branch `fix/youtube-quota`)

A quota failure no longer strands the post. `lib/posts/youtube-quota-defer.ts` queues the
target for 00:05 Pacific after the next reset. It uses the existing `autoRetryAt` sweep,
which runs every 5 min and at worker boot. It re-defers each night for up to 3 days after
the post's slot. The creator is told it will go out automatically. No bytes reach YouTube
when this error fires (it fails at "start resumable upload session"). The replay also
adopts any PFM post that did go live, so it cannot double-post.

## The real fix: get Ripple its own upload quota

Two routes. Both move uploads onto **Ripple's** Google project, and both need that
project's quota raised:

1. **PFM White-Label for YouTube (pick this).** In the PFM dashboard, go to Project →
   Configure → YouTube and paste Ripple's Google OAuth client ID and secret. No code
   change is needed. Existing YouTube accounts must reconnect once, under Ripple's app
   name. Same pattern as `docs/plans/tiktok-cap-fix.md` A1.
2. **`YOUTUBE_DIRECT`.** The code already exists (`lib/providers/youtube-direct.ts`) but
   is reviewer-only. Choosing it means opening the routing in `lib/providers/registry.ts`
   and re-auth. ⚠️ `lib/sync/youtube-sync.ts` then uses `search.list` (100 units) for the
   first sync. That would share Ripple's 10,000 units with uploads (1,600 each), so switch
   it to `playlistItems.list` first. Do not pick this route without that change.

Stopgap while either is in progress: ask PFM to raise the upload limit on their shared
YouTube project (email below).

### Email to Post for Me (owner sends)

> Subject: YouTube "Video Uploads per day" quota exhausted on your shared app
>
> Hi. Our YouTube uploads through your API fail most afternoons (Pacific) with
> `429 Quota exceeded ... limit 'Video Uploads per day'` on your Google project, on days
> when we uploaded 0-2 videos ourselves. Can you (1) raise that limit, and (2) tell us
> the steps to move our project to White-Label for YouTube with our own Google OAuth
> client, including whether our connected YouTube channels must re-authorise?

## Draft: YouTube API Services - Audit and Quota Extension Form

Form: https://support.google.com/youtube/contact/yt_api_form . Submit this for
**Ripple's** project (the one holding `GOOGLE_CLIENT_ID`) once uploads move onto it.
Only the owner can submit. Placeholders are in `<angle brackets>`.

**Organisation / contact:** RippleUGC, `<owner name>`, `<owner email>`, rippleugc.com

**Google Cloud project number:** `<Ripple project number, the prefix of GOOGLE_CLIENT_ID>`

**API client / app name:** RippleUGC

**Describe your app / service:**
RippleUGC is a scheduling and campaign platform for user-generated-content (UGC)
creators. Creators connect their own YouTube channel with OAuth
(`youtube.upload`, `youtube.readonly`). They upload a short-form video, set the title,
privacy and made-for-kids flag, and pick a time. RippleUGC uploads that video to
**the creator's own channel** at that time. Creators get paid by brands per view, so we
also read public view counts on their own uploads.

**Which API endpoints do you use, and why?**
- `videos.insert`: publishes the creator's scheduled video to their own channel. This is
  the only write.
- `channels.list`, `playlistItems.list`, `videos.list` (batched, up to 50 IDs per call):
  read the creator's own uploads and their view counts for payout.
- No path that runs today calls `search.list`. The `YOUTUBE_DIRECT` first sync does, and it will be switched to `playlistItems.list` before that route opens.

**Expected daily usage:**
- Uploads: measured average about 2/day, peak 25/day (2026-09-02), across 149 connected
  channels. We ask for headroom of **100 uploads/day** as creator count grows.
- Units: 100 × 1,600 (`videos.insert`) = 160,000, plus about 1,000/day of reads at
  3 units per creator refresh = **about 165,000 units/day** requested (and a
  **Video Uploads per day** limit of 100).

**How do you use the data / compliance:**
- A creator's content only ever goes to that creator's own channel, after they schedule
  it themselves. We never mass-upload and never post content the creator did not make.
- Made-for-kids is set explicitly per video (COPPA). Title and privacy are set by the
  creator.
- OAuth tokens are encrypted at rest (AES-256-GCM). Creators can disconnect at any time,
  and revoking access stops all calls.
- We cache view counts and refresh them on a schedule. We do not store other channels'
  data. Privacy policy: `<https://rippleugc.com/privacy>`. Terms: `<https://rippleugc.com/terms>`.
- The app follows the YouTube API Services Terms of Service and Developer Policies.
  `<confirm before submitting: YouTube branding and links shown wherever YouTube data appears>`

**Quota exhaustion handling:** a daily cap is enforced in code (`lib/scrape/youtube-data-budget.ts`).
An upload that hits the limit is deferred to after the Pacific reset, never retried in a loop.

**Screencast:** `<link: connect channel → schedule → video appears on channel → view count shown>`

## Update 2026-10-16: the YOUTUBE_DIRECT route is built, behind a switch (OFF)

Google's docs (2026-10-08) now give `videos.insert` its own bucket: 100 uploads/day,
1 unit each, per project. So Ripple's own project gives Ripple a dedicated 100/day
with no quota form. Measured: 70 posts hit PFM's shared limit in 14 days; Ripple
uploads about 7/day (peak 25). The audit form above is not needed.

`YOUTUBE_DIRECT_ROLLOUT` (lib/providers/youtube-rollout.ts), unset = `off`:

| value | connects | prompt | publish of a YOUTUBE_DIRECT row |
|---|---|---|---|
| `off` (any unknown value) | reviewers direct, everyone else Post for Me | none | reviewers only (unchanged) |
| `quota` | every YouTube connect/reconnect direct | channels that hit the shared limit in 30 days | everyone |
| `all` | every YouTube connect/reconnect direct | every Post for Me YouTube channel | everyone |

- A reconnect converts the creator's Post for Me row IN PLACE (same id): PFM rows
  store `platformUserId` = the `UC…` channel id (154/154 measured), which is what
  Google returns. lib/connected-account/youtube-direct-connect.ts.
- In-flight Post for Me uploads are not cancelled or re-sent: the PFM recovery cron
  settles them by the target's providerPostId and the kept `providerAccountId`;
  replays ask PFM first (lib/posts/retry-publish.ts).
- Ripple's own 429 'Video Uploads per day' defers to 00:05 Pacific exactly like PFM's.
- First sync uses channels.list + playlistItems.list (1 unit/page), not search.list.
- PFM reconcile and the PFM webhook leave YOUTUBE_DIRECT rows alone while the switch
  is on. `off` lets Post for Me win again: that is the rollback.
- Set the variable on BOTH Vercel (routes, prompt) and the Railway publish worker
  (publish guard), then redeploy both. app/layout.tsx reads it at render.

Google Cloud console, Ripple's project (the one holding `GOOGLE_CLIENT_ID`), before
turning it on: OAuth consent screen **In production** (in "Testing", refresh tokens
die after 7 days and only test users can connect); **verification granted** for the
sensitive scopes `youtube.upload` + `youtube.readonly`; the redirect URI
`https://www.rippleugc.com/api/oauth/youtube/callback` registered on that client
(NEXTAUTH_URL is www); YouTube Data API v3 enabled.

## Owner to-do

1. Send the PFM email above. Only the owner can send it.
2. Choose the White-Label route, then submit the form above for Ripple's project.
3. After this branch deploys, run the one-off backfill so the two stranded @RagztheYapper
   targets go out on their own (dry run first):
   `railway run --project a0d9d0f8-61b4-4800-8c2c-4688b7b4597b --environment production --service Scheduler-Poster -- npx tsx scripts/backfill-youtube-quota-deferrals.ts [--apply]`
