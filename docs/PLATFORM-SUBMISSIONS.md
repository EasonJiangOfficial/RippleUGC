# Platform API Submission Guide

Step-by-step guides for getting Instagram and TikTok API access approved for production use.

> **Current status:** Both platforms are in sandbox/development mode, which limits usage to test users only. Production access requires completing the app review process described below.

---

## Instagram (Meta App Review)

### Scopes Required

From `app/api/oauth/instagram/route.ts`, the app requests:

- `instagram_business_basic` -- read profile info, media list
- `instagram_business_content_publish` -- publish Reels via the Content Publishing API

### APIs Used

| Endpoint | Purpose | File |
|---|---|---|
| `POST /{ig-user-id}/media` | Create Reels media container | `lib/posting/instagram.ts` |
| `GET /{container-id}` (fields: `status_code,status`) | Poll container until FINISHED | `lib/posting/instagram.ts` |
| `POST /{ig-user-id}/media_publish` | Publish the container | `lib/posting/instagram.ts` |
| `GET /{ig-user-id}/media` (fields: `id,caption,media_type,media_url,thumbnail_url,timestamp,like_count,comments_count`) | Sync existing posts | `lib/sync/instagram-sync.ts` |
| `GET /{media-id}` (fields: `ig_reels_video_view_count`) | Fetch Reel view counts | `lib/sync/instagram-sync.ts` |
| `GET /me` (fields: `id,username`) | Get connected account info | `app/api/oauth/instagram/callback/route.ts` |
| `GET /access_token` (grant_type: `ig_exchange_token`) | Exchange for long-lived token (60 days) | `app/api/oauth/instagram/callback/route.ts` |

All calls use Instagram Graph API **v21.0** (`https://graph.instagram.com/v21.0`).

### Prerequisites

Before submitting for review, you must have:

1. **A Meta Developer account** -- https://developers.facebook.com/
2. **A registered Meta App** with "Instagram" product added
3. **A verified business** in Meta Business Suite (required for `instagram_business_content_publish`)
4. **A privacy policy URL** -- must be publicly accessible and linked in App Settings > Basic
5. **A data deletion callback URL or instructions** -- required by Meta; add under App Settings > Basic > Data Deletion
6. **App icon and description** filled in under App Settings > Basic

### Submission Steps

1. Go to https://developers.facebook.com/apps/ and select your app.
2. Navigate to **App Review > Permissions and Features**.
3. Request the following permissions:
   - `instagram_business_basic`
   - `instagram_business_content_publish`
4. For each permission, you must provide:
   - **A detailed description** of how the permission is used (e.g., "Our app allows users to schedule and auto-publish Reels to their Instagram Business account at a chosen time.")
   - **A screen recording** (screencast) demonstrating the complete user flow:
     1. User logs in to RippleUGC
     2. User connects their Instagram account via OAuth
     3. User uploads a video and schedules it for publishing
     4. The video is published as a Reel on Instagram
   - **Step-by-step written instructions** matching the screen recording
5. Submit for review.

### Screen Recording Tips

- Use a **real Instagram Business or Creator account** (not a personal account).
- Show the full OAuth flow: clicking "Connect Instagram" through to the redirect back.
- Show a video being uploaded, a publish time being set, and the Reel appearing on Instagram.
- Keep it under 3 minutes. No audio required but captions/annotations help.
- Upload the video directly to the submission form (MP4, under 50MB).

### Common Rejection Reasons

| Reason | How to Avoid |
|---|---|
| Privacy policy missing or not accessible | Host a real privacy policy page at a stable URL. Do not use a placeholder. |
| Data deletion URL missing | Implement a `/api/data-deletion` endpoint or provide manual instructions. |
| Screen recording does not show the permission in use | Make sure the recording clearly shows content being published, not just OAuth. |
| App description too vague | Be specific: "RippleUGC is a social media scheduling tool that publishes Reels to Instagram on behalf of Business accounts." |
| Business not verified | Complete Meta Business Verification before submitting (Settings > Business Verification in Meta Business Suite). |
| Using personal Instagram account in demo | Use a Business or Creator account. Personal accounts cannot use the Content Publishing API. |

### Timeline

- Typical review: **1-5 business days**
- Complex cases or resubmissions: up to 2 weeks
- You receive email notifications at the Meta Developer account email

### Token Lifecycle

- Short-lived token: exchanged immediately during OAuth callback
- Long-lived token: **60 days**, obtained via `ig_exchange_token` grant
- Must be refreshed proactively before expiry (the app handles this via a token-refresh cron)

---

## TikTok (Developer Console Review)

### Scopes Required

From `app/api/oauth/tiktok/route.ts`, the app requests:

- `user.info.basic` -- read basic profile (open_id, union_id, display_name, avatar)
- `user.info.profile` -- read username
- `user.info.stats` -- read follower/following counts
- `video.list` -- list user's published videos
- `video.publish` -- publish videos via Content Posting API
- `video.upload` -- upload video content

### APIs Used

| Endpoint | Purpose | File |
|---|---|---|
| `POST /v2/post/publish/video/init/` | Initiate video publish (PULL_FROM_URL method) | `lib/posting/tiktok.ts` |
| `POST /v2/post/publish/status/fetch/` | Poll publish status until PUBLISH_COMPLETE | `lib/posting/tiktok.ts` |
| `GET /v2/user/info/` (fields: `open_id,union_id,display_name,username,avatar_url`) | Fetch user profile after OAuth | `app/api/oauth/tiktok/callback/route.ts` |
| `POST /v2/oauth/token/` | Exchange auth code for access/refresh tokens | `app/api/oauth/tiktok/callback/route.ts` |

All calls use the TikTok API v2 (`https://open.tiktokapis.com/v2`).

The app uses the **PULL_FROM_URL** method for publishing, where TikTok pulls the video from a publicly accessible URL (S3 presigned URL).

### Prerequisites

Before submitting for review, you must have:

1. **A TikTok Developer account** -- https://developers.tiktok.com/
2. **A registered app** in the TikTok Developer Portal
3. **Content Posting API** product added to your app
4. **A privacy policy URL** and **terms of service URL** configured in app settings
5. **OAuth redirect URI** configured: `{NEXTAUTH_URL}/api/oauth/tiktok/callback`

### Submission Steps

1. Go to https://developers.tiktok.com/ and open your app.
2. Navigate to **Manage apps > [Your App] > Submit for review**.
3. Under **Products**, ensure "Login Kit" and "Content Posting API" are both added.
4. For each scope/product, provide:
   - **Use case description**: Explain what the app does and why each scope is needed (e.g., "RippleUGC schedules video posts to TikTok on behalf of creators. We use video.publish and video.upload to post videos at scheduled times using the PULL_FROM_URL method.")
   - **A demo video** showing the end-to-end flow:
     1. User logs in to RippleUGC
     2. User connects their TikTok account via OAuth
     3. User uploads a video and sets a scheduled publish time
     4. The video appears on the user's TikTok profile
   - **App screenshots** showing the main UI
5. Submit for review.

### Demo Video Tips

- Use a **real TikTok account** (sandbox test accounts are fine for development, but the demo should show realistic usage).
- Show the complete OAuth consent screen and the permissions being granted.
- Clearly show a video being published to TikTok, not just uploaded to your app.
- MP4 format, keep it concise (under 3 minutes).

### Common Rejection Reasons

| Reason | How to Avoid |
|---|---|
| Missing or incomplete use case description | Clearly explain the scheduling use case and why each scope is needed. |
| Demo video does not show actual publishing | Record the full flow including the video appearing on TikTok. |
| Privacy policy missing or incomplete | Must cover TikTok data collection, storage, and deletion policies. |
| App not using approved scopes correctly | Only request scopes you actually use. All 6 scopes listed above are used in the codebase. |
| Redirect URI mismatch | Ensure the URI in TikTok Developer Portal exactly matches `{NEXTAUTH_URL}/api/oauth/tiktok/callback`. |

### Timeline

- Typical review: **1-5 business days**
- Rejections include specific feedback; fix and resubmit
- TikTok sends email notifications to the developer account email

### Token Lifecycle

- Access token: **24 hours** -- short-lived, must be refreshed frequently
- Refresh token: **365 days** -- used to obtain new access tokens
- The app stores both tokens (encrypted) and should refresh the access token before each publish job

---

## Checklist Before Submitting Either Platform

- [ ] Privacy policy URL is live and publicly accessible
- [ ] Data deletion mechanism is implemented (Meta requires this; TikTok recommends it)
- [ ] OAuth redirect URIs match exactly between code and developer console
- [ ] App description clearly states the scheduling/publishing use case
- [ ] Screen recording / demo video covers: login, connect account, upload video, publish
- [ ] Business verification is complete (Meta requirement)
- [ ] All environment variables are set for the target environment (`INSTAGRAM_APP_ID`, `INSTAGRAM_APP_SECRET`, `TIKTOK_CLIENT_KEY`, `TIKTOK_CLIENT_SECRET`)
- [ ] The app works end-to-end in the test/sandbox environment before submitting
