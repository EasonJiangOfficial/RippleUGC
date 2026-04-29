# Meta App Review — Screencast Re-submission Script

> **Goal:** Demonstrate end-to-end use of every requested permission so Meta approves them.
>
> **Permissions to demonstrate:** `instagram_business_basic`, `instagram_business_content_publish`, `instagram_business_manage_insights`. (3 permissions — page-level scopes have been dropped along with the Facebook Login flow.)

---

## Pre-recording checklist

- [ ] **Test Instagram Business Account:** `@writingwitheason` (or another IG Business or Creator account you own — Personal accounts will NOT work)
- [ ] **A short test video** (.mp4, under 30 sec, vertical 9:16) on your computer
- [ ] **App deployed and reachable at https://rippleugc.com** (production URL, not localhost)
- [ ] **You're logged out** of RippleUGC and Instagram in your browser
- [ ] **Browser:** Chrome with all extensions disabled, no other tabs open
- [ ] **Recording tool:** Loom or QuickTime, 1920x1080
- [ ] **Audio:** Narrate clearly OR add text overlays — both are accepted
- [ ] **App language is English** (RippleUGC is — confirmed)

---

## Total length target: 4–6 minutes

Don't go shorter than 3 min — Meta will reject for "insufficient detail." Don't go longer than 8 min.

---

## The shot list

### Scene 1 — Sign in to RippleUGC (~30 sec)

1. Browser opens to `https://rippleugc.com` → click "Login"
2. Sign in with email + password
3. Land on the Dashboard (`/dashboard`)

**Caption / narration:** _"This is RippleUGC, a content scheduling tool for creators."_

### Scene 2 — Connect Instagram (~45 sec) ⭐ CRITICAL

1. Click **"Accounts"** in the sidebar → arrive at `/accounts`
2. Click the **"Connect Instagram"** button
3. **Instagram OAuth dialog opens in a popup:**
   - Type your Instagram username + password
   - Click "Log In"
   - Instagram shows the consent screen: _"RippleUGC is requesting access to: instagram_business_basic, instagram_business_content_publish, instagram_business_manage_insights"_
   - Click **"Allow"**
4. Popup closes → toast: _"Instagram connected successfully!"_
5. The new account card appears in the Accounts grid with: profile picture, display name, @username, followers, following, post count

**Caption / narration:** _"To connect Instagram, the user logs into Instagram, grants the three requested permissions. We use the Instagram API with Instagram Login flow — no Facebook Page required."_

> ⚠️ **Show ALL of Scene 2:** the credential entry, the consent screen with all three permission names visible, and the connected card with profile data. This is the most common rejection cause.

### Scene 3 — Profile data is loaded (~30 sec)

Demonstrates `instagram_business_basic`.

1. The account card on `/accounts` shows: avatar, display name, username, follower count, following, post count
2. **Pause for 2-3 seconds** so reviewers can read the numbers
3. Optionally: refresh the page (F5) to prove data is persisted

**Caption / narration:** _"After connecting, RippleUGC fetches the user's profile data — display name, profile picture, follower count, post count — using the instagram_business_basic permission."_

### Scene 4 — Schedule and publish a post (~90 sec) ⭐ CRITICAL

Demonstrates `instagram_business_content_publish`.

1. Click **"Post Planner"** in the sidebar → arrive at `/posts/create`
2. Click **"Upload Video"** → select your test .mp4 → wait for upload
3. Type a caption: _"Demo post for Meta App Review — testing publish flow."_
4. Pick the test account (@writingwitheason) as the target
5. Set schedule time to **2 minutes from now**
6. Click **"Schedule Post"** → toast: _"Post scheduled."_
7. Click the **"Calendar"** tab → show the scheduled post on the calendar
8. **WAIT** for the scheduled time (~2 min — you can speed this up in editing)
9. Refresh the calendar → status changes to **"Published"**
10. **Open Instagram on your phone or another tab** → navigate to @writingwitheason → show the post is live

**Caption / narration:** _"The user uploads a video, writes a caption, schedules it. RippleUGC uses instagram_business_content_publish to publish the Reel to their Instagram Business account at the scheduled time. Here it is live on Instagram."_

> ⚠️ Do NOT skip showing the post live on Instagram. Meta wants to confirm the publish actually worked.

### Scene 5 — View per-post + account-level insights (~60 sec)

Demonstrates `instagram_business_manage_insights`.

1. From the calendar, click the published post → arrive at `/posts/[id]`
2. Scroll to the **"Instagram Insights"** card
3. **8 stat tiles visible:** Reach, Views, Likes, Comments, Saves, Shares, Engagement rate, Avg Watch time. Pause 2-3 sec
4. Navigate to **Dashboard**
5. Scroll to the **"Instagram (last 30 days)"** widget
6. **4 stat cards visible:** Reach, Engagement, Profile Taps, Net Followers — aggregated for the connected account. Pause 2-3 sec

**Caption / narration:** _"The post detail page uses instagram_business_manage_insights to fetch per-post metrics — reach, views, likes, comments, saves, shares, engagement rate, average watch time. The dashboard widget surfaces account-level reach, engagement, profile link taps, and net follower change over the last 30 days."_

### Scene 6 — Wrap-up (~10 sec)

1. Brief return to `/dashboard` showing the post in recent activity
2. End frame

**Caption / narration:** _"This demonstrates the full flow: Instagram login, profile data, content publishing, and post-level insights."_

---

## Recording tips

- **Full-screen the browser.** No bookmarks bar, no other tabs visible.
- **Move the mouse slowly** so reviewers can follow what you're clicking.
- **Each click hovers ~1 sec before clicking** — gives the reviewer time to read button labels.
- **No cuts within a single permission's flow.** You can cut between scenes (e.g., between Scene 4 wait time and Scene 5) but not within Scene 2 or Scene 4.
- **Keep narration clear and slow.** If your accent is non-native English, use text captions instead.

---

## Re-submission

1. Go to: https://developers.facebook.com → your RippleUGC app → **App Review → Permissions and Features**
2. Make sure the app has **Instagram API with Instagram Login** product enabled (not Facebook Login for Business)
3. Confirm the OAuth redirect URI under that product is `https://rippleugc.com/api/oauth/instagram/callback`
4. **Remove these permissions from your active App Review request** (we no longer need them):
   - `pages_show_list`
   - `pages_read_engagement`
   - `business_management`
   - `public_profile` (auto-granted)
5. For each remaining permission (`instagram_business_basic`, `instagram_business_content_publish`, `instagram_business_manage_insights`):
   - Click **"Edit Request"**
   - Upload the new screencast (one video covers all 3)
   - In **Notes to reviewer**, paste:

   > _Updated screencast (April 2026 re-submission). The video shows the full end-to-end flow:_
   >
   > 1. _User signs into RippleUGC._
   > 2. _User clicks "Connect Instagram", goes through the Instagram Login dialog, enters their Instagram credentials, and grants the three requested permissions._
   > 3. _Profile data (avatar, display name, follower count, media count) is fetched using `instagram_business_basic` and rendered on the Accounts page._
   > 4. _The user uploads a video, schedules a post, and the post is published to Instagram via `instagram_business_content_publish` (shown live on Instagram at the end of that scene)._
   > 5. _The user opens a published post (`/posts/[id]`) and scrolls to the Instagram Insights section, then visits the Dashboard's "Instagram (last 30 days)" widget — both surfaces pull reach, views, engagement, follower change, and per-post insights via `instagram_business_manage_insights`._
   >
   > _All permissions are demonstrated end-to-end without cuts within each scene._
6. Submit all 3 permission requests together (Meta reviews the same video for each).

---

## What changed in this re-submission

- **Switched from Facebook Login for Business → Instagram API with Instagram Login.** Users now log in directly with Instagram credentials. No Facebook Page required.
- **Dropped 4 permissions:** `pages_show_list`, `pages_read_engagement`, `business_management`, `public_profile`. They were only needed for the Facebook Login route.
- **Removed Page picker UI.** The Instagram Login flow returns the IG User ID directly — no need to enumerate Facebook Pages.
- **Profile and insights now query `graph.instagram.com`** instead of `graph.facebook.com`.
