# Auto Poster redesign — PRD

**Status:** SHIPPED (§4), with owner reversals recorded in **§4-rev** (2026-08-02).
Superseded decisions are struck through in place, never overwritten — the reasoning
behind a reversal is only legible next to the reasoning it reversed.
**Date:** 2026-08-01 · last revised 2026-08-02
**Owner:** Eason Jiang
**Surface:** `app/posts/create/page.tsx` (1,847 lines) + `components/posts/PostPlannerTable.tsx`

---

## 1. Problem

Auto Poster is **the first page a creator lands on after onboarding**. Today it is the densest
screen in the product, and it is aimed at the least experienced user we have.

Owner, verbatim:

> The auto poster UI is way too complicated. There's way too much stuff going on. In terms of
> user intuitiveness it's very overwhelming. […] I want a beginner creator to not feel
> overwhelmed by all this stuff. I want it to be very intuitive and very simple. The UI should
> not overwhelm them. They shouldn't know what to do.

Counting what a first-time creator is asked to parse **above the fold**:

| Thing | Count |
|---|---|
| Top-level tabs (Plan / Calendar / Campaigns / Accounts) | 4 |
| Competing buttons in the header (Assign Staff, Connect posting source) | 2 |
| Status widgets (Videos today · Unlimited) | 1 |
| Toolbar controls (search, sort dropdown, post count) | 3 |
| Nested grouping levels (status → campaign) | 2 |
| Table columns (Name, Phase, Platforms, Reference, Date) | 5 |

That is **17 distinct interactive or informational elements before a single post is read** — and
the first thing the eye actually lands on is a wall of rows reading `(untitled)` with no
thumbnail.

### The specific mechanisms (not just "it's busy")

1. **Navigation and view are conflated.** Plan / Calendar are two *views of the same data*.
   Campaigns / Accounts are two *different objects*. Putting all four in one tab strip teaches
   the user nothing about how the product is shaped.
2. **Placeholder noise dominates.** 147 posts exist; the first 21 are `(untitled)` with no video.
   The page's most repeated visual element is an empty state pretending to be content.
3. **The primary action is missing.** There is no "Create new post" button. Per the owner, the
   user must *scroll to the bottom of a 147-row list* to add one.
4. **Structure is imposed, not chosen.** We hard-code grouping by status, then by campaign. The
   user cannot flatten it.
5. **A mislabeled control.** See finding below.

---

## 2. Findings from the code (verified, not assumed)

### 2.1 "Assign Staff" cannot assign staff — CONFIRMED

`app/posts/create/page.tsx:1001`, verbatim comment:

> Assign Staff modal — the editors roster (**read-only; editors/VAs are assigned by brand/community
> leaders, not picked here**). No creator-facing VA roster API exists yet.

The owner asked: *"staff is not assigned on the user side, right?"* — **Correct.** The button
promises an action the page cannot perform. This is not merely clutter, it is a false affordance.
Removing it costs nothing.

### 2.2 The view/sort machinery we need already exists

- `lib/planner/post-sort.ts` — `PlannerSortMode = "recent" | "earliest" | "custom"`, already
  persisted per-user to `localStorage` under `planner:sortMode`.
- `lib/planner/grouping.ts` — `groupPosts()`, `PhaseGroup`, `BrandGroup`, `POST_STATUSES`.
- `lib/planner/sort-order.ts` — drag-to-reorder custom ordering, server-persisted (`Int`).

So "let the user choose grouping and view" is **an extension of existing primitives**, not new
architecture. Grouping is currently applied unconditionally; it needs to become a parameter.

### 2.3 Tabs are composed from other pages

`Calendar` → `components/posts/PostCalendar`, `Campaigns` → `CampaignsPageContent`,
`Accounts` → `AccountsContent` (imported from `app/accounts/page`). They are already separable
components, so demoting or relocating them is low-risk.

---

## 3. Goal

A beginner opens Auto Poster and, without reading any documentation, knows:
1. what this page is for,
2. what the one thing they should do next is,
3. how to do it.

**Success test:** a creator who has never used Ripple can create and schedule their first post
without scrolling and without opening a menu.

---

## 4. THE FINAL PAGE SHAPE — decided, build this

Owner-decided 2026-08-02. **This section is authoritative.** Where §4.1–§4.6 or
§8 conflict with it, this wins — they are kept only for the reasoning.

Two tabs. Creating is the front door; the list is second.

```
Auto Poster                                    Videos today 0 · Unlimited
┌────────────┐┌─────────┐
│ New video  ││ Planner │                          [ Your accounts ]
┴────────────┴┴─────────┴──────────────────────────────────────────────

── NEW VIDEO (default tab) ────────────────────────────────────────────

        ┌──────────────────┐      ┌──────────────────┐
        │       Post       │      │       Plan       │
        │                  │      │                  │
        │  I have the      │      │  I need to       │
        │  video           │      │  plan it         │
        └──────────────────┘      └──────────────────┘

   Post → ① upload video (public URL minted)  ② caption
          ③ hashtags  ④ platforms  ⑤ schedule

   Plan → ① reference video — OPTIONAL, always shown (opens the
             inspiration slideout; its caption + script load in)
          ② caption  ③ hashtags  ④ platforms  ⑤ schedule

   One decision per screen. Never one long form.

── PLANNER ────────────────────────────────────────────────────────────
  [ List | Calendar ]        [Group & sort ▾]        [🔍]

  UP NEXT
  ⠿ ▸ GRWM hook test        Not started    Today 6:00pm
  ⠿ ▸ unboxing v2           Filming        Tue 9:00am
  THIS WEEK
  ⠿ ▸ storytime draft       Not started    Thu 12:00pm
  ▸ POSTED (139)                                        ▾ expand
```

### The decisions this encodes

| Element | Decision |
|---|---|
| **Tabs** | ~~`New video` (default) and `Planner`. Only two.~~ **REVERSED 2026-08-02 — see §4-rev D10.** `New video` (default), `Planner`, `Campaigns`. |
| **Composer** | Lives INLINE in the New video tab — not behind a button, not a modal. |
| **Planner scope** | Upcoming + this week. `Posted` collapsed behind a count. |
| **Planner views** | `List ↔ Calendar` toggle INSIDE Planner — calendar is not a tab. |
| **Columns** | **NAME, PHASE, DATE only.** Platforms and Reference are gone from the table. |
| **Everything else** | Adjustable in the row's slide-out. Owner: *"everything else should be adjustable if you click on the row and it opens."* |
| **Row click** | Slide-out panel. Keeps scroll position. |
| **Grouping** | None by default — flat, soonest first, under light section headers. |
| **Drag-to-reorder** | **Always on**, not gated behind a sort mode. Handles on every row. |
| **Counter** | Kept but quiet — small grey text, no bar until near a limit. |
| **Accounts** | A modal opened from this page. `/accounts` is deleted. |
| **Empty state** | Situational: first-run checklist when no accounts are connected; trending-inspiration strip once set up but the queue is empty. |
| **Removed outright** | The subtitle, the `Assign Staff` button, ~~the Campaigns tab,~~ (**reinstated 2026-08-02 — §4-rev D10**) the Accounts tab, the status→campaign double nesting. |

### Delivery

**One PR** (owner's call, against my staged recommendation). Recorded plainly: an
1,847-line page rewritten in a single PR is the highest-regression-risk shape for
this work, and it is the page every creator lands on. Mitigations, since the shape
is fixed:

- Move components, never rewrite them, wherever the existing one still fits.
- Every existing test that encodes old structure gets **updated**, never deleted.
- Full Playwright pass — light + dark at 1440×900 and 390px — across: New video
  tab, both composer paths, Planner list, Planner calendar, the row slide-out,
  the accounts modal, and both empty states.
- The four `/accounts` dependencies in §6 D5 each get explicit coverage; the OAuth
  return path gets a test, because that one fails in production rather than in CI.

---

## 4-rev. Owner reversals after the redesign shipped (2026-08-02)

§4 was built and shipped. Living with it produced three corrections, all from the
owner, all recorded here rather than by quietly rewriting §4 — this document's
convention is that superseded decisions stay visible with a line through them, so
that the reasoning behind a reversal survives alongside the reasoning it reversed.

| # | Decision | Reverses | Why |
|---|---|---|---|
| **D10** | **Campaigns is a TAB again**, third in the strip after `New video` and `Planner`. Owner, verbatim: *"add campaigns tab back"*. | §4's "Only two" tabs, and the "Removed outright: the Campaigns tab" row — **both struck through above**, not deleted. | The original argument (§1, §8.2) was that `Plan`/`Calendar` are two views of one dataset while `Campaigns`/`Accounts` are different objects, so a four-item strip taught a beginner nothing about the shape of the product. That argument is still sound as far as it goes — but it optimised for the first session and taxed every session after it. A creator lives in campaigns daily and was paying a full page navigation for it. **Accounts stays a modal (D5/D6) and Calendar stays a view (D9)** — the reversal is D10 only, not a return to the four-tab strip. |
| | **Implementation constraint** | | The tab MOUNTS `components/campaigns/CampaignsPageContent` — the same component `/campaigns` renders. Not a copy, not a fork. `/campaigns` continues to work and is untouched. The component gained one optional prop, `hideHeading`, so the page does not render two `<h1>`s (identical in shape and reason to `AccountsContent`'s existing `hideHeading`). |
| **D11** | **The Google Drive watcher gets a discoverable entry point on the Auto Poster** — a header button beside `Your accounts`. Owner: *"add an option to edit or setup google drive autoposting"*. | Nothing in §8.4 — it **completes** it. | §8.4 correctly demoted "Connect posting source" from a permanent blue header button to step ① of the first-run checklist, "and thereafter it lives in Accounts". What "thereafter" actually produced was a collapsed row, inside a modal, below the full accounts list — reachable, but only if you already knew it was there. So the ops feature stays exactly where §8.2 put it; only the signpost is new, and it deep-links straight to the expanded section (`AccountsModal`'s `initialSection`). |
| | **The label must not lie** | | One fixed label is wrong in one of its two states. `lib/drive/entry-point.ts` derives it from `GET /api/campaigns` and has **four** states, not two: `unknown` (campaigns not loaded, or the fetch failed — says neither "Set up" nor "Edit"), `none` → **"Set up Drive"**, `watching` → **"Edit Drive · <folder name>"**, `paused` → **"Edit Drive · <folder> · paused"**. The `paused` state exists because a folder that is configured but not importing is precisely the state a creator would otherwise read as working. The route now also selects `driveWatchFolder.folderName` (a display name — still no tokens, ids, or schedule config). |
| **D12** | **The DATE cell on a planner row is editable in place**, using the calendar that already exists. Owner: *"same with the date and time, use the calendar component thats already built and just have it show up when I hover"*. | Extends the phase-pill hover affordance shipped the same day (#1245). | The date column was already underlined as though it were interactive, and was not. It now opens `components/ui/DateTimePicker` — the same picker the slide-out and the composer schedule with — via a new opt-in `openOnHover` prop on that component. **No second calendar was built.** |
| | **Hover is never the only way in** | | `openOnHover` ADDS a mouse path; the trigger stays a real `<button>`, so tap and Enter/Space work unchanged, `aria-expanded` tracks state, and keyboard activation moves focus into the popover (it is portaled to `<body>`, so Tab would otherwise walk straight past it). The hover open is gated on `pointerType === "mouse"` so a tap cannot open-then-close via the synthetic `pointerenter` that precedes it. An unpinned popover refuses to close while focus is inside it, so drifting the mouse mid-edit cannot yank it away. This is the defect that shipped twice on the review page's eye icon on 2026-08-02. |
| | **The affordance only appears where the write succeeds** | | `lib/planner/inline-reschedule.ts` mirrors the PATCH route's `editableStatuses` (`SCHEDULED`, `FAILED`, `PENDING_APPROVAL`, `REJECTED`) and additionally excludes placeholders and tutorial rows. A PUBLISHED row renders the date as plain text with no control — a calendar that opened and then 409'd would be §2.1's "Assign Staff" defect wearing a different hat. |

---

## 4-old. Earlier proposal — SUPERSEDED by §4, kept for reasoning

### 4.1 Header — strip to a title and one primary action

- **Remove** the subtitle "Plan your content calendar and schedule videos across platforms."
  (owner: *"auto poster is pretty self-explanatory"*).
- **Remove** the "Assign Staff" button entirely (see 2.1 — it is a false affordance).
- **Add** a single primary **"Create new post"** button, top-right, always visible, never
  requiring a scroll.
- **Demote** "Connect posting source" from a competing blue primary to a secondary control —
  *unless* the user has zero connected accounts, in which case it becomes the primary and
  "Create new post" is disabled with a reason. One blue button on screen at a time.
- **Keep** the "Videos today" counter but make it quiet (see Q9).

### 4.2 Tabs — separate "where am I" from "how am I looking at it"

Collapse four tabs into **one page with a view switcher**:

- **Calendar** stops being a tab and becomes a **view mode** (List ↔ Calendar) inside the same
  control that holds sort and grouping.
- **Campaigns** and **Accounts** are different objects, not views. They move out of this tab
  strip (destination is Q12).
- The **Accounts sub-tab calendar** is **commented out, not deleted** — owner explicitly asked to
  preserve it in code for possible restoration.

### 4.3 One "View" control replaces three

A single dropdown owning three axes, replacing the standalone sort dropdown and the hard-coded
grouping:

| Axis | Options |
|---|---|
| **View** | List · Calendar |
| **Group by** | None (default) · Status · Campaign · Date |
| **Sort** | Recent · Earliest · Custom (drag) |

Default for a new user: **List / Group by: None / Sort: Recent** — a flat, chronological list.
Persisted per user via the existing `planner:sortMode` mechanism, extended.

### 4.4 Rows become buttons

Owner: *"On the video rows themselves make it like a button."* The whole row becomes a single
click target opening the post, rather than a row containing five separate small targets.

### 4.5 Kill the placeholder wall

21 `(untitled)` rows with no video is the single loudest source of noise. Options in Q6.

### 4.6 Tie Inspiration into Auto Poster

Today Inspiration connects to Auto Poster **only** through the per-row "Add reference" link,
which means the two are effectively separate products sharing a nav. Proposal in Q17–Q19.

---

## 4.7 DECIDED — the composer: two paths, "Post" or "Plan"

Owner decision (2026-08-01). This supersedes Q3 and resolves the tension between
"never create blank rows again" and "placeholders are how I plan ahead."

`+ New post` first asks **one** question — do you already have the video?

```
              ┌──────────────────────────────┐
              │  What are you making?        │
              │                              │
              │   [ Post ]      [ Plan ]     │
              │  I have the    I need to     │
              │   video        plan it       │
              └──────────────────────────────┘
                    │              │
        ┌───────────┘              └───────────┐
        ▼                                      ▼
  ① Upload video                        ① Pick a reference video
     → public URL minted                   → opens the ref-video slideout
  ② Caption                              ② Its caption loads in
  ③ Hashtags                             ③ Its script loads in
  ④ Platforms                            ④ Hashtags
  ⑤ Schedule                             ⑤ Platforms
                                         ⑥ Schedule
```

**Step by step, one decision per screen — never one long form.** The owner's
constraint is explicit: *"make sure to not overwhelm the user, it should be step
by step."*

### Why this is the right shape

- It **kills the `(untitled)` wall at the source** without removing planning. A
  planned row is no longer nameless: it carries a reference video, a caption, and
  a script from the moment it exists. There is nothing left to render as
  "(untitled)".
- **It IS the Inspiration tie-in.** §8.5 proposed "Make a post like this" as the
  highest-leverage bridge. This is the same bridge approached from the other end —
  planning *starts* in the inspiration library rather than reaching back to it
  through a per-row "Add reference" link. Both directions should exist.
- It replaces a blank row with a filled one for the same amount of user effort.

### It is buildable from parts that already exist — verified

| Need | Already exists |
|---|---|
| Reference picker | `components/posts/InspirationPickerPanel.tsx` |
| The slideout it opens | `components/inspiration/VideoPreviewSlideout.tsx` + `VideoDetailBody.tsx` |
| Caption to pull in | `caption` on the inspiration video rows |
| Script to pull in | `transcript` (the transcription work already shipped) |
| Attaching the ref to a post | `ScheduledPost.referenceVideoType / referenceVideoId / referenceVideoSnapshot` |

So this is wiring, not new architecture. `referenceVideoSnapshot` matters here:
it already exists precisely so a planned post keeps its caption/script even if
ingestion churn later deletes the source row.

### Open sub-questions

- Does the Plan path allow **skipping** the reference video (plan with just a
  title + date)? Recommendation: **no** — requiring a reference is what guarantees
  a planned row is never empty, and it's the whole point of the tie-in.
- Is the loaded caption/script **editable before saving**? Recommendation: **yes**,
  pre-filled but editable — copying a reference verbatim is not the goal.

---

## 5. Explicitly out of scope

- Any change to posting/scheduling **behaviour**, publish logic, or the worker.
- Any V2 (credits / editor marketplace) surface.
- Any change to who may see what — all existing gating and entitlement conditions are preserved
  exactly.

---

## 6. DECIDED by the owner (2026-08-01 / 08-02)

These are settled. They override any conflicting recommendation elsewhere in this
document, including my own.

| # | Decision | Consequence |
|---|---|---|
| **D1** | **Branch off `main`, NOT the V2 branch.** Owner: *"this is different than v2 branch… this is me cleaning up the ui."* | Ships independently of V2. No credits/marketplace coupling. |
| **D2** | **`+ New post` asks "Post or Plan?" first.** See §4.7. | Blank `(untitled)` rows can never be created again. |
| **D3** | **Reference video in the Plan flow is OPTIONAL but still shown as a step.** Owner: *"make it optional but still show it."* | The step is always visible (so Inspiration stays discoverable and is the obvious path) but never blocks. A planned post with no reference falls back to a title. |
| **D4** | **Page keeps the name "Auto Poster."** | No rename anywhere. §9 Q25 is closed. |
| **D5** | **Delete the `/accounts` surface entirely.** Owner reaffirmed after I flagged the risk: *"delete the whole surface, that page is unnecessary."* | See D6 for where its functions go. `app/accounts/page.tsx` (1,310 lines) is removed. |
| **D6** | **Connect / reconnect / disconnect move into a MODAL opened from Auto Poster.** No page, no nav entry. | Reuses `components/campaigns/AccountStatusIndicator.tsx`, which already renders reconnect state — so expired tokens stay visible without new machinery. |
| **D7** | **Default list is FLAT, soonest first.** Light section headers (Up next / Scheduled / Posted); no grouping. | Grouping becomes opt-in in the view control. The status→campaign double nesting is gone. |
| **D8** | **A row click opens a SLIDE-OUT panel**, not a page. | Keeps scroll position; matches the existing inspiration slideout pattern. |
| **D9** | **Calendar stays, as a VIEW rather than a tab.** | List ↔ Calendar segmented control. |

### D5 — what must be rehomed, or it breaks

Deleting the page is not just deleting a file. Each of these is a live dependency
and must be handled in the same PR:

| Dependency | Where it is | What must happen |
|---|---|---|
| `AccountsContent` imported as a tab | `app/posts/create/page.tsx:65,1083` | Becomes the modal body |
| OAuth return target | `app/api/oauth/youtube/route.ts:101`, `.../callback/route.ts:58` — both redirect to `/accounts` | **Must be repointed**, or completing a YouTube connect lands the user on a 404 |
| Dashboard link | `app/dashboard/page.tsx:281` | Remove or repoint |
| Nav lock gate | `app/accounts/layout.tsx` → `redirectIfCreatorNavLocked("/accounts")`, and `isNavUnlocked("/accounts")` at `app/posts/create/page.tsx:322` | The onboarding gate must transfer to the modal, not silently vanish |

**The OAuth return path is the one that fails loudly in production**, so it gets a
test.

---

## 6b. Decisions needed — approve or deny each

Each has my recommendation. **You can reply "approve all except 6, 12, 20"** and I'll take the
recommendation on everything else.

### Header

| # | Question | Recommendation |
|---|---|---|
| Q1 | Remove the subtitle "Plan your content calendar…"? | **Remove** — you asked for this. |
| Q2 | Remove "Assign Staff" entirely, or keep it renamed to "Your editors" (it's read-only)? | **Remove entirely.** It can't assign, and creators didn't ask for a roster. |
| Q3 | Should "Create new post" create a *blank draft row* (like today's placeholders) or open a **modal/page** that asks for the video first? | **Open a modal that takes the video first.** Blank drafts are exactly what created the 21-row placeholder wall. |
| Q4 | "Connect posting source" — demote to secondary always, or auto-promote to primary only when 0 accounts connected? | **Auto-promote when 0 accounts.** Beginners need it; everyone else doesn't. |
| Q5 | Keep the "Videos today 0 · Unlimited" counter on this page at all? | **Keep, but quiet** — small grey text, no progress bar until they're near a limit. |

### The list itself

| # | Question | Recommendation |
|---|---|---|
| Q6 | What happens to the 21 existing `(untitled)` placeholder posts? (a) leave them, (b) collapse into one "21 empty drafts" row you can expand, (c) hide them behind a filter, (d) bulk-delete them | **(b) collapse into one row.** Non-destructive, kills the noise instantly, and you can still get at them. |
| Q7 | Default grouping for a NEW user — None (flat list) or Status? | **None.** Flat is the least intimidating; grouping is a power feature. |
| Q8 | Should grouping be remembered per user, or reset to default each visit? | **Remembered** — the mechanism already exists. |
| Q9 | Table columns today: Name, Phase, Platforms, Reference, Date. Cut any? | **Cut "Reference" as a column**; fold it into the row detail. Phase/Platforms/Date earn their place. |
| Q10 | Should the row click open a **side panel** (stay in context) or **navigate** to a post page? | **Side panel.** Faster, no back-button dance, matches the existing slideout pattern. |
| Q11 | Keep drag-to-reorder ("Custom" sort)? It's real machinery that already works. | **Keep**, but only expose it when "Sort: Custom" is chosen. |

### Navigation

| # | Question | Recommendation |
|---|---|---|
| Q12 | Where do **Campaigns** and **Accounts** go once they leave the tab strip? (a) top-level sidebar items, (b) stay as tabs but visually de-emphasised, (c) into a settings-style area | **(a) top-level sidebar items.** They're objects, not views — the sidebar is where objects live. |
| Q13 | Calendar becomes a view mode — confirm you want it *gone as a tab* entirely? | **Confirm.** You said so; flagging because it's a visible removal. |
| Q14 | Accounts sub-tab calendar: comment out (restorable) — confirm? | **Confirm**, per your instruction. |
| Q15 | Should the page keep the name "Auto Poster"? | **Keep.** It's clear and you've built recognition. |

### Inspiration ↔ Auto Poster (the tie-in)

| # | Question | Recommendation |
|---|---|---|
| Q16 | Should Inspiration appear **inside** Auto Poster (e.g. a "Get ideas" strip above the list when the user has few posts), or stay a separate page that pushes *into* Auto Poster? | **Separate page that pushes in.** Embedding it makes the page busier — the opposite of this project's goal. |
| Q17 | Add a "Create post from this" action on every Inspiration video, which lands directly in Auto Poster with the reference pre-attached? | **Yes.** This is the single highest-value tie-in and it inverts the current flow (today you must start in Auto Poster and reach back). |
| Q18 | When a creator has **zero** posts, should the empty state show real Inspiration suggestions rather than a generic "no posts yet"? | **Yes** — turns a dead end into the product's best feature. |
| Q19 | Should a post's attached reference video be **visible in the row** (small thumbnail) so the link between the two products is felt? | **Yes**, but as part of the row detail, not a dedicated column (see Q9). |

### Cross-app IA

| # | Question | Recommendation |
|---|---|---|
| Q20 | Where does **Finance** sit relative to all this? It's the only surface with no connection to the content loop. | **Leave alone this round.** It's a different job-to-be-done; forcing a tie-in would be arbitrary. Flagging because you listed it. |
| Q21 | Nav order — you've asked for Inspiration directly under Auto Poster. Should the full order become: Auto Poster · Inspiration · Analytics · Campaigns · Accounts · Finance? | **Yes** — content loop first, then measurement, then admin. |

### Scope / sequencing

| # | Question | Recommendation |
|---|---|---|
| Q22 | Ship as **one big PR** or **staged** (1: cuts & header, 2: view control, 3: Inspiration tie-in)? | **Staged.** Each stage is independently valuable and reviewable; a 1,847-line page rewritten in one PR is how regressions ship. |
| Q23 | Do you want to see **screenshots for approval** before each stage merges, or trust the visual-verification gate? | **Screenshots before merge** for stage 1 and 2 — this is your landing page. |
| Q24 | Should I build a **feature flag** so you can flip between old and new Auto Poster? | **No.** It doubles the surface area of a page we're trying to simplify. Revert via git if needed. |

---

## 7. Risks

- **`app/posts/create/page.tsx` is 1,847 lines** and hosts four tab bodies. Restructuring it risks
  regressions in Campaigns/Accounts, which are *imported from elsewhere* and used by other routes.
  Mitigation: move, never rewrite, those components; stage the work.
- **Existing tests encode current structure.** Any test asserting tab presence or grouping must be
  *updated to the new expectation*, never deleted to go green.
- **Onboarding gating.** The Accounts tab has an onboarding-roadmap gate
  (`app/posts/create/page.tsx:318`). Whatever guards a surface today must guard it after the move —
  losing it would expose surfaces to users who shouldn't see them.

---

## 8. Design direction (research-backed)

### 8.1 What the research actually says

Mobbin's screen pages return 403 to non-browser fetches, so the design pass used Mobbin's public
**glossary** plus vendor docs. Cited, not invented:

- **View switching is a control, not navigation.** Mobbin's segmented-control guidance: use one
  "when users need to choose between a small number of mutually exclusive options (e.g. 'list view'
  vs 'grid view')". → Calendar should be a segmented control, not a tab.
  ([Mobbin](https://mobbin.com/glossary/segmented-control))
- **Empty states must be actionable.** Mobbin: include action buttons "where users can take
  immediate action to resolve the empty state." ([Mobbin](https://mobbin.com/glossary/empty-state))
- **Buffer already solved our placeholder problem.** Buffer has exactly ONE creation entry point
  (a `+ New Post` button, top corner) and shipped the option to **hide empty posting slots "if you
  find them distracting."** That is our `(untitled)` wall, solved by the market leader.
  ([Buffer](https://support.buffer.com/article/651-how-to-use-the-new-calendar-feature-on-buffer))
- **Buffer is the "beginner-friendly" one** specifically because of "an uncluttered dashboard",
  "fewer menus", and a fast path from having a video to scheduling it. Later wins on *visual*
  planning but its structure "can confuse new users."
  ([Buffer](https://buffer.com/resources/buffer-vs-later/), [SocialPilot](https://www.socialpilot.co/compare/buffer-vs-later))
- **Notion's model:** one dataset, many saved views, switched on the object itself — "you are not
  creating a new database every time you switch layouts." Grouping/filter/sort are per-view *user
  choices*. ([Notion](https://www.notion.com/help/views-filters-and-sorts))

### 8.2 The core diagnosis, sharpened

**Four tabs sit at the same visual level but are three different kinds of thing:** Plan and
Calendar are two *views of the same posts*; Campaigns is an *organizing concept*; Accounts is
*settings*. A beginner must reverse-engineer that taxonomy before doing anything. This is the
single biggest source of the "too many buttons" feeling — and it confirms §4.2 independently.

Second: **jargon nouns with no shared meaning.** "Plan", "Phase", "Reference", "posting source",
"Videos today 0 · Unlimited" — none map to how a 19-year-old creator talks ("my videos", "when it
posts", "my TikTok"). "Posting source" is an implementation detail (Drive watcher / OAuth
provider) leaking to the top of the UI.

Third: **ops features on the beginner surface.** Assign Staff, Drive-watch config, and the upload
counter are operator concerns sharing the first screen a brand-new creator ever sees.

### 8.3 Recommended default layout

```
Posts                                              [+ New post]
[ List | Calendar ]   [Filter: All campaigns ▾]  [⚙ Group & sort ▾]   [⋯]

UP NEXT
▸ 🎞 "GRWM hook test"   TikTok+IG    Today 6:00pm
▸ 🎞 "unboxing v2"      TikTok       Tomorrow 9:00am

SCHEDULED (this week) …
POSTED …                                    ← collapsed by default

12 empty slots waiting for videos → [Add videos]   ← one line, not 21 rows
```

- **Composer takes four decisions:** video → caption → platforms (pre-checked from campaign
  defaults) → time (default "next open slot"). Everything else (TikTok privacy, YouTube category,
  IG trial-reel type, phase, reference) goes behind ONE **"Advanced settings"** expander. The
  existing `TikTokPostSettings` / `YouTubePostSettings` / `InstagramPostSettings` components move
  behind the fold rather than being cut.
- **Never render `(untitled)`** — derive a title from the filename or caption.
- **Status is conveyed by section** (Up next / Scheduled / Posted / Needs attention), not a column.
- **Campaign becomes a colour-dot** on the row rather than a grouping level.
- **Default scope is "upcoming + this week"** so the working list is ~10–20 rows, not 147.

### 8.4 First-run state

One centred card, one CTA at a time, morphing as steps complete:

> **Let's get your first video posting automatically.**
> ① Connect a TikTok or Instagram account ✓/○
> ② Add your first video ○
> ③ We post it for you on schedule ○
> `[Connect account]` → becomes `[Add your first video]`

No table, no tabs, no counter renders until step ② is done. "Connect posting source" ceases to
exist as a permanent header button — it is step ①, and thereafter lives in Accounts.

### 8.5 Cross-page IA model

**One content pipeline, three workflow destinations, one settings area.** The creator's loop is
*find an idea → make/schedule the post → get paid*; the nav should read as that loop.

```
NAV (workflow):   Inspiration   →   Posts   →   Finance
NAV (context):    Campaigns
Settings area:    Accounts (social + posting sources), Team/Staff
```

**Campaigns is the join object** — a campaign detail page carries its brief, required platforms,
its reference videos (from Inspiration), its posts (filtered Posts list), and its earnings (Finance
rows). Putting the cross-links *there* is what lets every other page stay simple.

**Closing the Inspiration gap.** Today's only bridge — a per-row "Add reference" link — is
backwards: it makes the creator do data entry instead of letting inspiration *start* the work.
Four connections, in priority order:

1. **"Make a post like this"** on every Inspiration item → creates a draft with the reference
   attached and opens the composer. Highest-leverage single change; makes Inspiration the top of
   the posting funnel.
2. **Inspiration picker inside the composer**, replacing the bare row-level field.
3. **An idea strip on Posts** when the queue is short/empty ("Need an idea? Trending now →") —
   doubles as a productive empty state.
4. **Campaign references feed both sides** — a brand's required references surface automatically
   in the composer when that campaign is selected.

---

## 9. Additional decisions from the design pass

| # | Question | Recommendation |
|---|---|---|
| Q25 | **Rename the page "Auto Poster" → "Posts"?** ⚠️ **The design pass and I disagree.** It argues "Posts" is one noun a beginner already owns, and that "Auto Poster" is marketing language. I argued in Q15 to keep the existing name for recognition. | **Your call — genuine trade-off.** If I must pick: rename the *page heading* to "Posts", keep "Auto Poster" in nav/marketing. Flagging rather than burying it. |
| Q26 | **Do empty placeholder slots exist at all?** (a) kill them entirely — a post exists only when a creator makes one, and campaign quotas become a progress meter ("3 of 8 posted this week"); (b) keep them as contract state but always collapsed to one line. | **Depends on a fact only you have:** if brand deliverables are *contractual* (the brand is owed 8 posts), (b). If slots were only ever a UI convenience, (a) — and (a) is dramatically simpler. **Please answer this one; it changes the data model.** |
| Q27 | **Default view for returning users — List or Calendar?** The Later-vs-Buffer research cuts both ways: your audience is visual-first (favours Calendar), but calendar-first is also what makes Later "confusing to new users". | **List by default, Calendar one tap away and remembered per user.** |
| Q28 | **Does Inspiration stay a top-level destination**, or fold into the composer as a picker only? | **Stays top-level.** You're investing in the Ask research agent — that only pays off with a browse surface. Folding it in would be throwing that away. |
| Q29 | **Accounts placement:** pure Settings, or keep a small "2 accounts connected · manage" link on Posts during early onboarding? | **Pure Settings.** The first-run checklist (§8.4) already covers the onboarding window; a permanent badge re-adds an element we just cut. |
| Q30 | **Never render "(untitled)"** — derive titles from filename/caption instead. | **Yes.** It's free and it removes the single worst-looking string on the page. |
| Q31 | **Default list scope = "upcoming + this week"** with Posted collapsed, instead of all 147? | **Yes.** This alone takes the working list from 147 rows to ~15. |
| Q32 | **Move per-platform settings behind one "Advanced settings" expander** in the composer? | **Yes.** Classic progressive disclosure; the components already exist and defaults are already set. |

### Where §8 overrides §4

- §4.1 said "demote Connect posting source to secondary." §8.4 is stronger and better: it should
  **not be a permanent button at all** — it's step ① of the first-run checklist, then it lives in
  Accounts. Adopting the stronger version.
- §4.3's "Group by: Date" is replaced by **status-as-section** (Up next / Scheduled / Posted),
  which achieves the same thing without the user configuring anything.

**Sources:** [Mobbin — Segmented Control](https://mobbin.com/glossary/segmented-control) ·
[Mobbin — Empty State](https://mobbin.com/glossary/empty-state) ·
[Buffer vs Later](https://buffer.com/resources/buffer-vs-later/) ·
[SocialPilot comparison](https://www.socialpilot.co/compare/buffer-vs-later) ·
[Buffer calendar help](https://support.buffer.com/article/651-how-to-use-the-new-calendar-feature-on-buffer) ·
[Notion — views, filters & sorts](https://www.notion.com/help/views-filters-and-sorts) ·
[UXPin — progressive disclosure](https://www.uxpin.com/studio/blog/what-is-progressive-disclosure/)
