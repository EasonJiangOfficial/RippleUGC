# Meta / Instagram Graph API Reference — 2026

> **API version to target:** `v25.0` (latest stable). Replace `<API_VERSION>` with `v25.0` throughout.
> **Sources:** developers.facebook.com Instagram Platform docs + Facebook Graph API docs, verified April 2026.

---

## 0. Critical Notes Up Front

- **Old scopes fully dead:** `instagram_basic`, `instagram_content_publish`, `instagram_manage_insights` were deprecated January 27, 2025. Use the `instagram_business_*` equivalents.
- **`impressions` is deprecated:** Removed from v22.0+; dead for ALL versions after April 21, 2025. Use `views` (replacing plays/impressions for Reels) and `reach`.
- **`profile_views`, `website_clicks`, `email_contacts`** deprecated v21.0+, dead January 8, 2025. Use `profile_links_taps` (with `contact_button_type` breakdown) instead.
- **Page access token vs IG user token:** For `/{ig-user-id}/insights` you need the **Instagram User access token** (or Facebook User access token for Facebook Login). The Page access token is needed only for Page-level operations, not IG insights.
- **Two login paths exist.** RippleUGC uses **"Facebook Login for Business"** (Graph API path via `graph.facebook.com`). The "Instagram Login" path uses `graph.instagram.com` and `api.instagram.com`. The docs below cover the Facebook Login path.

---

## 1. OAuth Dialog URL (Initiate Flow)

**Recommended approach in 2026:** Use the raw `scope` parameter with the `extras` channel flag for IG onboarding.

### Endpoint

```
GET https://www.facebook.com/v25.0/dialog/oauth
```

### Required Parameters

| Parameter     | Value                                                        |
|---------------|--------------------------------------------------------------|
| `client_id`   | Your Meta App ID                                             |
| `display`     | `page`                                                       |
| `extras`      | `{"setup":{"channel":"IG_API_ONBOARDING"}}`                  |
| `redirect_uri`| Your registered callback URL                                 |
| `response_type` | `code` (recommended)                                       |
| `scope`       | Comma-separated permission list (see below)                  |

### Scope String for RippleUGC

```
instagram_business_basic,instagram_business_content_publish,instagram_business_manage_insights,pages_show_list,business_management,public_profile,pages_read_engagement
```

### Full Example URL

```
https://www.facebook.com/v25.0/dialog/oauth
  ?client_id=YOUR_APP_ID
  &display=page
  &extras={"setup":{"channel":"IG_API_ONBOARDING"}}
  &redirect_uri=https://yourapp.com/api/oauth/facebook/callback
  &response_type=code
  &scope=instagram_business_basic,instagram_business_content_publish,instagram_business_manage_insights,pages_show_list,business_management,public_profile,pages_read_engagement
```

### Callback

On success, Meta redirects to `redirect_uri?code=AQBx...`. The code is valid for **1 hour**, single-use.

---

## 2. Token Exchange

### Step 1 — Code → Short-lived User Token

```
POST https://graph.facebook.com/v25.0/oauth/access_token
Content-Type: application/x-www-form-urlencoded

client_id=YOUR_APP_ID
&client_secret=YOUR_APP_SECRET
&redirect_uri=https://yourapp.com/api/oauth/facebook/callback
&code=AQBx...
```

**Short-lived token response:**
```json
{ "access_token": "EAACEdEose0...", "token_type": "bearer" }
```
Expires in ~1 hour. Exchange immediately.

### Step 2 — Short-lived → Long-lived (60 days)

```
GET https://graph.facebook.com/v25.0/oauth/access_token
  ?grant_type=fb_exchange_token
  &client_id=YOUR_APP_ID
  &client_secret=YOUR_APP_SECRET
  &fb_exchange_token=SHORT_LIVED_TOKEN
```

**Long-lived response:**
```json
{ "access_token": "lZAfb...", "token_type": "bearer", "expires_in": 5184000 }
```
`expires_in: 5184000` = **60 days**. Store with `expires_at = now + 5184000s`.

---

## 3. List Pages a User Manages

```
GET https://graph.facebook.com/v25.0/me/accounts
  ?fields=id,name,access_token,instagram_business_account
  &access_token=USER_ACCESS_TOKEN
```

### Response Shape

```json
{
  "data": [
    {
      "id": "134895793791914",
      "name": "My Brand Page",
      "access_token": "EAACw...",
      "instagram_business_account": { "id": "17841405309211844" }
    }
  ],
  "paging": { "cursors": { "before": "...", "after": "..." } }
}
```

- `id` = Facebook Page ID
- `access_token` = Page access token (long-lived if user token is long-lived)
- `instagram_business_account.id` = IG User ID — use this for all IG API calls
- If `instagram_business_account` is absent, the Page has no linked Instagram Business account — filter these out in the picker

---

## 4. Get Instagram Business Profile Fields

**Base URL:** `https://graph.facebook.com/v25.0/<IG_USER_ID>`

```
GET https://graph.facebook.com/v25.0/17841405309211844
  ?fields=id,name,username,biography,profile_picture_url,followers_count,follows_count,media_count,website
  &access_token=USER_ACCESS_TOKEN
```

### Valid Fields in 2026

| Field                  | Status  | Notes                                              |
|------------------------|---------|----------------------------------------------------|
| `id`                   | Active  | App-scoped IG User ID                             |
| `name`                 | Active  | Display name                                      |
| `username`             | Active  | Public                                            |
| `biography`            | Active  | Public                                            |
| `profile_picture_url`  | Active  | Public                                            |
| `followers_count`      | Active  | Public                                            |
| `follows_count`        | Active  | Requires token                                    |
| `media_count`          | Active  | Public                                            |
| `website`              | Active  | Public                                            |
| `account_type`         | **NOT in graph.facebook.com IG User object** — only via `graph.instagram.com/me` (Instagram Login path) |

### Example Response

```json
{
  "id": "17841405309211844",
  "name": "RippleUGC Test Brand",
  "username": "rippleugc",
  "biography": "Creator platform",
  "profile_picture_url": "https://example.com/pic.jpg",
  "followers_count": 4821,
  "follows_count": 310,
  "media_count": 87,
  "website": "https://rippleugc.com"
}
```

---

## 5. Per-Post Media Insights

```
GET https://graph.facebook.com/v25.0/<MEDIA_ID>/insights
  ?metric=<METRICS>
  &access_token=USER_ACCESS_TOKEN
```

### Metric Availability by Media Type (v25.0, 2026)

| Metric                          | FEED | REELS | STORY | Status         |
|---------------------------------|------|-------|-------|----------------|
| `reach`                         | Yes  | Yes   | Yes   | Active         |
| `impressions`                   | —    | —     | —     | **DEPRECATED** v22.0+, dead Apr 21 2025 |
| `likes`                         | Yes  | Yes   | —     | Active         |
| `comments`                      | Yes  | Yes   | —     | Active         |
| `saved`                         | Yes  | Yes   | —     | Active         |
| `shares`                        | Yes  | Yes   | Yes   | Active         |
| `total_interactions`            | Yes  | Yes   | Yes   | Active         |
| `views`                         | Yes  | Yes   | Yes   | Active (replaces plays/impressions) |
| `plays`                         | —    | —     | —     | **DEPRECATED** v22.0+, dead Apr 21 2025 |
| `ig_reels_avg_watch_time`       | —    | Yes   | —     | Active         |
| `ig_reels_video_view_total_time`| —    | Yes   | —     | Active         |
| `profile_visits`                | Yes  | —     | Yes   | Active         |
| `profile_activity`              | Yes  | —     | Yes   | Active (breakdown: `action_type`) |
| `follows`                       | Yes  | —     | Yes   | Active         |
| `replies`                       | —    | —     | Yes   | Active         |

### Recommended Reel Metrics

```
metric=reach,views,likes,comments,saved,shares,total_interactions,ig_reels_avg_watch_time
```

### Recommended Feed Post Metrics

```
metric=reach,views,likes,comments,saved,shares,total_interactions,profile_visits
```

---

## 6. Account-Level Insights

```
GET https://graph.facebook.com/v25.0/<IG_USER_ID>/insights
  ?metric=<METRICS>
  &period=day
  &metric_type=total_value
  &since=<UNIX_TS>
  &until=<UNIX_TS>
  &access_token=USER_ACCESS_TOKEN
```

> Token type: **Instagram User access token**. Page access token is NOT correct here.

### Available Metrics in 2026

| Metric                          | Period    | metric_type   | Status  |
|---------------------------------|-----------|---------------|---------|
| `reach`                         | day       | total_value   | Active  |
| `accounts_engaged`              | day       | total_value   | Active  |
| `total_interactions`            | day       | total_value   | Active  |
| `likes`                         | day       | total_value   | Active  |
| `comments`                      | day       | total_value   | Active  |
| `shares`                        | day       | total_value   | Active  |
| `saves`                         | day       | total_value   | Active  |
| `views`                         | day       | total_value   | Active  |
| `follows_and_unfollows`         | day       | total_value   | Active (breakdown: `follow_type`) |
| `profile_links_taps`            | day       | total_value   | Active (breakdown: `contact_button_type`) — REPLACES `profile_views`/`website_clicks` |
| `follower_demographics`         | lifetime  | total_value   | Active (use `timeframe`, not since/until) |
| `engaged_audience_demographics` | lifetime  | total_value   | Active |
| `impressions`                   | —         | —             | **DEPRECATED** dead Apr 21 2025 |
| `profile_views`                 | —         | —             | **DEPRECATED** dead Jan 8 2025 |
| `website_clicks`                | —         | —             | **DEPRECATED** dead Jan 8 2025 |

### `metric_type=total_value` is required

Without it some metrics fall back to legacy `values[]` arrays. Always specify.

### Example Request

```
GET https://graph.facebook.com/v25.0/17841405309211844/insights
  ?metric=reach,accounts_engaged,total_interactions,views,follows_and_unfollows,profile_links_taps
  &period=day
  &metric_type=total_value
  &since=1745280000
  &until=1745884800
  &access_token=TOKEN
```

### Example Response

```json
{
  "data": [
    {
      "name": "reach",
      "period": "day",
      "title": "Accounts reached",
      "total_value": { "value": 224, "breakdowns": [] },
      "id": "17841405309211844/insights/reach/day"
    }
  ]
}
```

---

## 7. Token Refresh

```
GET https://graph.instagram.com/refresh_access_token
  ?grant_type=ig_refresh_token
  &access_token=LONG_LIVED_TOKEN
```

Returns a new 60-day token. Only works while current token is still valid. Refresh before expiry.

---

## 8. Rate Limits

### App-level
```
Calls per rolling hour = 200 × Daily Active Users
```

### Monitor via response headers
```
X-App-Usage: {"call_count": 42, "total_cputime": 18, "total_time": 25}
```
Back off when `call_count` > 80.

### IG Content Publishing
- **25 posts per 24 hours** per Instagram account (hard limit).

---

## 9. Quick Decision Reference

| Question | Answer |
|----------|--------|
| Which host for IG profile/insights? | `graph.facebook.com` (Facebook Login path) |
| Token type for IG insights? | Instagram User access token |
| Page token used for? | Publishing via Page-backed IG, Page read ops |
| Long-lived token lifetime? | 60 days (5184000s) |
| `impressions` still usable? | No — dead after April 21, 2025 |
| Replacement for `impressions`? | `views` |
| `profile_views` / `website_clicks`? | Dead January 8, 2025 — use `profile_links_taps` |
| `account_type` field on FB Login path? | Not available |
| API version to target? | v25.0 |
