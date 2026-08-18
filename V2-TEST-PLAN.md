# Ripple V2 — What To Test

**Branch** `feat/ripple-v2-hyper-credits` · **commit** `d896e341` · **890 commits ahead of `origin/main`**
**Revised 2026-08-17.** The previous version described commit `74ea92b1`; **567 commits and 1,692 files have landed since**, so this replaces it rather than updating it.

**Nothing here is in production.** This branch has never been pushed.

---

## Start here

The dev server is already running:

**http://localhost:3000**

To restart it:

```bash
cd "/Users/easonjiangabc/Documents/Local Dev Projects/RippleUGC/.claude/worktrees/ripple-v2"
npm run dev
```

> **The port is 3000, not 3200.** The old plan said 3200 and was wrong. This worktree's `NEXTAUTH_URL` is `http://localhost:3000`, and sign-in cookies are host-only — on the wrong port, login fails in a way that looks like a code bug. If Next prints `Another next dev server is already running` it silently falls back to another port and you will test a stale build. Read the banner. Kill a stray by PID (`lsof -nP -iTCP:3000 -sTCP:LISTEN -t`), never `pkill -f`.

### Four accounts — password `RippleLocal!2026` for all

| Account | Plan | What it exists to test |
|---|---|---|
| `easonjiang.business@gmail.com` | **MAX** | Full Ripple agent, credits, everything |
| `easonjiangabc@gmail.com` | **ADMIN** | Admin pages, "Unlimited" credits, Log in as |
| `lite@ripplelocal.test` | **LITE** | ⚠️ That LITE never sees a credit number |
| `trial@ripplelocal.test` | **TRIAL** | The 5-free-posts gate (0 spent, undecided) |

The last two were created for this pass. Both real accounts are ADMIN/MAX with the trial already settled, which left the two riskiest areas untestable.

**Neither real account has Discord linked**, so either exercises the "not linked" state.

### Which database

A **local Postgres clone** (`localhost:5434/ripple_dev`, 109 migrations, current). Safe to write to. Holds **179 users** and **18,587 creator videos**, so the agent has a real corpus.

> ⛔ The **repo root** `.env.local` points at **production**. Never start the app from the repo root. If you see traffic to `rippleugc.com` or Supabase, stop — wrong directory.

---

## Do not file these as bugs

| Thing | Why |
|---|---|
| **Stripe checkout** | No key locally. You can drive the UI to the redirect, no further. **No pack cards will appear at all** — that is the missing key, not a bug. |
| **Any email** | No Resend key. Mail queues `PENDING` and never sends. |
| **Real posting** | Publishing is deliberately blocked. It is the only thing between a stray click and a real post from a real connected account. **Never enable it locally.** |
| **Payouts** | Sandbox mode. Do not flip it. |
| **2FA** | Off locally — no mail provider, so a code could never arrive. |
| **Repeated login failures** | The rate limiter returns the same message as a wrong password. Wait it out. |
| **A research answer taking minutes** | Legitimate, up to ~30 min. Only a wait that ends with no answer *and* no "still running, check History" notice is a bug. |
| **Rate limits** | 10 research asks/hour, 20 help messages/hour, 20 batches/hour. Real and intended. |

**The Ripple agent works locally** — both model keys are present, so research, retrieval and the confirm card all run for real.

> ⚠️ **Uploads go to the real production S3 bucket.** Nothing is deleted or overwritten, but a test clip is a real object in real storage.

---

## Two failure modes only a human catches

Both have shipped in this repo before and neither shows up in tests:

- **A missing space between words** (`20credits` instead of `20 credits`). The production build strips it; the test suite keeps it. Only reading the screen catches it.
- **A spinner that never stops.** The old spinner idiom is banned repo-wide, so a circle spinning forever is itself the defect.

When reporting, note **which account** (tier usually matters), the URL, what you did, what happened, what you expected. A screenshot beats a description.

---

# 1 · The Ripple agent

Newest and least-walked. Start here.

### Getting in

- [ ] Floating circle, bottom right, is the **Ripple mark** (not a "?"). Click opens **full screen** directly, no small popover.
- [ ] The mark stays legible in **both** light and dark.
- [ ] Empty state: centred mark, heading **"Ask the Ripple agent"**, chips below. **No subtitle, no bullets, no card grid** — removed on purpose, do not report the absence.

### The `+` command menu

Clicking a command **fills the box and focuses it. It never sends.** Footer says so.

**Find** — Top videos · What a creator is doing · Formats that are working · Pull the scripts *(Pro/Max)*
**Make** — Script ideas · Adapt a script *(Pro/Max)* · Write hooks · Why did this work
**Do** *(both Pro/Max)* — Fill my week · Plan a campaign week
**Learn** — Connect a TikTok account · Schedule a post · Billing and plans

- [ ] Every command loads its sentence into the box without sending.
- [ ] On a non-Pro account the 4 gated commands are greyed with a **lock** and the reason "Pro and Max"; clicking does nothing.
- [ ] Menu opens **upward**, closes on Escape *without* closing the whole agent, and does not overflow at 390px.
- [ ] Typing `/` does nothing special. There are deliberately **no slash commands**.

### Suggestion pills

- [ ] With no campaigns or niches: exactly **2** chips, never zero.
- [ ] With campaigns/niches: up to **5**, the 2 general ones always last.
- [ ] Clicking a pill **submits immediately** — unlike command-menu items.
- [ ] A very long campaign name displays truncated but **submits in full**.

### Routing — help vs research

- [ ] `How do I connect a TikTok account?` → answers in about a second, no Sources rail.
- [ ] `Why isn't my post publishing?` → must answer **fast (help)**. If this queues a long research job, that is the bug this rule exists to prevent.
- [ ] `What's trending in my niche?` → research.
- [ ] A pasted TikTok/IG/YouTube link → **always** research, even inside a "how do I" sentence.
- [ ] Something vague (`tell me something interesting`) → answers fast rather than stalling.

### Research, end to end

- [ ] Sources appear **before** the answer text.
- [ ] `[1]`-style markers are clickable and scroll to the matching source; a marker with no source renders as plain text, never a broken button.
- [ ] A script block gets a **Copy** pill that flips to **Copied**.
- [ ] Navigate away mid-ask and come back — it resumes rather than showing an empty bubble forever.
- [ ] Double-click submit rapidly — exactly **one** job is created.
- [ ] Ask for scripts: capped at **25**, honoured at the cap rather than refused.

### ⚠️ Nothing in the window — the bug you already hit

- [ ] Ask about a niche and week with genuinely nothing in it. It must **say so plainly** and label anything older as outside the window, with real dates. A card reading "2mo ago" while the text claims "this week" is the defect.
- [ ] Ask about a niche you do not hold (try "gardening"). It must say it has nothing, **not** return unrelated videos from your other niches.

### The confirm card — six states

Reach it with **Fill my week**.

- [ ] Before any click the card shows: row count, campaign (or "Not tied to a campaign"), video dates, script tally, timing, and **"0 credits now"**. Nothing hidden behind a toggle.
- [ ] Un-tick a row, confirm — only kept rows are added.
- [ ] Un-tick every row — button disables with "Pick at least one video to add."
- [ ] Double-click confirm — exactly one write.
- [ ] **applied** vs **replay**: reload after confirming. It must read **"Already added"**, never a fresh success, and must not add a second set.
- [ ] **partial**: some rows fail — each failure named, and **no retry button**.
- [ ] **expired**: wait out the hour. Grey, not red.
- [ ] Ask to plan more than 20 — refused, not silently truncated.

### The schedule

- [ ] "Start yesterday" → **refused, not shifted.** Falls back to "about an hour from now".
- [ ] "Start today" → also refused. Earliest valid start is **tomorrow**.
- [ ] "50 a day" → clamped to **20**. "0 a day" → clamped to **1**. Neither is refused.
- [ ] "Next Friday, 3 a day" → timing row reads `Starts <date>, 3 a day`, and rows land between **09:00 and 21:00 Eastern**, rising across at least two days.

### Plan tiers on the agent

| Tier | Gets |
|---|---|
| **PRO / MAX / ADMIN** | Everything: full research, scripts, propose and confirm |
| **LITE** | Research that can **look, not act** — 3 sources max, no scripts, no confirm card |
| **TRIAL / FREE** | Help agent only |

- [ ] LITE tier plate reads exactly **"Ripple agent, limited"**.
- [ ] LITE sources stop at **[3]**.
- [ ] LITE asking for scripts gets hooks and captions only, zero transcript text.
- [ ] LITE pasting a link — the link is dropped silently, the question still answered, never refused.
- [ ] LITE asking to add rows — **no confirm card ever appears**.
- [ ] **Hunt for the inverse too**: a PRO/MAX account capped at 3 sources, shown an upgrade notice, or missing the confirm card.

---

# 2 · ⚠️ LITE must never see a credit number

**The single most damaging regression on this branch.** LITE is structurally outside the credit system — not "a plan with zero credits". Log in as `lite@ripplelocal.test` and check each independently.

- [ ] **Sidebar**: the credits block is **entirely absent**. Not a "0", not a greyed meter — nothing.
- [ ] **`/credits`**: no balance, no meter, no history. Shows the "your plan posts through the API and never touches credits" notice with a **See plans** link.
- [ ] **Network tab** on `/credits`: the balance response contains **no numeric field at all** — no balance, no allotment, no costs. Not even a zero.
- [ ] **Campaign wizard**: choosing boosted shows the ineligible notice and an upgrade link, with **no credit or dollar figures**.
- [ ] **Boost panel** on an existing campaign: same — no numbers, even for a moment while loading.
- [ ] **Posting as LITE** succeeds with no credit check of any kind.
- [ ] **Trying to edit or premium-post as LITE**: if reachable at all, the refusal must be about **plan eligibility** ("upgrade to Pro or Max"), never "insufficient credits".

**The one deliberate exception:** `/billing` shows real stranded credits to someone who downgraded from PRO/MAX, so they know the money is not lost. That is intended — but it must appear **only** there. On the sidebar or `/credits`, it is the regression.

---

# 3 · Money

**Live rates** — post **0.5 credits per platform** (so 1 platform = $0.50, 4 = $2.00), edit **4 credits flat** regardless of platforms, boosted campaign **50 credits/month**. API posting is **free on every plan**. 1 credit = $1.

**Allotments** — PRO **90**/month, MAX **190**/month, LITE none. **Credits roll over and never expire.**
**List prices** — LITE $49, PRO $149, MAX $349. **Included boosted** — PRO 1, MAX 3, LITE 0.

### Sidebar readout

- [ ] PRO/MAX expanded: balance, meter, and a costs line reading **`Post 0.5 · Edit 4`**. A hardcoded "2" would be the stale old price.
- [ ] Collapsed rail: icon and bare number only — **no meter, no button**. Must not clip the 64px rail.
- [ ] Balance at or under **5** credits: status reads **"Low"** in a warning colour.
- [ ] Frozen account: reads **"On hold"**, and the top-up link is **replaced** by a sentence. **Money must not appear to lift a freeze.**
- [ ] ADMIN: reads the word **"Unlimited"** — never a number, never "Infinity".

### `/credits`

- [ ] PRO/MAX: balance, and a sentence estimating remaining posts and edits from the real rates.
- [ ] Two sliders — videos a month, and how many need editing. The second clamps to the first. The page must state it **assumes 3 platforms per post**; without that line it under-quotes by up to 4×.
- [ ] **No pack cards appear locally** (no Stripe key). Expected.
- [ ] ⚠️ **Worth a look**: the ADMIN copy says an admin can still buy a pack, but the API may refuse ADMIN the same as LITE. If the page offers something the server rejects, that is a real inconsistency.

### The trial — 5 posts, no clock

Use `trial@ripplelocal.test`.

- [ ] **Nowhere** should say "days", "week", "expires in", or show a countdown. Only "N of your 5 free videos left".
- [ ] Publish 5, then try a 6th — you are walled to the plan-choice page.
- [ ] A post that was scheduled but **failed** to publish must **not** count toward the 5.
- [ ] A trialing account has **no credit account at all** and is treated like LITE everywhere in section 2 — even though its plan reads MAX.

### Boosted, and the no-crossover rule

- [ ] A **normal** campaign's posts never reach the partner rail, even on MAX.
- [ ] A **boosted** campaign's posts never silently fall back to free posting without a visible reason.
- [ ] Un-boosting refunds nothing for the current period — the UI must say so **before** you confirm, not after.
- [ ] On PRO with 2 boosted campaigns, the **oldest** stays free and the newer one is the 50-credit charge.
- [ ] Every "upgrade" refusal has a real clickable **"Choose a plan"** link to `/pricing`. Check the wizard, the boost panel, and the boosted-picker page.
- [ ] Check spacing in that copy: **"2 of your plan's"** not "2of", **"50 credits a month"** not "50credits".

---

# 4 · Support and Discord

### `/support`

- [ ] FAQs expand and collapse.
- [ ] The **bug and feedback form** offers four types: **Bug**, **Feature Request**, **Usability**, **Other**. Submit one of each, with and without a screenshot.
- [ ] Success screen offers an "ask in Discord" button going to the same place as the card at the top.

### Discord — three states, one button each

- [ ] **Not linked** → one button, **"Connect Discord"**. There must **not** be a second "join server" button.
- [ ] **Linked, channel ready** → **"Open your support channel"**, deep-linking into your private channel.
- [ ] **Linked, no channel yet** → **"Open Discord"** with the invite. **This state is a legitimate wait of up to 10 minutes** — a background job creates the channel. Do not report it as missing inside that window.
- [ ] Onboarding has a Discord-join step reflecting real membership.
- [ ] `/remind` and `/note` in the server: if they do not appear in the picker, that is **probably not a code bug** — the commands must be registered manually per server. Check before filing.

---

# 5 · Org, admin, editor

### ⚠️ Two different impersonations — do not confuse them

- **"View as"** (org leader previewing a member) is **read-only by design**. Every save is blocked. **A bug found this way is inconclusive** and must be retried as the real account.
- **"Log in as"** (Admin → Manage) is **full act-as**, and writes go through normally. A bug found this way is real.

### Admin

- [ ] Admin pages need the ADMIN role; a normal account gets a clear "Admin only" message, not a crash.
- [ ] "Log in as" a creator, make a real edit — it should actually save.
- [ ] Destructive actions each confirm first: delete user, delete brand, demote yourself.
- [ ] The edit job queue lives inside the **Editors** tab. There is no separate Jobs tab — do not look for one.

### Brand and community

- [ ] Brand dashboard tiles: **Videos, Views, Qualified, Audience, Payouts**. Community swaps in **Members** and has **no** Qualified tile.
- [ ] Range tabs (All time / Day / Week / Month / Cycle) all load data.
- [ ] Set a reminder on a creator due today, then open the dashboard — it should appear. If a creator belongs to two orgs, a reminder from one must **not** show to the other.
- [ ] Team management lives on the **team** page, not a separate members page.

### Editors

- [ ] `/editor/orgs` offers both **apply to a team** and **join by code**. Try an invalid code and an expired one.
- [ ] Accept one application and decline another from the org side; confirm the editor sees the result.
- [ ] **Withdrawals require Discord.** Try with Discord unlinked, then linked but not in the server, then fully joined. Each has its own message, and a withdrawal only ever **requests** — no money moves from that page.

### Not there on purpose

**VA warmup is deleted.** No warmup routes exist. If you know it from production, do not go looking. The *word* "warmup" still appears elsewhere legitimately.

---

# 6 · Creator core

Everything a creator touches before org/admin/editor work. Use **http://localhost:3000** from the ripple-v2 worktree (see **Start here** for accounts and the wrong-port trap). Log in with the four test accounts there unless a step says to sign up fresh.

**Mark `[NEW]` / `[CHANGED]`** against commit `74ea92b1` — the baseline the old plan used. Epic `d896e341` is current.

---

### Sign up and login

**`/register`** — creator-only public sign-up. Brands and communities are provisioned by the team, never self-created here.

- [ ] Eyebrow reads **"Creator sign-up"** (or **"Editor sign-up"** when `?callbackUrl=/become-editor`).
- [ ] Password under 8 characters is refused **client-side** with `Password must be at least 8 characters` — no round-trip.
- [ ] Invalid email format gets a plain-English message, not a server 400.
- [ ] Duplicate email → **409** path: the UI offers sign-in, not a silent failure.
- [ ] **`?plan=lite|pro|max`** on the URL: heading mentions the tier; after verify the server-echoed plan drives routing to **`/pricing?plan=<tier>`** when there is no `callbackUrl`. `[CHANGED]`
- [ ] **`?inviteToken=...`** is stashed and auto-accepted once authenticated — works for email and Google alike.
- [ ] Verify step: 6-digit code input; resend shows a **neutral** notice (anti-enumeration — the API always returns 200). A **429** shows a wait message and cooldown; a **5xx** shows failure **without** arming the cooldown.
- [ ] After verify, auto sign-in runs. If that fails (wrong password vs an old unverified row), you land on **`/login?verified=1`**, not back on register where you'd 409.
- [ ] Google sign-up button present; behaves like email path for invite tokens.

**`/login`** — shared `LoginForm`; this page owns post-auth routing only.

- [ ] Eyebrow **"Creator access"**, description **"Sign in to your account"**.
- [ ] Default `callbackUrl` when absent: **`/posts/create`** (Auto Poster), not `/dashboard`. `[CHANGED]`
- [ ] A **BRAND** session is signed out immediately and bounced to **`/login/brand`** with the internal callback preserved when present — dual-account bridge must survive.
- [ ] VA/editor/coaching landings use **`resolveLoginRedirect`** — same rule as middleware, so login and deep links cannot drift.
- [ ] Footer link **"Looking for Brand login?"** → `/login/brand`.
- [ ] Wrong password and rate-limit share the same message locally — wait it out; not a code bug (see **Do not file these as bugs**).
- [ ] 2FA is off locally — no code can arrive. Do not enable it here.

---

### Onboarding and first landing

New creators are **no longer forced** through `/onboarding`. `AppLayout` auto-completes `onboardingCompleted` and sends them to Auto Poster; the wizard remains for **Settings → Replay Setup Guide**. `[CHANGED]`

**First login (fresh account or `trial@ripplelocal.test`)**

- [ ] Lands on **`/posts/create`** (tab **New video**), not `/onboarding` and not `/dashboard`. `[CHANGED]`
- [ ] The inline **setup roadmap card** appears (dashboard + Auto Poster) until the **plan** step completes — see Roadmap below.
- [ ] **`focusMode`** greys sidebar items that wait on roadmap steps; it clears when **`plannedPostCount > 0`**, not when you publish. `[CHANGED]`

**`/onboarding`** (replay only — Settings re-arms the flag first)

Six steps when replayed; resumable via localStorage + existing campaign detection.

- [ ] Step 1 — join an open campaign or create your own.
- [ ] Steps 2–4 — default hashtags, daily video limit, pay structure (base + view bonuses). Brand replicas skip to accounts after step 1.
- [ ] Step 5 — connect Instagram/TikTok (**skippable**).
- [ ] Step 6 — tour cards mention campaign page, Auto Poster, finances; **Drive is optional** in copy — never required. `[CHANGED]`
- [ ] **Skip** and **Finish** both PATCH `/api/user/onboarding-complete` and route home (finish → campaign page when one exists).
- [ ] Already-completed visit (without replay) bounces to Auto Poster.

---

### `/pricing`

Ungated checkout surface — still sells **Lite, Pro, Max** even though the landing page stopped advertising Lite (standing revenue decision). `[CHANGED]`

- [ ] Heading **"Pick your plan"**; trial line uses the shared **`TRIAL_LIMIT_SENTENCE`** from `app/trial-copy.ts` — must match section 3 (5 posts, no clock).
- [ ] Green badge: **"Free trial: full Max access, no card required"**.
- [ ] **`PLAN_RAILS_SUMMARY`** line present — API posting is free on every plan; credit numbers are not your posting budget.
- [ ] Monthly/yearly toggle; yearly shows **save up to {ANNUAL_DISCOUNT_PERCENT_MAX}%**.
- [ ] Three cards: **Ripple Lite** (Entry), **Creator Pro** (Most Popular), **Ripple Max** (Power Creator). Prices read **`$49 / $149 / $349`** monthly basis with UGC-video framing.
- [ ] **`?plan=`** from signup highlights the matching card border (`data-testid="pricing-card-chosen"`).
- [ ] Logged out: first upgrade click → **`/login?callbackUrl=/pricing?plan=…&interval=…`**, not a native alert. `[CHANGED]`
- [ ] Logged in, no Stripe key: checkout error in-page (`data-testid="pricing-checkout-error"`), **not** an alert. No redirect happens.
- [ ] **Already subscribed** → `/dashboard`.
- [ ] A refusal with `nextHref` (e.g. step-down) **navigates** — does not only paint red text.
- [ ] Back link top-left → **Settings** (not home).

**`/pricing/decide`** — trial exhausted wall; same tier list, same rails copy. Reach it by spending 5 trial posts on `trial@ripplelocal.test`.

---

### Dashboard (`/dashboard`)

Creator analytics home. **Locked** until roadmap **plan** step completes (`focusMode`) — sidebar **Analytics** greys with **`Locked: Open your planner to unlock`**. `[CHANGED]`

**While gated (`easonjiangabc@gmail.com` with zero planner rows, or impersonate an incomplete creator read-only)**

- [ ] Page shows **"Complete your roadmap … to unlock your full dashboard"** — not empty charts pretending to be broken.
- [ ] Under **View as**, the leader sees the creator's real dashboard **without** the gate — read-only saves still blocked (section 5).

**Unlocked (`easonjiang.business@gmail.com` or after opening planner once)**

- [ ] Greeting uses first name; impersonation shows **creator** name, not leader.
- [ ] **Page-level range** tabs: All time / Day / Week / Month / Cycle (+ custom picker). Switching range refetches **stats, views-by-campaign, top videos, earnings bands** together. `[NEW]`
- [ ] Stat strip: scheduled, published today/week, failed, views, likes, earnings, etc. — numbers animate; strip shows subtle loading on range change, not infinite spinners.
- [ ] **Refresh Views** button (post-roadmap only): respects daily cap; toast names count refreshed; does not appear during `focusMode`.
- [ ] **Views by Campaign** chart follows the page range (its old 7d/30d/90d picker is gone). `[CHANGED]`
- [ ] **Consistency heatmap**, **Top videos**, **Latest posts**, **Earnings over time**, platform-mix bands — all load; empty states are explicit, not errors.
- [ ] **Instagram (last 30 days)** widget: hidden entirely for PFM-only IG (not a bogus "Connect" prompt). With a Business IG + direct token, shows Reach / Engagement / Profile Taps / Net Followers. `[NEW]`
- [ ] **`?upgraded=true`** once: confetti + **"Welcome to Pro!"** toast, then URL cleans itself.
- [ ] Roadmap card on dashboard (unless hidden in Settings) mirrors `/roadmap` progress.

---

### Auto Poster (`/posts/create`)

Creator home. Three tabs — **`?tab=new|planner|campaigns`**; unknown/absent → **new**. `[CHANGED]`

**Header**

- [ ] Title **Auto Poster** (no subtitle — removed on purpose).
- [ ] Tabs: **New video** · **Planner** · **Campaigns**. Calendar is **not** a tab.
- [ ] **Your accounts** button opens the accounts modal — the **only** entry to Drive autoposting (no standalone Drive header button). `[CHANGED]`
- [ ] **`?accounts=1`** opens that modal (OAuth return target). Success toasts from `?success=` query params.
- [ ] **`?post=<id>`** opens the planner slideout on that row once — closing it must not reopen on re-render.
- [ ] PRO/MAX: credit balance card when metered; ADMIN never shows a number here (sidebar may say Unlimited).

**New video tab — `NewVideoComposer`**

- [ ] Inline **Post** vs **Plan** choice — not behind a modal.
- [ ] **Post** path: campaign (when >1) → video upload → platforms/compliance → caption/hashtags → schedule/publish. One screen per decision.
- [ ] **Plan** path: campaign → reference (optional, never blocks) → **auto-edit toggle** then assets (toggle ON **requires** material; OFF hides upload) → caption → platforms → schedule. `[CHANGED]`
- [ ] LITE: editing step **greyed/refused** with upgrade copy — not silently skipped after flash. `[CHANGED]`
- [ ] No connected account on any campaign: first-run checklist replaces composer **only** when planner is also empty — established creators with posts keep their planner and see a **reconnect banner** instead. `[CHANGED]`
- [ ] Draft rows are **not** pre-created on tab open — no wall of `(untitled)` placeholders.
- [ ] Publishing/scheduling blocked locally without **≥1 linked account on a campaign**; server agrees (`require-linked-account-campaign`).

**Bulk flows (composer footer — Plan or Post)**

- [ ] **Bulk plan** and **bulk post** entry points visible when software features available (PRO/MAX/LITE paying; not trial-only gate wording).
- [ ] Auto-edit **toggle on screen ①** (material upload), not per-row on screen ③. `[NEW]`
- [ ] With toggle **ON**: **Organise** screen — drag or `<select>` assigns each clip to exactly one video; empty video blocks Continue; leftover unassigned material warns but does not block. `[NEW]`
- [ ] With toggle **OFF**: each file becomes its own planner row — no organiser, no editor charge.
- [ ] Schedule screen with auto-edit ON: batch-level **"Reference link for all N"** (required) + optional editor notes; per-row UGC deal override when multiple campaigns. `[CHANGED]` — composer still sends **one** batch reference; see **Bulk editing reference** below for per-video override surfaces.
- [ ] Results screen: per-row success/failure; retry only failed rows; **no** second credit charge on replay (`batchRunId`).

**Planner tab**

- [ ] First-run checklist when same gate as composer (no linked accounts + empty planner).
- [ ] Otherwise **`PostPlannerTable`**: grouped by creative phase (Not started / Filming / Editing / Posted), status badge secondary, boosted mark on boosted campaigns.
- [ ] **Group & Sort** menu includes **List ↔ Calendar** view — no standalone segmented control. `[CHANGED]`
- [ ] Row click opens **`PlannerSlideout`** (editing lives here — not `/posts/[id]` for creators).
- [ ] Drag between phases works; optimistic UI rolls back on failure with toast.
- [ ] Calendar view: horizontal scroll contained — page body must not scroll sideways at 390px.
- [ ] Empty planner with accounts linked: **trending inspiration strip**, not the first-run checklist.

**Campaigns tab**

- [ ] Same body as **`/campaigns`** (`CampaignsPageContent`) without a second `<h1>`.
- [ ] Join / Create modals, archived section, delete confirm — all reachable here.

---

### Bulk editing — reference video per video

Two surfaces share **`POST /api/posts/batch-plan`**. Resolution rule everywhere: **this video's link, else the batch default**. `[NEW]`

**`/auto-edit` → bulk send form** (primary per-video UI)

- [ ] Optional **batch default** reference at top — one paste can cover every tray.
- [ ] Each **video group** has its own **"Reference video link for this video"** field (`data-testid="auto-edit-bulk-group-reference-{n}"`).
- [ ] Placeholder when batch default set: **leave empty to use the batch default**.
- [ ] Submit disabled until **every group with material** resolves to a valid http(s) URL (own or default).
- [ ] Server refusal **`NO_REFERENCE_VIDEO`** marks the specific trays **`This video needs a reference link.`** — not a generic batch error.
- [ ] Send two groups with **different** links, no batch default — both edit requests persist **different** `referenceVideoId` values.

**Composer bulk plan (auto-edit ON)**

- [ ] Organiser + schedule path still exposes **one** batch reference field — all videos in the batch share it unless you test via `/auto-edit`. `[CHANGED]` — API accepts per-item overrides; composer UI has not caught up. **Do not file "API wrong"** if `/auto-edit` passes but composer sends one link — file **inconsistency between surfaces** only if product intent is parity.

**Single Post plan path**

- [ ] One reference per row — unchanged; optional on Post, required when auto-edit assets are sent.

---

### `/auto-edit` (Editing)

Nav item **Editing** → **`/auto-edit`** — deliveries library for all edit jobs, including standalone ones with no planner row. `[NEW]`

- [ ] LITE sees plan refusal / upgrade — not an empty queue pretending the feature does not exist.
- [ ] Single-send and bulk-send forms; bulk behavior covered above.
- [ ] In-queue rows link back to planner slideout when tied to a post.

---

### Campaigns

**`/campaigns`** and Auto Poster tab share one UI.

- [ ] **New Campaign** modal: tabs **Join a campaign** | **Create your own**; join list searchable; pay summary line on join cards (`$/video`, CPM, caps).
- [ ] **Join with code** modal from index; invalid/expired codes show clear errors.
- [ ] Active vs **archived** sections; archived read-only with reactivate path on detail page.
- [ ] Delete confirms by name; cannot delete with scheduled posts without refusal.

**`/campaigns/[id]`** — campaign home

- [ ] Stat cards, pay structure, connected accounts grid, scheduled posts (paginated, 5 per page).
- [ ] **Boosted** campaigns: boost panel, partner-call copy for handoff plans; **BOOSTED** empty accounts message when partner must connect.
- [ ] OAuth connect uses popup fallback; bound-elsewhere card when account lives on another campaign.
- [ ] **Required platforms** nudge when brand mandates IG/TikTok/etc.
- [ ] Inspiration section, documents, leaderboard, analytics tabs load without crash.
- [ ] **Community** org campaigns never appear in Auto Poster pickers — metrics-only. `[CHANGED]`

---

### Videos and the row slideout

There is no separate **Videos** nav route for creators — videos live on planner rows, campaign post lists, and dashboard **Top videos**.

**`PlannerSlideout`** (click row or `?post=`)

- [ ] Full post editor: video, caption, hashtags, platforms, schedule, reference/inspiration, edit-request panel, review links.
- [ ] YouTube **made for kids** required per post — no silent default.
- [ ] Boosted campaign posts show boosted mark; premium rail follows **campaign** fulfilment, not a per-post toggle. `[CHANGED]`
- [ ] Read-only under **View as** — every save blocked with clear message.

**`/posts/[id]`**

- [ ] Still exists for deep links but creator UX expects slideout; page should redirect or mirror without duplicating broken flows.

---

### Roadmap (`/roadmap`)

Permanent checklist page — stays after 100%. `[NEW]`

- [ ] Heading **"Your roadmap"**; subcopy **"Everything to set up on Ripple, in order. This page stays here once you're done."**
- [ ] Progress trail + **Continue:** CTA on `nextStep` (never points at an **optional** Discord outage row).
- [ ] Steps (when configured): **Join Discord** → **Set up campaign** → **Partner call** (boosted + booking URL only) → **Connect accounts** → **Open planner** → **Publish first video**. **No Drive step.** `[CHANGED]`
- [ ] Discord step: mandatory when bot configured; **optional** (shown, not enforced) when membership check is indeterminate — must not lock the whole app. `[NEW]`
- [ ] Partner-call step skipped unless a live **boosted** campaign + booking URL. `[CHANGED]`
- [ ] **Connect accounts** CTA → **`/posts/create?accounts=1`** (modal), not `/accounts` (route gone). `[CHANGED]`
- [ ] **Open planner** → **`/posts/create?tab=planner`** — bare `/posts/create` lands on composer, so this query param is load-bearing. `[CHANGED]`
- [ ] **Publish** → **`/posts/create?tab=new`**.

**Admin-attached step media** — not completion signals. `[NEW]`

- [ ] When an admin attached a platform-org **Lesson**, step shows **`CreatorStepMediaBlock`**: inline **video** player when signed URL exists, **Open the PDF**, written notes, **Links** list, library attachments.
- [ ] Legacy **`mediaUrl`** only (http(s)): renders `<video>` for `.mp4`-like URLs, link for PDF/unknown hosts — never `javascript:` or `/local` paths.
- [ ] Watching/reading media **does not** tick the step — only live product state does.
- [ ] Untouched deployment: no media block on any step.

**Nav locks from roadmap**

- [ ] Until **plan** done: **Analytics** (`/dashboard`), **Tools**, **Inspiration**, **Finances**, **Referrals**, portfolio — locked with **`Locked: <step title> to unlock`**.
- [ ] **`/posts/create`** itself is **never** locked; **`/roadmap`**, **`/pricing`**, **`/settings`** never gated.
- [ ] Accounts modal locked on **discord + campaign + partner-call** when those steps apply — modal shows prerequisite copy, not a silent empty state. `[NEW]`

---

### Settings (`/settings`)

One page, facet tabs for dual accounts (Creator / Brand / Community). `[CHANGED]`

**Ungated cards (top of page)**

- [ ] **DiscordConnectionCard** — three states (section 4); OAuth callback always returns here with `?discord=`.
- [ ] **PartnerCallCard** — self-hides unless plan hands off to human **and** booking URL configured.

**Creator facet**

- [ ] Profile name, avatar upload, **About you** headline/bio.
- [ ] Password section; appearance toggle (light/dark).
- [ ] Email notifications toggles (post success/failure/reminder/performance).
- [ ] **Plan & billing** card: effective plan vs raw column; **Manage subscription** when Stripe customer exists; stranded credits on **`/billing`** only for downgrades — not on `/credits` for LITE (section 2).
- [ ] Connected accounts list with token expiry warnings → **`/posts/create?accounts=1`**.
- [ ] Editor roster (read-only assignments).
- [ ] Payouts / Connect Stripe when eligible.
- [ ] **Replay Setup Guide** → PATCH onboarding incomplete → **`/onboarding`** wizard.
- [ ] Hide dashboard roadmap / todos toggles.
- [ ] Delete account — type confirm phrase; irreversible.

---

### Google Drive autoposting

Feature **unchanged**; entry **moved**. Not required for onboarding. `[CHANGED]`

Reach only: **Auto Poster → Your accounts → Posting source** (collapsed row in modal).

- [ ] Campaign picker excludes community orgs.
- [ ] Folder link or bare folder id accepted; bad charset → toast, not opaque 400.
- [ ] TikTok / YouTube / Instagram compliance blocks mirror single-post rules; folder-level defaults apply to auto-scheduled posts.
- [ ] **Caption mode**: filename vs custom; custom max length enforced.
- [ ] Watch folder **pause / resume**; legacy timezone auto-heal message when applicable.
- [ ] Ultra two-folder (**RAW / READY**) when plan requires — watcher imports from READY only.
- [ ] Trial/read-only: controls disabled with plan copy — not a crash.
- [ ] **`driveLinked: true`** on roadmap when a watch exists — informational only; no checklist tick for Drive.

**Not bugs**

- [ ] Uploads hit **real S3** — test clips are real objects.
- [ ] Worker cron does not run locally — folder may not ingest until worker is up; UI save still persists config.
- [ ] No Stripe ⇒ no pack cards anywhere; Drive itself is not paywalled for LITE on software-feature gate. `[CHANGED]`

---

### Creator core — do not file these as bugs

| Thing | Why |
|---|---|
| **Forced `/onboarding` on signup** | Removed — Auto Poster is the front door. Wizard is replay-only. `[CHANGED]` |
| **Missing `/accounts` route** | OAuth returns to **`?accounts=1`** on Auto Poster by design. `[CHANGED]` |
| **Calendar not a top tab** | View inside Planner Group & Sort menu. `[CHANGED]` |
| **Dashboard locked early** | Until **Open planner** step — sidebar and page agree. `[CHANGED]` |
| **PFM-only Instagram insights hidden** | Meta cannot authenticate PFM tokens — widget absent, not broken. |
| **Composer bulk = one reference field** | `/auto-edit` bulk has per-video fields; composer batch still batch-default — know which surface you tested. |
| **Roadmap media does not complete steps** | Intentional — completion is live state only. `[NEW]` |
| **Partner-call nav lock with mixed campaigns** | Aggregate lock — normal campaigns still post; boosted connect refused at OAuth either way. |
| **Discord step optional during outage** | Fail-open on infrastructure — step visible, not enforced. `[NEW]` |
