# V2 LAUNCH HANDOFF — 2026-09-07

Two things are true at once and must not be confused:

1. **PRODUCTION (`main`) HAD TWO LIVE BUGS.** One is fixed and live, one is a
   merge away. Neither needs V2. They are §A and §B — the ASAP items.
2. **V2 (`v2/catchup`) IS NOT LIVE AND IS NOT READY.** ~1859 commits ahead of
   `main`, serving nobody. What blocks it is §F–§H.

> **Rule for whoever picks this up:** never quote a test number you did not
> just observe. Stale numbers in earlier versions of this file cost real agent
> rounds. Where I did not measure, it says **not seen**.

---

## §0. OWNER DECISION — LAUNCH NOW, FIX AFTER

Owner, 2026-09-07, verbatim:

> *"For V2 I just want it launched. You can fix these problems after it's launched."*
> *"As long as they're in the handoff file, I'll give it to another agent to fix it."*
> *"Pause all the other stuff and put it in the handoff."*

I raised the eight blockers in §D. **The owner has read them and decided to
launch anyway.** That is their call to make and it is not to be re-litigated —
this section exists so the next agent does not "helpfully" reopen it.

**Every open defect is written down in §G and §H with its file, line and fix
shape, which is the condition the owner attached.** Hand those to the next
agent as-is.

All five agent lanes were **paused mid-flight**, not finished. Their exact state
is §F. Nothing was lost; nothing was committed half-done.

---

# PART 1 — PRODUCTION

## §0A. 🔴 LIVE — WHITE SCREEN AFTER THE V2 LAUNCH (2026-09-07)

**V2 merged to `main` at 02:49:52Z (`98f762ec1`) and deployed.** Two separate
white-screen reports followed. They are DIFFERENT BUGS with different causes.
Neither is fixed on production yet.

Owner, verbatim: *"this website is turning white and not loading this cant be
happening"*, *"when logging into editor side"*, *"now on my end too"*.

---

### ⛔ BUG 1 — THE EDITOR SIDE (NOT FIXED, NOT FULLY DIAGNOSED)

**Symptom:** white screen when logging into the editor side. Reproduced by the
owner on their own account, so it is not one user's browser.

**The evidence, from production logs (30-min window):**
```
GET /editor/onboarding  200  cache=PRERENDER
GET /editor/dashboard   200  cache=PRERENDER
GET /editor             200/304  cache=HIT
```
⚠️ **`cache=PRERENDER` on a session-gated route.** Those pages are being served
as **statically prerendered HTML built at deploy time, with no user session**.
Unauthenticated requests to the same paths correctly `307` to login (verified
by curl), so a **200 PRERENDER means an AUTHENTICATED user was handed the
build-time shell** — which has none of their data in it.

**Why nothing is in the logs:** there is nothing to log. Zero 5xx (1701x200 in
the window), zero runtime errors, zero `/api/client-errors` reports. A static
file being served successfully is not an error anywhere.

**Why it slipped through the launch gate:** the merge brought
`__tests__/no-db-at-build-time.guard.test.ts` over from `main`, and it caught
seven pages — but it only flags files that reach **Prisma**. These editor
routes are session-gated without importing Prisma directly, so the guard is
blind to them.

**What is confirmed about the shape:**
```
app/editor/dashboard/page.tsx    dynamic=0  revalidate=0  server component
app/editor/onboarding/page.tsx   dynamic=0  revalidate=0  "use client"
app/editor/page.tsx              dynamic=0  revalidate=0  server component (redirects to /editor/dashboard)
app/editor/layout.tsx            dynamic=0  revalidate=0  "use client"
```
`app/editor/dashboard/page.tsx` is three lines — it just renders
`<EditorDashboardView />`. **`app/editor/layout.tsx` is a CLIENT component**, so
it cannot carry route-segment config: Next ignores `export const dynamic` in a
`"use client"` file. That is very likely WHY the segment prerendered — there is
no server component in the chain asserting it is dynamic.

**The likely fix, NOT YET APPLIED OR VERIFIED:**
add `export const dynamic = "force-dynamic"` to the **server** page files under
`app/editor/` (`dashboard/page.tsx`, `page.tsx`, and any sibling that is not
`"use client"`). For the client-component routes, the marker has to go on a
server parent instead — which may mean giving `app/editor/` a server
`layout.tsx` that wraps the existing client one.

⚠️ **DO NOT ship this blind.** I never confirmed what the prerendered editor
page actually renders for a signed-in user, because doing so needs a real
editor session and the standing rule forbids signing in as `max@ripple.local`.
Confirm first: sign in as an editor, open devtools → Network → the document
request for `/editor/dashboard`, and check whether it says `x-vercel-cache:
PRERENDER` and whether the HTML body arrives empty. That one observation turns
this from "very likely" into "known".

**Second candidate, not eliminated:** the editor layout gates client-side and
may render nothing while its session/roadmap fetch is in flight or failing.
`app/editor/layout.tsx:447` bounces a confirmed-incomplete roadmap to
`/editor/onboarding`, and `/editor/marketplace` is not exempt from that bounce.
A redirect loop between those two would also read as a white screen. The logs
DO show `/editor` and `/editor/onboarding` being fetched repeatedly in the same
seconds, which is consistent with a loop — but the repeats are 304s, so this is
suggestive, not proven.

---

### ✅ BUG 2 — THE LANDING ON OLDER DESKTOP BROWSERS (FIXED, GATE GREEN, NOT DEPLOYED)

**Symptom:** desktop visitors in the Philippines got a white page on the
landing. Owner confirmed desktop, and the landing specifically.

**Root cause, REPRODUCED:** the V2 landing sizes its sticky stages in `svh` —
**98 uses** across every major section, e.g.
`height: calc(100svh - var(--nav-height))`. `svh` shipped in **Chrome/Edge 108**
(Dec 2022), Safari 15.4, Firefox 101. An older browser does not round the unit
off — **the whole declaration is invalid and is dropped**, so a stage that must
be one viewport tall falls back to `height: auto`. Its children are absolutely
positioned, so `auto` computes to **zero**. Section after section collapses and
the page is blank.

**Measured on the live page** by dropping every `svh` declaration:

| State | Page height | Result |
|---|---|---|
| Healthy (modern browser) | 27818px | fine |
| `svh` dropped, no fallback | 23395px | **collapsed, viewport mostly white** |
| `svh` dropped + the fix | 27383px | **renders correctly** |

All three states were screenshotted. This matches every signal: desktop only,
white page, and **nothing in any log** — 1701x200, zero 5xx, zero
`/api/client-errors` — because a dropped CSS declaration throws nothing.

**The fix (committed, pushed, NOT on production):** branch
**`fix/phone-screen-keyframes`**, commit **`4f354c43f`**. An
`@supports not (height: 1svh)` block in `app/globals.css` mapping the 9 distinct
`svh` utility patterns to `vh`, plus three `data-landing-*` attributes to reach
the heights written as inline styles (a stylesheet needs `!important` to beat a
plain inline style). A current browser never parses past the first line, so it
cannot regress anyone working today.

⚠️ It is placed **before** the `:focus-visible` override on purpose —
`__tests__/design/focus-ring-is-instant.test.ts` requires that rule to be the
last thing in the file, and appending to the end broke it.

**Gate:** `tsc --noEmit` exit 0; `vitest` **42961 passed | 0 failed**, no
`Errors` line.

---

### ✅ ALSO ON THAT BRANCH — THE PHONE RENDERED AS COLOUR BANDS (FIXED, NOT DEPLOYED)

Commit **`762263bfa`**. The owner screenshotted the 3D phone rendering as
horizontal smeared colour bands.

**Measured on the shipped file:** 10 keyframes across 23.03s, and **no keyframe
at all between 3.733s and 10.333s**. That 6.6s hole is the entire reel sequence
(`SCREEN_CUES.reels` 2.4 → `.end` 10.5). `Phone3D` **scrubs** this video —
`currentTime` is driven straight from scroll position — so seeking into that
span asked the browser to rebuild ~198 inter-frames from one keyframe.
Mid-scroll it cannot finish, and it paints the partial reconstruction: smeared
bands.

`Phone3D`'s own header already stated the rule — *"every frame a keyframe — or
scrubbing stalls"* — and prescribed `-g 1`. A later size pass re-encoded the
file and took the keyframes with it. **The docblock said it; nothing enforced
it.**

Re-encoded at `-g 8` (max gap 0.267s) and trimmed to 11s, since the cues never
reach past 10.5s and 12.5s of the file was never shown. The result is SMALLER
than what it replaces: **4.35 MB vs 5.54 MB** (webm 2.31 MB). `-g 1` measured
8.8 MB — bigger than the broken file — for a texture that paints ~320 CSS px
wide. Frames at 5.0s and 8.5s are visually identical to the old encode.

Guarded by `components/landing/__tests__/phone3d-screen-keyframes.test.ts`,
which parses the MP4's own sync-sample table (stss/stts/mdhd) rather than
shelling out to ffprobe. **Verified to FAIL on the old file** with *"Longest
keyframe gap is 6.600s starting at 3.733s"* and pass on the new one.

---

### 📋 HOW TO SHIP THE TWO FIXES THAT ARE READY

```bash
git checkout fix/phone-screen-keyframes
git merge origin/main            # forward-merge first, always
NODE_OPTIONS=--max-old-space-size=10240 npx tsc --noEmit
NODE_OPTIONS="--no-experimental-webstorage --max-old-space-size=5120" npx vitest run
gh pr create --base main --title "fix(landing): svh fallback + phone recording keyframes"
gh pr checks <n> --watch --fail-fast
gh pr merge <n> --squash --delete-branch
```
Both were gated green on `98f762ec1`; re-run after the forward-merge.

---

### 🔎 THE LANDING IS ALSO HEAVY — MEASURED, NOT FIXED

Not the white-screen cause, but real and worth a pass:
- **11.08 MB** to load the landing, of which a single **`points.bin` is 4.45 MB**
  (the Hall of Fame fish field), plus a 783 KB DRACO model and 2.64 MB of JS.
- **7 simultaneous WebGL2 contexts.** Browsers cap this, far lower on mobile,
  and `brand-ribbon-helix.ts:1250` notes a lost context can poison *every later*
  `getContext("webgl2")` "for ever, with no restore".
- **No device-capability gating.** The only guard is `saveData` / `2g` /
  `slow-2g` in `warm-ahead.ts:154`. A normal 3G/4G connection is not covered and
  `deviceMemory` / `hardwareConcurrency` are never consulted.

SSR itself is healthy: 13,083 chars of visible text, TTFB 0.5s.

---

### 🌐 THE TRANSLATIONS — ALREADY CORRECT ON PRODUCTION, DO NOT "FIX"

The owner asked to make sure the translation work shipped. **It did**, and the
stashed version must NOT be applied.

`stash@{0}` / branch **`wip/landing-pricing-plain-english`** (rescued from the
stash stack so it cannot be lost) holds a 2026-09-04 WIP: `plan.tagline.*`,
`plan.inherit` and the long `plan.included.*` bullets. **Main deleted those
deliberately, later the same day**, on the owner's own instruction — the note
sits in `lib/i18n/en/landing/pricing.ts` around line 910: *"there's just so much
reiteration of everything... It's so wordy. No one wants to read all this"* and
*"Get rid of the subtext under the subscription name"*. They were replaced by
the terse `plan.line.*` / `plan.not.*` set. **Applying the stash would re-add
the wordiness the owner asked to remove.**

Main is the later iteration: **212 pricing keys vs the stash's 155**. Coverage
is complete in every locale:

| Locale | `plan.line.*` | `plan.not.*` | stale `plan.tagline` |
|---|---|---|---|
| Hindi | 15 | 4 | 0 |
| Indonesian | 15 | 4 | 0 |
| Tagalog | 15 | 4 | 0 |
| Urdu | 15 | 4 | 0 |

---

## §A. UPLOADS WERE BROKEN — ROOT CAUSE FOUND, FIXED, LIVE

**Reported (owner, verbatim):** *"multiple people are having problems with
uploading"*, *"on production"*. Discord, user Jacob Ismael: *"uploads wont work
for me for some reason"*.

### What was actually wrong

Vercel production had **107 environment variables and not one storage
credential.** No `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_REGION` or
`S3_BUCKET_NAME` — and not in *any* Vercel environment. The Railway workers had
all four.

Every Vercel path reaching `lib/storage.ts` calls `requireAwsCredentials()`,
which throws `StorageNotConfiguredError`. Uploads presign through S3, so uploads
died.

### Measured before the fix (`get_runtime_errors`, 24h)

| Route | Failures | Distinct users | First seen |
|---|---|---|---|
| `[resolve-image]` — `/api/campaigns`, community dashboards | **1581** | 5 | **2026-07-12** |
| `/api/videos/multipart/create` | **18** | **3** | 2026-09-06 22:19 |
| `/api/user/avatar`, `/api/brand/logo` | 2 | 1 | — |
| `/api/videos/[id]/stream` | 1 | 1 | — |
| `/api/videos/from-drive` | 1 | 1 | — |

`/api/videos/multipart/create` is the upload endpoint. Three distinct users —
that is the "multiple people".

### Why it hid for two months

The image-signing half had failed since **2026-07-12** and was invisible because
**those routes still answered HTTP 200**. It existed only in the runtime error
table. No status code moved, no alert fired, no user-visible error appeared. A
monitor watching status codes would have shown a healthy service.

### The fix (config, not code — no commit)

1. Copied the four vars to Vercel **production** (the two keys as `Secret`,
   region and bucket as `Config`).
2. Redeployed **the same commit** — Vercel captures env **per deployment**, so
   adding a variable does nothing to deployments that already exist.
   `dpl_CiSUtvBR3sfs3ZuraN3fw3f47inZ`, Ready, aliased to `*.rippleugc.com`.

Before writing I confirmed the values **byte-identical to Railway's** by sha256
prefix, and proved them live with a read-only `ListObjectsV2 MaxKeys=1` against
`auto-ugc-761095311734-us-east-1-an` (us-east-1). `MEDIA_CDN_URL` is
`https://media.rippleugc.com`.

### Proven vs not

**Proven:** vars present on production; redeploy Ready and aliased; credentials
valid against the correct bucket; zero storage errors on the new deployment.

**NOT proven — the one open item:** an authenticated upload end to end. My
probes were unauthenticated and I will not sign into a production account.
👉 **Owner: upload one video on www.rippleugc.com. That closes §A.**

### Env drift audit (done, clean)

Every Railway variable name was diffed against Vercel production. Only four
differ, all correctly worker-only: `WORKER_ROLES`, `POSTING_PAUSED`,
`NON_ADMIN_PROVIDER`, `CLAUDE_CODE_OAUTH_TOKEN`. **S3 was the sole real drift.**

⚠️ **Standing lesson:** the two deploy targets hold **separate** env sets and
nothing reconciles them. Railway working is never evidence Vercel is configured.
When storage or media breaks, enumerate `npx vercel env ls production` in full —
an empty grep is not proof of absence — and diff against `railway variables`.

---

## §B. A PRO CREATOR HAD NO WAY TO PAY FOR MAX — FIXED, MERGED

**Reported (owner, verbatim):** *"paying to upgrade optino not showing is a bug
on production, hes not seeing a place to do it, I think he's on a pro plan"*.
Discord, same user: *"where is the option to upgrade?"*

**This is a revenue block. A customer is trying to give us money and the product
has no button for it.**

### Confirmed on `main` by reading the source

`components/layout/Sidebar.tsx` renders exactly four plan CTAs:

| Condition | CTA |
|---|---|
| `FREE` && not trialing && not expired | Upgrade to Pro |
| `isTrialUser` | Stay Max |
| `FREE` && `trialExpired` | Choose your plan |
| `isExpiring` | Regain Pro |

**A PRO subscriber in good standing matches none of them.** Nothing renders.

Settings is worse: `components/settings/CreatorSettingsSections.tsx:785` tells a
PRO user *"You have full access to all features."* — false, MAX is above them —
and offers only "Manage Subscription" (the billing portal). Both places a paying
customer would look are dead ends. Separately, a **MAX** creator was being shown
*"Subscribe to Pro"* — the top paying tier offered a downgrade.

### The fix already existed and was never merged

Branch `fix/pro-can-upgrade-to-max`, commit `3124eed8b`, authored **2026-09-05**
against the owner's request that day (*"make sure a peroson on pro has an upgrade
button to upgrade to max"* / *"on production and on v2"*). `v2/catchup` was
already right; `main` was not. It is a **port of the V2 shape**, so after it
lands the plan-CTA region is identical on both branches and the V2 merge is a
no-op there.

What it changes (4 files, +430/−10):
- `UPGRADEABLE_PLANS = FREE, LITE, PRO` drives the sidebar entry: "Current plan
  · PRO" above a ghost "Upgrade" → `/pricing`. MAX and ADMIN deliberately absent
  — a dead link on the top tier is worse than no link.
- `SUBSCRIBED_PLANS = PRO, MAX, ADMIN` drives "Manage Subscription".
  Deliberately **not** the inverse — PRO is in both.
- `planLoaded` now required because the block prints the plan name; without it a
  PRO creator flashes "Current plan · FREE".
- `!isExpiring` is load-bearing on `main`: unreachable under the old FREE-only
  gate, and without it an expiring PRO renders **both** blocks at once.
- `!isTrialUser` on the account menu — a regression the widening would otherwise
  have shipped. A trial creator's `effectivePlan` resolves to MAX, so
  `SUBSCRIBED_PLANS` would offer them "Manage Subscription", a button that
  cannot work with no Stripe subscription.
  ⚠️ **`v2/catchup` still has this bug — port it back.**

### Status

Forward-merged `origin/main` (head `59568614d`, 0 behind).
`tsc --noEmit` @10240 → **exit 0**.
`npx vitest run` → **Test Files 2406 passed | 6 skipped**, **Tests 31114 passed
| 31 skipped**, no `Errors` line, **exit 0**.
Pushed as **PR #1611**; every check passed (Vercel `pass`, CodeRabbit `pass`,
mergeable/CLEAN); **squash-merged into `main` at 2026-09-07T02:26:35Z**.
`main` is now `5280b18a0` and Vercel is building it for production.

Remaining: confirm on production once that deploy is Ready — sign in as a PRO
creator and look for "Current plan · PRO" with an "Upgrade" link in the
sidebar.
⚠️ **Never `gh pr merge --auto`** here — no repo-level auto-merge, so it merges
immediately instead of queueing. That is how #749 landed red.

---

## §C. THE PRODUCTION PATH — IN ORDER

1. **§A:** owner uploads one video on www.rippleugc.com to confirm. *(1 min)*
2. **§B:** ✅ merged. Confirm the sidebar shows "Upgrade" for a PRO account once
   the `main` deploy is Ready.
3. **V2 launch** — the owner's decision, §0.

**§A and §B were independent of V2 and did not wait for it. Both are done bar
the owner's own eyeball check.**

---

# PART 2 — V2

## §D. IS V2 READY TO LAUNCH? — NO. THE OWNER IS LAUNCHING ANYWAY (§0)

The unit gate is green and real. That is not the same as ready. This section is
the risk register the owner accepted, not an argument against shipping.

⚠️ **Two of the eight below were CLOSED by the QA lane before it was paused** —
blockers 2 and 6. Their rows are struck through and the measurement is in §F.

**What is genuinely done:** 42,954 tests passing with tsc clean; proration
correct; 57 migrations proven safe; every owner ruling from 2026-09-06 shipped.

**What blocks launch:**

| # | Blocker | Why it blocks |
|---|---|---|
| 1 | **No flow verified end to end** | The green gate proves no regressions. It does **not** prove a creator can sign up, connect an account, schedule a post and see it publish. |
| 2 | ~~**Playwright dead since 2FA landed**~~ **CLOSED** | Unblocked by the stub mailbox, 2FA left ON. `3 passed (33.1s)`, exit 0. Commit `68cf41c62`. |
| 3 | **Editor side has ZERO e2e coverage** | No editor-journey spec exists. The editor rail had two blockers overnight and nothing would have caught them. |
| 4 | **`cpb-01` — boosted charges defer forever** | We never bill for boosted campaigns. Direct revenue loss on day one. |
| 5 | **`cpb-04` — double-charge risk** | Any at-least-once webhook redelivery can double-charge on every money path. |
| 6 | ~~**`__tests__/qa/**` never re-measured**~~ **CLOSED** | Re-measured: `9 failed | 273 passed` → `4 failed | 278 passed (282)`. The 4 left are exactly cpb-01 (x3) and cpb-04 (x1). Commit `b5a9b4d80`. |
| 7 | **27 dark tests** | 12 admin (a `TEST_ADMIN_*` naming mismatch), 13 planner-row, 2 hollow specs. Worse than missing tests — the green number is trusted. |
| 8 | **Nothing watches the watcher** | If Scheduler-Poster dies, publishing, payouts, escrow, digests **and the staleness alarm** stop together. Nothing pages. |

Items 4 and 5 are money. Items 1–3 are "we do not know if it works". Neither
set should ship.

**Honest estimate: the blocking set is small and fully known** — two one-line
money fixes, one env-var Playwright unblock, one new spec, one QA re-measure.
None of it is open-ended research.

---

## §E. WHERE THE CODE IS

- Launch branch **`v2/catchup`**, head **`c8aa387b4`**, pushed.
- **1859 commits ahead of `main`.**
- Working checkout: `.claude/worktrees/v2-lite-editing-lock`.
- Sealed QA worktree: `.claude/worktrees/v2-qa` — sync with
  `git -C <v2-qa> merge --ff-only v2/catchup`. Never commit there.

### The gate, as last measured
```
tsc --noEmit    exit 0   (at --max-old-space-size=10240; 5120 OOMs with exit 134)
npx vitest run  exit 0   42,954 passed | 0 failed
```
`test-gate` decides on the child's **real** exit code, so a run with 0 failures
can still exit 1 (the `#745` teardown class) and refuse a push. If it returns,
look for a module-level floating promise that logs after a test finishes.

⚠️ **tsc needs 10240, not 5120.** At 5120 it dies with `Ineffective mark-compacts
near heap limit` and **exit 134** — an OOM that reads nothing like a type error.
The numbers differ on purpose: tsc is one process; vitest forks a worker pool and
10GB *per worker* would exhaust the box.

⚠️ **Read tsc's own exit status.** `~/.claude/bin/pre-push-test-gate` was found
running `if ! tsc … | tail -25`, so the pipeline reported **tail's** status —
always 0 — and every OOM had been passing as a clean typecheck. Fixed there.

---

## §F. AGENT LANES — ALL FIVE PAUSED, STATE RECORDED

Owner: *"Pause all the other stuff and put it in the handoff."* Done. Nothing
was committed half-done. Each lane below can be resumed by a fresh agent from
the artefacts named.

### The QA lane — REAL RESULTS, TWO BLOCKERS CLOSED

Its finished work is **already merged into `v2/catchup`** (commits `b5a9b4d80`,
`68cf41c62` — test/infra only, no product code).

**TASK 1 — the QA suite was re-measured for the first time in a day.**
`Tests 9 failed | 273 passed (282)` → **`4 failed | 278 passed (282)`**.
The 4 remaining are **exactly cpb-01 (x3) and cpb-04 (x1)** — the two money
defects other lanes own. Crucially: **none of the 5 it fixed was a product
defect.** All five were shared-database interference between parallel test
files; `fileParallelism: false` alone took 9 → 6, measured back to back on the
same tree. So the "30 red" figure that haunted this file was mostly harness
noise, not broken product.

**TASK 2 — Playwright unblocked the RIGHT way.** It chose route (b), the stub
mailbox, **not** the `TWO_FACTOR_ENABLED=false` kill switch, so **2FA is still
exercised**. `3 passed (33.1s)`, exit 0. `scripts/qa/stubs/server.mjs` now
serves `GET /qa/emails` with untruncated bodies and `e2e/helpers.ts` parses the
code from the body — deliberately not from `/qa/recorded` (800-char cut) and not
from the `Idempotency-Key` header that §G removes.

**TASK 3 — the full Playwright suite was at 113/163 when paused. Result NOT
SEEN.** Do not quote a pass/fail number for it; re-run it.

**TASK 4 — the editor journey was MAPPED but the spec was NOT written.** There
is confirmed **zero** editor e2e coverage today. The map, which is the expensive
half of that work:
- The path is **`/editor/marketplace`**, *not* `/editor/jobs` (a different
  subsystem). Flow: `editor-claim-button` → `POST /api/editor/requests/{id}/claim`,
  then `editor-open-deliver` → presign / PUT / `deliver`.
- ⚠️ **An `EditorProfile` is not a seat.** `sessionIsEditor`
  (`lib/editor/session.ts:53`) reads `teamMemberships` off the JWT, so the editor
  needs a `BrandTeamMember` row with an editor role created **before login**, or
  the storage state carries no editor claim. **The QA seed creates no such row
  for any `qa-user-editor-*`.**
- ⚠️ `app/editor/layout.tsx:447` bounces a confirmed-incomplete roadmap to
  `/editor/onboarding`, and `/editor/marketplace` is **not** exempt — the fixture
  must satisfy it.
Both gotchas would have made a naive spec silently wrong.

### The four fix lanes — paused, each in its own worktree

Second dispatch, this time with real isolation (see the mistake below). Each has
its own worktree and had only just started; none reached a commit.

| Lane | Worktree | Resume from |
|---|---|---|
| cpb-01 | `.claude/worktrees/agent-a0bd2e0a8a2109bf9` | salvage patch + §G |
| cpb-04 | `.claude/worktrees/agent-a2f26be1f6de28855` | salvage patch + §G |
| draft-tz + 2FA | `.claude/worktrees/agent-abc2a366373415c11` | salvage patch + §G |
| dark coverage | `.claude/worktrees/agent-a84ff187180f5fc49` | fresh discovery |

### Salvage patches from the FIRST dispatch — review, do not trust

Partial, unverified, uncommitted diffs against `c8aa387b4`:

| Lane | Patch | Size |
|---|---|---|
| cpb-01 | `<scratchpad>/salvage/cpb-01.patch` | 140 lines, 2 files |
| cpb-04 | `<scratchpad>/salvage/cpb-04.patch` | 341 lines, 2 files |
| draft-tz + 2FA | `<scratchpad>/salvage/draft-tz-2fa.patch` | 549 lines, 5 files |

`<scratchpad>` = `/private/tmp/claude-501/-Users-easonjiangabc-Documents-Local-Dev-Projects-RippleUGC/2e8ca56d-c95c-442c-9a7d-89dfa1eb645c/scratchpad`

The draft-tz lane is the furthest along — it reported *"My new test and the 2FA
guards pass. One fake needs the new model."* and had written
`app/api/posts/draft/__tests__/default-slot-timezone.test.ts`. Treat that claim
as its word, not a measurement.
The dark-coverage lane reported *"Discovery has produced a hard conflict"* and
then edited nothing, so **what that conflict was is unrecorded.** Redo discovery.

### ⛔ THE DISPATCH MISTAKE — DO NOT REPEAT IT

The first dispatch told four lanes *"you have your own git worktree"* but never
passed the isolation flag, so all four inherited the same checkout and created
branches in it, switching the branch out from under each other:

```
19:07:41  v2/catchup     -> fix/cpb-01-boosted-charge-gate
19:08:03  fix/cpb-01-... -> fix/cpb-04-double-charge
19:08:17  fix/cpb-04-... -> fix/draft-tz-and-2fa-header
19:08:59  fix/draft-tz-. -> fix/dark-test-coverage
```

All four lanes' edits ended up mixed in one working tree. **Disjoint file
ownership is not enough — agents collide through the shared git index.** One
real worktree each, or serialise. Caught before any commit.

### ⚠️ QA worktree rules

`.claude/worktrees/v2-qa` is **single-occupancy** — the infra binds fixed ports
(app `:3100`, stubs `:4100`, Redis `:63801`, DB `ripplev2_qa`). A second lane
cannot coexist.

⛔ **Never prefix `NODE_OPTIONS=` on a command there.** The egress guard lives
*inside* `QA_NODE_OPTIONS`; a prefix replaces it and the sealed lane silently
starts reaching the real internet. Everything goes through
`bash scripts/qa/infra/qa.sh ...`. A previous run nearly wrote to the owner's
live Google Sheet this way.

---

## §G. V2 DEFECTS STILL OPEN

⚠️ **`__tests__/qa/**` is EXCLUDED from the main `npx vitest run`.** A green full
suite says nothing about it.
```bash
cd .claude/worktrees/v2-qa
git merge --ff-only v2/catchup
bash scripts/qa/infra/qa.sh vitest -c vitest.qa.config.ts __tests__/qa
```

- **`cpb-01` — boosted charges defer forever.** The gate demands a GRANT under
  the *containing* cycle key, which by construction never exists. Patch is one
  `where` clause — `cycleKey: { gte: cycleKey }` — at
  `lib/plan/boosted-campaign-billing.ts:1556-1573`. Its first assertion is also
  self-contradictory: lines 71 and 74 require the same array to equal
  `["2026-10-15"]` **and** contain `"2026-09-15"`. That case must move to the
  ruling regardless.
- **`cpb-04` — the test pins the fix in the wrong layer.** Making it green *as
  written* would let any at-least-once webhook redelivery **double-charge on
  every money path**. Real one-line fix at `lib/scheduling/hooks.ts:861` (use
  `premiumPostChargeState`'s key, not the bare one); re-point the test at
  `recordScheduledPostsCreated`.
- **`app/api/posts/draft/route.ts:97`** has the same `setHours(9)` server-zone
  bug fixed on the editor rail, so the two rails are out of sync.
- **Nothing watches the watcher.** `checkHeartbeatStaleness()` has exactly one
  call site — inside `worker/index.ts`, the process it monitors.
- **21 of 52 crons write no heartbeat**, so their silence is undetectable.
- **Five enrich boot registrations run once at module load with no retry**, and
  `withCronLock` fails **closed** on a Redis error (warns, returns
  `{ran:false}`, does not throw). A Redis blip at boot leaves the repeatables
  unregistered until the next deploy, with only a WARN.
- **Plaintext 2FA code in an outbound HTTP header.** `lib/email/two-factor.ts:60`
  builds a `messageKey` containing the code, which becomes the
  `Idempotency-Key` sent to Resend, while the route's docblock claims the code is
  never logged or returned. Hash it. *(Salvage patch exists — §F.)*
- **`payFormSeed`** dead remount on brand payments.
- **Dark coverage:** 12 admin tests (`TEST_ADMIN_*` naming mismatch), 13
  planner-row tests, 2 structurally hollow specs.
- **`STRIPE_PRICE_LEGACY_LITE` is empty and that is CORRECT.** It lists retired
  price ids and Lite has never been sold. An audit ranked this HIGH; overstated.

---

## §H. PLAYWRIGHT — WAS DEAD SINCE 2FA, NOW UNBLOCKED

**Was:** `3 failed · 160 did not run` at `[setup]` / `[setup-brand]` /
`[setup-creator]`. Login needs a 6-digit email 2FA code but `e2e/helpers.ts`
did email+password and waited for `**/dashboard`, timing out on the "Enter your
code" screen. **It was never green on 17 August — it last RAN then.**

**Now: FIXED, commit `68cf41c62`.** Route (b) was taken — the stub mailbox, not
the `TWO_FACTOR_ENABLED=false` kill switch — so **2FA is still exercised**.
`scripts/qa/stubs/server.mjs` serves `GET /qa/emails` with untruncated bodies
and the helper parses the code from the body. Setup: **`3 passed (33.1s)`,
exit 0.**

Deliberately NOT used: `/qa/recorded` (truncates bodies at 800 chars, the code
sits past the inlined CSS) and the `Idempotency-Key` header (§G removes it).

⚠️ **The full suite has NOT been re-run to completion since the unblock** — it
was at 113/163 when paused. An earlier run measured 80 passed / 19 failed / 64
skipped, but that was on the OLD broken setup. **Re-run it; quote no old
number.**

Still to do: audit the skips. A describe-scope `test.skip()` applies to the
**whole describe**, and exactly that bug silently darkened the entire
authentication suite once already.

---

## §I. MIGRATIONS — PROVEN SAFE, NOT APPLIED

**57 pending.** They apply **automatically** on the V2 merge; there is no command
for the owner to run:
- Vercel `package.json:11` — `prisma migrate deploy && next build` when `VERCEL_ENV=production`
- Railway `railway.toml:51` — `releaseCommand = "npx prisma migrate deploy"`

Both build from a fresh checkout of the pushed commit, not from a laptop.

**Proof** (`integration/migration-chain-replay.integration.test.ts`): builds a
scratch Postgres from `origin/main`'s own migration contents, replays the pending
set, checks `migrate diff` → **exit 0, zero drift**, re-run is a no-op. Run with
the local lane credentials, not `postgres:postgres`.

### ⛔ The trap that was defused — do not undo this

`20260808170000_delete_in_app_warmup_product` and
`20260826120000_drop_in_app_warmup_product` are now permanent `SELECT 1;` no-ops.
They used to drop 4 tables, an enum and 3 columns —
`ConnectedAccount.autoWarmup`, `ScheduledPost.recordWarmup`,
`ScheduledPost.warmupScheduled`. `origin/main`'s Prisma client still declares all
three (`schema.prisma` 1244, 1425, 1426), so its generated client names them in
the SELECT list of **every** `ScheduledPost` read — **including the publish
worker's queue query**. `migrate deploy` runs BEFORE `next build` on Vercel and
before the worker boots on Railway, so on the launch push those drops would have
landed while `main` was still serving. **Publishing would have stopped for the
length of the build.**

Real teardown is owed as a follow-up PR once V2 is live and verified. Procedure:
`docs/deferred/README.md`. SQL: `docs/deferred/drop-warmup-tables.sql`. Pinned by
a test so it cannot be quietly re-armed.

**Optional de-risking (recommended):** apply them ahead of the merge so launch
night is code-only. Everything left is additive, so production keeps running
`main` happily with unused extra columns.
```bash
DATABASE_URL="<production URL>" npx prisma migrate status   # expect 57 pending
DATABASE_URL="<production URL>" npx prisma migrate deploy
```
Never run by an agent — production is read-only for us.

---

## §J. OWNER DECISIONS ALREADY ANSWERED — DO NOT RE-LITIGATE

- **Creator Catalyst** → *"Force LITE anyway — I want the cost off my books"*.
  Shipped as an effective-plan **override**, not a plan write (LITE is not in
  production's `Plan` enum until the migrations land, and `syncPlanFromStripe`
  would rewrite the column on every page load).
- **Onboarding** → *"they shuold only have to complete the new steps"*, then
  "never re-lock finished work". Shipped; the "out-of-order progress does NOT
  unlock" rule was retired as the stated cost, its three tests **moved, not
  deleted**.
- **Trial** → *"trial is 7 days and 5 posts worth of credits"*, *"5 boosted posts
  across 4 platforms"*. **The 7-day clock alone ends it.** `isTrialOver` reads
  `trialEndsAt` and no post count; `TRIAL_FREE_POSTS = 5` describes the grant's
  size and its docblock says "⛔ FIVE POSTS ENDS NOTHING". `TRIAL_CREDIT_GRANT`
  is derived from the rate table (5 edits + 20 platform-posts = **30** credits at
  v3), never typed.
  ⚠️ The 2026-08-15 ruling "5 posts, no clock" is **superseded** but still appears
  in `docs/V2-DEPLOY-RUNBOOK.md` (~:1377). Correct it before quoting — it cost a
  subagent a full round.
- **Trial end** → leftover posts pause; scheduling beyond the trial is prevented.
- **Proration** → already correct, no work needed. `applyLivePlanChange`
  (`lib/stripe/live-plan-change.ts`, from `app/api/stripe/checkout/route.ts:~190`)
  changes a live subscription **in place** with
  `proration_behavior: "create_prorations"`, so Stripe credits the unused part of
  the old price and it never falls through to a second Checkout (which would
  double-bill the overlap). A same-interval step down is allowed (owner,
  2026-08-31) so a MAX subscriber can pick Lite on merge day; a shorter interval
  is refused. The credit is a **credit, not a refund**. The update clears **both**
  `cancel_at_period_end: false` **and** `cancel_at: null` — without the second, a
  Catalyst member buying a V2 plan on 1 September would swap price and still have
  Stripe delete it on the 15th.
  *Verified by reading source; no live Stripe transaction was run, and must not be.*

### Still owed by the owner
- **§A:** upload one video to confirm the storage fix.
- **§B:** merge PR #1611 once Vercel is green.
- **Merge `v2/catchup` → `main`** once §D's blockers clear.
- **Admin → Portfolio builder → Settings → "generation enabled" OFF.**
  `/portfolio-maker` is public and 200s but its worker was deleted; a submission
  emails "we're building it" and nothing builds. Measured against production
  Redis: `waiting 0, active 0, consumers 0`, last completed job 2026-06-21.
  Dormant, not stranded.
- **Attach the IG/FB scrapers to the boosted campaign** before launch.

### Answers for the Discord thread
- **Snapchat:** not supported. The `Platform` enum on `main` is
  `INSTAGRAM | TIKTOK | YOUTUBE | FACEBOOK` — the same four the trial's "5
  boosted posts across 4 platforms" ruling prices.
- **"Where is the option to upgrade?"** → §B. Real bug, fix in PR #1611.

---

## §K. PRODUCTION STRIPE CONFIG — SET, UNVERIFIABLE FROM HERE

All `Secret`/Hidden, so these were written but cannot be read back. The write
succeeded; the stored value stays unproven until a V2 build resolves a price.

| Variable | Now points at |
|---|---|
| `STRIPE_CREDIT_PACK_CREATOR/STUDIO/AGENCY_PRICE_ID` | today's $282 / $698 / $1,656 |
| `STRIPE_V2_LOYALTY_COUPON_ID` | `v2-loyalty-30-first-month` (was UNSET — the 30% offer was silently off) |
| `STRIPE_LITE_PRICE_MONTHLY` / `_YEARLY` | $49 / $528 |

⚠️ **Staging for the V2 merge build, not a hotfix.** Vercel reads env at build
time and none of that code is on `main`. An earlier claim that the pack
mispricing was a "live money loss" was **wrong**: `/credits` 404s on production
and there is no purchase path, so nobody could buy a pack. Every money finding in
§G is gated behind the merge.

---

## §L. IF YOU DO ONE THING

Close §A and §B first — they are live and independent of V2. Then clear §D's
eight blockers and **merge `v2/catchup` into `main`.** Boosted campaigns are not
being charged and credit cycles are not rolling over, because the crons that do
both exist only on that branch.

---

## §M. HOUSE RULES THAT HAVE EACH COST REAL TIME

- **One real worktree per agent**, or serialise. Disjoint file lists do not
  prevent an index collision. *(Cost: this round — §F.)*
- **One full vitest suite at a time on this box** — take
  `/private/tmp/ripple-fullsuite.lock`. Four parallel gates once drove a 16-core
  machine to load 270.
- **Forward-merge `origin/main` before gating.** A stale branch can be green
  locally while `main` has added a test it breaks.
- **Read the real summary line**, never a wrapper's exit code. A pipeline's
  status is the last command's — `tsc | grep; echo $?` reports grep's.
- **Never truncate an enumeration** when the question is completeness. A grep on
  an env list once produced a false outage diagnosis.
- **Never weaken, skip or delete a test.** Move it to the corrected ruling and
  say so in the commit body.
- **Never `git add -A`, never stash, never rebase or force-push** a published
  branch. The stash stack is shared across every worktree and other sessions pop
  it.
- **Never `gh pr merge --auto`** — no repo-level auto-merge here, so it merges
  immediately instead of queueing.
- **Do not restart the owner's dev server on :3000.** Never sign in as
  `max@ripple.local`. Production database is read-only for agents. `.env.local`
  pairs a LOCAL database with LIVE Stripe, PRODUCTION S3 and Redis — verify the
  credential, never the DB URL.
