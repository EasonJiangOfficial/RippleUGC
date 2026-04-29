# Meta App Review — Screencast Re-submission Script

> **Goal:** Demonstrate end-to-end use of every requested permission so Meta approves them.
>
> **Permissions to demonstrate:** `instagram_business_basic`, `instagram_business_content_publish`, `instagram_business_manage_insights`. (3 permissions — page-level scopes have been dropped along with the Facebook Login flow.)
>
> **Why the previous submission failed:** Meta rejected with "Screencast Not Aligned with Use Case Details" (Developer Policy 1.6). Per Meta's [Screen Recording Guide](https://developers.facebook.com/docs/app-review/submission-guide/screen-recordings/), each permission must show: (a) complete login from logged-out, (b) the consent screen with the permission name visible, (c) the app actually using the data the permission unlocks. Cuts inside a single permission's flow = rejection.

---

## Pre-recording checklist

- [ ] **Test Instagram Business Account:** `@writingwitheason` (must be Business or Creator — Personal accounts can't authorize this API)
- [ ] **The IG account must currently NOT be connected to RippleUGC** — start fresh so the OAuth flow is fully visible
- [ ] **A short test video** (.mp4, under 30 sec, vertical 9:16)
- [ ] **App deployed at https://rippleugc.com** (production URL, not localhost — Meta won't review localhost)
- [ ] **You're logged out** of RippleUGC AND Instagram in your browser
- [ ] **Browser:** Chrome, all extensions disabled, no other tabs visible
- [ ] **Recording resolution:** 1080p or higher (Meta requires 1080+)
- [ ] **App language is English** throughout (RippleUGC is — confirmed)
- [ ] **Captions/text overlays ready** — Meta says "Omit audio; our reviewers will not listen to it"

---

## Critical rules (Meta-documented; violating any = rejection)

1. **No cuts within a single permission's demonstration.** You can cut between scenes, but inside Scene 2 (login + consent) and Scene 4 (publish flow) — no cuts at all.
2. **Show the consent screen with permission names readable.** Pause for 2-3 sec on the consent screen so a reviewer can read each permission. Optionally zoom in.
3. **Show data populated, not zero/loading.** When showing follower count, post count, insights — they must have actual numbers visible. Don't show a freshly-connected account that hasn't synced yet.
4. **Show the published Reel LIVE on Instagram.** Don't just show RippleUGC saying "Published." Open Instagram in another tab/phone and navigate to the profile to confirm.
5. **English UI everywhere.** Confirmed.
6. **Captions over audio.** Meta omits audio. Use text overlays (Loom drawing tool, ScreenFlow text annotations, or Camtasia callouts) to label every button and explain every step.
7. **Recording length:** 4-6 minutes target. Under 3 min = "insufficient detail." Over 8 min = reviewers stop watching.

---

## The shot list

### Scene 1 — Sign in to RippleUGC (~30 sec)

1. Browser at `https://rippleugc.com` → click **"Login"**
2. Sign in with email + password
3. Land on Dashboard

**Caption:** _"Signing into RippleUGC, a content scheduling tool for creators."_

### Scene 2 — Connect Instagram (~60 sec) ⭐ CRITICAL — covers `instagram_business_basic` partially

**Hard rule: NO cuts in this scene.** Show the entire flow continuously.

1. Click **"Accounts"** in sidebar → land at `/accounts`
2. Click **"Connect Instagram"** button (caption: _"User clicks Connect Instagram"_)
3. Popup opens at `instagram.com/oauth/authorize`
4. **Pause for 2 sec on the IG login screen** (caption: _"Instagram OAuth login dialog"_)
5. Type Instagram username → type password → click "Log In"
6. **The consent screen appears.** Pause **3 full seconds** on this screen and use a text overlay/zoom to highlight:
   - `instagram_business_basic`
   - `instagram_business_content_publish`
   - `instagram_business_manage_insights`
7. Click **"Allow"**
8. Popup closes → toast appears: "Instagram connected successfully!"
9. The account card on `/accounts` displays: profile picture, display name, @username, **follower count, following count, post count** (must be populated — not zero)

> If your card shows zeros, **wait 10 seconds and refresh** before recording — the profile sync runs async after the OAuth callback. Or record this scene a second time after waiting.

### Scene 3 — Show profile data (~20 sec) — covers `instagram_business_basic` fully

1. Pause for 3 seconds on the populated account card
2. **Text overlay:** _"RippleUGC fetched profile data using `instagram_business_basic` — display name, follower count, post count."_
3. Refresh the page (F5) to prove data is persisted server-side, not just transient

### Scene 4 — Schedule and publish a Reel (~120 sec) ⭐ CRITICAL — covers `instagram_business_content_publish`

**Hard rule: NO cuts within this scene either.** You can cut between waiting for the scheduled time and the next scene, but not inside the create+schedule+publish steps.

1. Click **"Post Planner"** in sidebar → `/posts/create`
2. Click **"Upload Video"** → select test .mp4 → wait for upload to complete (caption: _"Uploading video"_)
3. Type a caption like _"Demo post for Meta App Review."_
4. Pick the test account (@writingwitheason) as the target
5. Set schedule time to **2 minutes from now**
6. Click **"Schedule Post"** → toast: "Post scheduled."
7. Click the **"Calendar"** tab → show the scheduled post on the calendar
8. **WAIT** until the scheduled time passes (you can speed up here in editing — this is between-scene, not within-scene)
9. Refresh the calendar → status changes to **"Published"**
10. **Open a NEW browser tab → Instagram.com → search @writingwitheason → click into their profile → show the Reel live**
11. Pause 3 seconds on the live Instagram post

**Text overlay throughout Scene 4:** _"RippleUGC publishes the Reel via `instagram_business_content_publish`. Final shot shows the Reel live on Instagram, confirming the publish succeeded."_

### Scene 5 — View insights (~60 sec) — covers `instagram_business_manage_insights`

> **The insights MUST be populated with real numbers.** Newly-published posts often show zero for the first hour. **Wait at least 30-60 minutes** between Scene 4 and Scene 5 (or post manually a day before so insights have data).

1. Back in RippleUGC, click into the published post → `/posts/[id]`
2. Scroll to the **"Instagram Insights"** card
3. Pause for 4 seconds — show **all 8 stat tiles populated** with real numbers: Reach, Views, Likes, Comments, Saves, Shares, Engagement rate, Avg Watch time
4. Navigate to **Dashboard**
5. Scroll to the **"Instagram (last 30 days)"** widget
6. Pause for 3 seconds — show **4 stat cards populated**: Reach, Engagement, Profile Taps, Net Followers

**Text overlay:** _"Per-post and account-level insights pulled via `instagram_business_manage_insights`."_

### Scene 6 — Wrap-up (~10 sec)

1. Brief return to `/dashboard`
2. End frame

---

## Re-submission steps

1. Go to https://developers.facebook.com → your app → **App Review → Permissions and Features**
2. **Confirm app uses "Instagram API with Instagram Login"** (Instagram → API setup with Instagram login). NOT Facebook Login for Business.
3. **Remove these permissions** from your active App Review request entirely:
   - `pages_show_list` (FB Page enumeration — not used)
   - `pages_read_engagement` (FB Page reads — not used)
   - `business_management` (Business Manager — not used)
   - `public_profile` (auto-granted, never needs review)
4. For each of the 3 remaining permissions:
   - Click **"Edit Request"**
   - Upload the new screencast (single video covers all 3)
   - In **Notes to reviewer**, paste the relevant section below

### Notes for reviewer — `instagram_business_basic`

> _RippleUGC uses `instagram_business_basic` to populate the user's connected-account card with their Instagram profile information. The screencast shows the user clicking Connect Instagram (00:30), going through the Instagram OAuth flow including the consent screen where this permission is visible (00:45 — paused 3 sec for readability), and the resulting account card displaying the fetched profile picture, display name, follower count, following count, and post count (~02:00). All fields are populated with real values fetched from `graph.instagram.com/{ig-user-id}` immediately after OAuth completes._

### Notes for reviewer — `instagram_business_content_publish`

> _RippleUGC uses `instagram_business_content_publish` to publish Reels to the user's Instagram Business/Creator account on a schedule. The screencast shows the user uploading a video (~02:30), writing a caption, scheduling the post, then the post transitioning to Published status (~04:30), and finally the Reel shown live on the user's Instagram profile (~04:45) confirming the publish succeeded via this permission._

### Notes for reviewer — `instagram_business_manage_insights`

> _RippleUGC uses `instagram_business_manage_insights` to surface per-post and account-level metrics so creators can track performance. The screencast shows the per-post Insights view (~05:15) with reach, views, likes, comments, saves, shares, engagement rate, and average watch time populated with real values, plus the account-level "Instagram (last 30 days)" widget on the Dashboard (~05:45) showing reach, engagement, profile link taps, and net follower change._

---

## Why this version should pass when the previous didn't

The rejected screencast was missing one or more of:
- The complete login flow (started from a connected state, didn't show OAuth)
- A populated account card (showed zeros or loading)
- The published Reel **live on Instagram** (only showed RippleUGC saying "Published")
- Populated analytics (showed the UI but not real numbers)
- Captions explaining each step (Meta doesn't listen to audio)

This script addresses all five. If you follow it exactly — especially the "no cuts within a permission's flow" rule and the "wait for insights to populate" rule — Meta should approve all 3 permissions.
