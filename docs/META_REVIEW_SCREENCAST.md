# Meta App Review — Screencast Re-submission Script

> **Goal:** Demonstrate the full end-to-end use of every requested permission so Meta approves them. Last submission failed because the screencast didn't show enough of the actual flow.
>
> **Permissions to demonstrate:** `instagram_business_basic`, `instagram_business_content_publish`, `instagram_business_manage_insights`, `pages_show_list`, `business_management`.

---

## Pre-recording checklist

Have these ready BEFORE you hit record:

- [ ] **Test Instagram Business Account:** `@writingwitheason` (or another IG Business account you own)
- [ ] **Linked Facebook Page:** the IG account must be linked to a Facebook Page (Instagram → Settings → Account → Linked accounts → Facebook). If not linked, do this first — the OAuth flow will reject any IG account without a linked Page.
- [ ] **A short test video** (.mp4, under 30 seconds, vertical 9:16 ideally) on your computer to upload during the demo
- [ ] **The app deployed and reachable at https://rippleugc.com** (or your production URL — Meta needs a real domain, not localhost)
- [ ] **You're logged out** of RippleUGC and Facebook in your browser (so the demo shows a real fresh sign-in)
- [ ] **Browser:** Chrome with all extensions disabled, no other tabs open
- [ ] **Recording tool:** Loom (recommended) or QuickTime. Record at 1920x1080.
- [ ] **Audio:** Either narrate clearly in English, OR add text overlays / captions explaining each step (Meta's review video guide accepts both)
- [ ] **App language is English everywhere** (RippleUGC is — confirmed)

---

## Total length target: 4–6 minutes

Don't go shorter than 3 min — Meta will reject for "insufficient detail." Don't go longer than 8 min — they stop watching.

---

## The shot list

### Scene 1 — Sign in to RippleUGC (~30 sec)

1. Browser opens to `https://rippleugc.com` → click "Login"
2. Sign in with email + password
3. Land on the Dashboard (`/dashboard`)

**Caption / narration:** _"This is RippleUGC, a content scheduling tool for creators."_

### Scene 2 — Connect Instagram via Facebook Login (~60 sec) ⭐ CRITICAL

This scene demonstrates `pages_show_list` and `business_management` (the user picking which Page → IG to connect).

1. Click **"Accounts"** in the sidebar → arrive at `/accounts`
2. Click the **"Connect Instagram"** button (top-right)
3. **Facebook OAuth dialog opens in a popup:**
   - Type your Facebook email + password
   - Click "Log In"
   - Facebook shows: _"RippleUGC is requesting access to: instagram_business_basic, instagram_business_content_publish, instagram_business_manage_insights, pages_show_list, business_management"_
   - Click **"Allow"** / **"Continue"**
4. **(If you have multiple Pages):** RippleUGC's Page Picker modal appears showing all your Facebook Pages with linked Instagram Business accounts. Click your test account's row → **"Connect"**.
5. Modal closes → toast: _"Instagram connected successfully!"_
6. The new account card appears in the Accounts grid with: profile picture, display name, @username, followers, following, posts count, and "Linked to FB Page: [name]"

**Caption / narration:** _"To connect Instagram, the user logs in with Facebook, grants permissions, picks which linked Instagram Business account to use. The page_show_list and business_management scopes let us list their Facebook Pages and find the connected Instagram Business account."_

> ⚠️ **The most common rejection cause** is skipping or cutting Scene 2. Show ALL of it: password entry, the consent screen with permission names visible, the Page picker, and the resulting connected card.

### Scene 3 — Show profile data is loaded (~30 sec)

Demonstrates `instagram_business_basic`.

1. The account card on `/accounts` already shows: avatar, display name, username, followers count, following, post count
2. **Pause for 2-3 seconds on the card** so reviewers can read the numbers
3. Optionally: refresh the page (F5) to prove the data is persisted

**Caption / narration:** _"After connecting, RippleUGC fetches the user's profile data — display name, profile picture, follower count, post count — using the instagram_business_basic permission."_

### Scene 4 — Schedule and publish a post (~90 sec) ⭐ CRITICAL

Demonstrates `instagram_business_content_publish`.

1. Click **"Post Planner"** in the sidebar → arrive at `/posts/create`
2. Click **"Upload Video"** → select your short test .mp4 → wait for upload
3. Type a caption: e.g., _"Demo post for Meta App Review — testing publish flow."_
4. Pick the test account (@writingwitheason) as the target
5. Set the schedule time to **2 minutes from now** (close enough for a live demo)
6. Click **"Schedule Post"**
7. Toast: _"Post scheduled."_
8. Click the **"Calendar"** tab on the Post Planner page → show the scheduled post on the calendar
9. **WAIT** for the scheduled time to pass and the post to publish (~2 min — you can speed this up in editing)
10. Refresh the calendar tab → status changes to **"Published"**
11. **Open Instagram on your phone or another tab** → navigate to @writingwitheason → show the post is actually live on Instagram

**Caption / narration:** _"The user uploads a video, writes a caption, schedules it. RippleUGC uses the instagram_business_content_publish permission to publish the Reel to their Instagram Business account at the scheduled time. Here it is live on Instagram."_

> ⚠️ Do NOT skip showing the post live on Instagram. Meta wants to confirm the publish actually worked — not just that you clicked the button.

### Scene 5 — View per-post + account-level insights (~60 sec)

Demonstrates `instagram_business_manage_insights`.

1. From the calendar / Post Planner, click into a published post → arrive at `/posts/[id]`
2. Scroll past the post details and Platform Performance section to the **"Instagram Insights"** card
3. **8 stat tiles visible** for that post: Reach, Views, Likes, Comments, Saves, Shares, Engagement rate, and (for Reels) Avg Watch time. Pause 2-3 sec so reviewers can read the per-post metrics
4. Navigate back to **Dashboard** in the sidebar
5. Scroll to the **"Instagram (last 30 days)"** widget right below the stat strip
6. **4 stat cards visible:** Reach, Engagement, Profile Taps, Net Followers — all aggregated over the last 30 days for the connected account. Pause 2-3 sec

**Caption / narration:** _"The post detail page uses instagram_business_manage_insights to fetch per-post metrics — reach, views, likes, comments, saves, shares, engagement rate, and average watch time for Reels. The dashboard widget uses the same permission to surface account-level reach, engagement, profile link taps, and net follower change over the last 30 days."_

### Scene 6 — Wrap-up (~10 sec)

1. Brief return to `/dashboard` showing the post in the recent activity
2. End frame

**Caption / narration:** _"This demonstrates the full flow: Facebook login, Page selection, Instagram Business profile data, content publishing, and post-level insights."_

---

## Recording tips

- **Full-screen the browser.** No bookmarks bar, no other tabs visible.
- **Move the mouse slowly** so reviewers can follow what you're clicking.
- **Each click hovers for ~1 sec before clicking** — gives the reviewer time to read button labels.
- **Add tooltip-style overlays** on buttons that aren't obvious (use Loom's drawing tool or ScreenFlow text annotations).
- **No cuts or speed-ups DURING a single permission's flow.** You can cut between scenes (e.g., between Scene 4 wait time and Scene 5) but not within Scene 2 or Scene 4.
- **Keep narration clear and slow.** If your accent is non-native English, use text captions instead.

---

## Re-submission

1. Go to: https://developers.facebook.com → your RippleUGC app → **App Review → Permissions and Features**
2. For each rejected permission (`instagram_business_basic`, `pages_show_list`, `instagram_business_content_publish`, `instagram_business_manage_insights`, `business_management`):
   - Click **"Edit Request"**
   - Upload the new screencast (one video covers all 5)
   - In **Notes to reviewer**, paste:

   > _Updated screencast (April 2026 re-submission). The video shows the full end-to-end flow:_
   >
   > 1. _User signs into RippleUGC._
   > 2. _User clicks "Connect Instagram", goes through the Facebook Login dialog, enters their Facebook credentials, and grants the requested permissions._
   > 3. _If they manage multiple Facebook Pages, they pick which Page (with a linked Instagram Business account) to connect — demonstrating `pages_show_list` and `business_management`._
   > 4. _Profile data (avatar, display name, follower count, media count) is fetched using `instagram_business_basic` and rendered on the Accounts page._
   > 5. _The user uploads a video, schedules a post, and the post is published to Instagram via `instagram_business_content_publish` (shown live on Instagram at the end of that scene)._
   > 6. _The user opens a published post (`/posts/[id]`) and scrolls down to the Instagram Insights section, then visits the Dashboard's "Instagram (last 30 days)" widget — both surfaces pull reach, views, engagement, follower change, and per-post insights (reach/views/likes/comments/saves/shares/engagement rate) via `instagram_business_manage_insights`._
   >
   > _All permissions are demonstrated end-to-end without cuts within each scene._
3. Submit all 5 permission requests together (Meta will review the same video for each).

---

## What changed in this re-submission vs the rejected one

The rejected screencast didn't include:
- The Facebook Login flow with consent screen visible
- The Page picker (proving `pages_show_list` + `business_management`)
- The actual published Instagram post being shown live
- A dedicated analytics screen pulling and displaying per-post insights

This script addresses all four. The codebase changes that made these demonstrable:
- Switched from Instagram Login API to Facebook Login for Business
- Added Page picker modal in `components/oauth/FacebookPagePickerModal.tsx`
- Profile data now loaded + displayed on `/accounts` (avatar, name, followers, etc.)
- Per-post Instagram insights surfaced on the post detail page (`/posts/[id]`) and an account-level "Instagram (last 30 days)" widget on the dashboard
