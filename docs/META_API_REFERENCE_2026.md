# Meta / Instagram Graph API Reference — 2026

> **Login route used by RippleUGC:** **Instagram API with Instagram Login** (host: `graph.instagram.com`). The Facebook Login for Business path is NOT used — users log in with Instagram credentials directly, no FB Page required.
> **API version to target:** v25.0 for FB-side endpoints; `graph.instagram.com` is unversioned.
> **Sources:** developers.facebook.com Instagram Platform docs, verified April 2026.

---

## 0. Critical Notes Up Front

- **Old scopes fully dead:** `instagram_basic`, `instagram_content_publish`, `instagram_manage_insights` were deprecated January 27, 2025. Use the `instagram_business_*` equivalents.
- **`impressions` is deprecated:** Removed v22.0+; dead for ALL versions after April 21, 2025. Use `views`.
- **`profile_views`, `website_clicks`, `email_contacts`** dead January 8, 2025. Use `profile_links_taps` (with `contact_button_type` breakdown).
- **No FB Page required.** The IG Login route returns the IG User ID directly in the token exchange response. No `me/accounts` lookup, no Page picker, no Page access token.
- **Two login paths exist.** RippleUGC uses **Instagram API with Instagram Login** (`graph.instagram.com`). The other option — Facebook Login for Business via `graph.facebook.com` — is NOT used. The endpoints below assume the Instagram Login path.

---

## 1. OAuth Dialog URL (Initiate Flow)

### Endpoint

```
GET https://www.instagram.com/oauth/authorize
```

### Required Parameters

| Parameter       | Value                                                  |
|-----------------|--------------------------------------------------------|
| `client_id`     | Your Meta App ID (numeric)                             |
| `redirect_uri`  | Your registered callback URL                           |
| `response_type` | `code`                                                 |
| `scope`         | Comma-separated permission list (see below)            |
| `state`         | CSRF nonce (we use `nonce[:campaignId]`)               |

### Scope String for RippleUGC

```
instagram_business_basic,instagram_business_content_publish,instagram_business_manage_insights
```

3 scopes total. NO page-level scopes needed — they only apply to the Facebook Login route.

### Full Example URL

```
https://www.instagram.com/oauth/authorize
  ?client_id=YOUR_APP_ID
  &redirect_uri=https://yourapp.com/api/oauth/facebook/callback
  &response_type=code
  &scope=instagram_business_basic,instagram_business_content_publish,instagram_business_manage_insights
  &state=NONCE
```

> Route path is `/api/oauth/facebook/callback` for legacy reasons even though the provider is Instagram. Don't be confused by the path name.

### Callback

On success, Meta redirects to `redirect_uri?code=AQB...&state=NONCE`. Code is valid for **1 hour**, single-use.

---

## 2. Token Exchange

### Step 1 — Code → Short-lived Token (with IG User ID)

```
POST https://api.instagram.com/oauth/access_token
Content-Type: application/x-www-form-urlencoded

client_id=YOUR_APP_ID
&client_secret=YOUR_APP_SECRET
&grant_type=authorization_code
&redirect_uri=https://yourapp.com/api/oauth/facebook/callback
&code=AQB...
```

**Response:**
```json
{
  "access_token": "IGQVJxxxxxxx",
  "user_id": 17841405822304914,
  "permissions": "instagram_business_basic,instagram_business_content_publish,..."
}
```

`user_id` may come back as a number or numeric string depending on Meta version — coerce to string. **This `user_id` IS the IG User ID** — no `me/accounts` lookup needed.

### Step 2 — Short-lived → Long-lived (60 days)

```
GET https://graph.instagram.com/access_token
  ?grant_type=ig_exchange_token
  &client_secret=YOUR_APP_SECRET
  &access_token=SHORT_LIVED_TOKEN
```

**Response:**
```json
{ "access_token": "IGQVJ...", "token_type": "bearer", "expires_in": 5184000 }
```

`expires_in: 5184000` = 60 days. Store with `expires_at = now + 5184000s`.

---

## 3. Get Instagram Business Profile Fields

**Base URL:** `https://graph.instagram.com/<IG_USER_ID>`

```
GET https://graph.instagram.com/17841405822304914
  ?fields=id,name,username,biography,profile_picture_url,followers_count,follows_count,media_count,website
  &access_token=LONG_LIVED_TOKEN
```

### Valid Fields in 2026

| Field                  | Status  |
|------------------------|---------|
| `id`                   | Active  |
| `name`                 | Active (display name) |
| `username`             | Active  |
| `biography`            | Active  |
| `profile_picture_url`  | Active  |
| `followers_count`      | Active  |
| `follows_count`        | Active  |
| `media_count`          | Active  |
| `website`              | Active  |
| `account_type`         | Active (PERSONAL / BUSINESS / CREATOR) |

---

## 4. Per-Post Media Insights

```
GET https://graph.instagram.com/<MEDIA_ID>/insights
  ?metric=<METRICS>
  &access_token=LONG_LIVED_TOKEN
```

### Metric Availability by Media Type (v25.0, 2026)

| Metric                          | FEED | REELS | STORY | Status         |
|---------------------------------|------|-------|-------|----------------|
| `reach`                         | Yes  | Yes   | Yes   | Active         |
| `impressions`                   | —    | —     | —     | **DEPRECATED** dead Apr 21 2025 |
| `likes`                         | Yes  | Yes   | —     | Active         |
| `comments`                      | Yes  | Yes   | —     | Active         |
| `saved`                         | Yes  | Yes   | —     | Active         |
| `shares`                        | Yes  | Yes   | Yes   | Active         |
| `total_interactions`            | Yes  | Yes   | Yes   | Active         |
| `views`                         | Yes  | Yes   | Yes   | Active (replaces plays/impressions) |
| `plays`                         | —    | —     | —     | **DEPRECATED** dead Apr 21 2025 |
| `ig_reels_avg_watch_time`       | —    | Yes   | —     | Active         |
| `ig_reels_video_view_total_time`| —    | Yes   | —     | Active         |

### Recommended Reel Metrics

```
metric=reach,views,likes,comments,saved,shares,total_interactions,ig_reels_avg_watch_time
```

### Recommended Feed Post Metrics

```
metric=reach,views,likes,comments,saved,shares,total_interactions
```

---

## 5. Account-Level Insights

```
GET https://graph.instagram.com/<IG_USER_ID>/insights
  ?metric=<METRICS>
  &period=day
  &metric_type=total_value
  &since=<UNIX_TS>
  &until=<UNIX_TS>
  &access_token=LONG_LIVED_TOKEN
```

### Available Metrics in 2026

| Metric                          | Period    | metric_type   | Status  |
|---------------------------------|-----------|---------------|---------|
| `reach`                         | day       | total_value   | Active  |
| `accounts_engaged`              | day       | total_value   | Active  |
| `total_interactions`            | day       | total_value   | Active  |
| `views`                         | day       | total_value   | Active  |
| `follows_and_unfollows`         | day       | total_value   | Active (breakdown: `follow_type`) |
| `profile_links_taps`            | day       | total_value   | Active (breakdown: `contact_button_type`) |
| `follower_demographics`         | lifetime  | total_value   | Active (use `timeframe`, not since/until) |
| `engaged_audience_demographics` | lifetime  | total_value   | Active |
| `impressions`                   | —         | —             | **DEPRECATED** dead Apr 21 2025 |
| `profile_views`                 | —         | —             | **DEPRECATED** dead Jan 8 2025 |
| `website_clicks`                | —         | —             | **DEPRECATED** dead Jan 8 2025 |

### `metric_type=total_value` is required

Without it some metrics fall back to legacy `values[]` arrays. Always specify.

---

## 6. Content Publishing (Reels)

Three-step flow, all on `graph.instagram.com`:

```
POST https://graph.instagram.com/<IG_USER_ID>/media
{ "media_type": "REELS", "video_url": "...", "caption": "..." }
Authorization: Bearer LONG_LIVED_TOKEN
→ { "id": "<container_id>" }
```

```
GET https://graph.instagram.com/<container_id>?fields=status_code&access_token=LONG_LIVED_TOKEN
→ { "status_code": "FINISHED" | "IN_PROGRESS" | "ERROR" | "EXPIRED" }
```

```
POST https://graph.instagram.com/<IG_USER_ID>/media_publish
{ "creation_id": "<container_id>" }
Authorization: Bearer LONG_LIVED_TOKEN
→ { "id": "<published_media_id>" }
```

Poll status every 5 seconds until `FINISHED` or `ERROR`. 25 publishes per 24 hours per IG account (hard limit).

---

## 7. Token Refresh

```
GET https://graph.instagram.com/refresh_access_token
  ?grant_type=ig_refresh_token
  &access_token=LONG_LIVED_TOKEN
```

Returns a new 60-day token. Only works while current token is still valid (we sweep 7 days before expiry). No `client_id` / `client_secret` needed for refresh — just the existing token.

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
| Which host for IG profile/insights? | `graph.instagram.com` |
| Which host for OAuth dialog? | `instagram.com/oauth/authorize` |
| Which host for short-lived token? | `api.instagram.com/oauth/access_token` |
| Which host for long-lived + refresh? | `graph.instagram.com` |
| Token type? | IG long-lived access token (60 day) |
| FB Page required? | **No** |
| Page access token used for? | Not used in IG Login route |
| Long-lived token lifetime? | 60 days (5184000s) |
| Refresh grant_type? | `ig_refresh_token` |
| `impressions` still usable? | No — dead after April 21, 2025 |
| Replacement for `impressions`? | `views` |
| `profile_views` / `website_clicks`? | Dead January 8, 2025 — use `profile_links_taps` |
| API version? | v25.0 (FB-side); graph.instagram.com is unversioned |
