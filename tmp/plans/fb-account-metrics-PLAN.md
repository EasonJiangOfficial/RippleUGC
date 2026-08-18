# Facebook **Account (personal profile)** metrics — BUILD PLAN

**Lane:** `plan/fb-account-metrics` · worktree `.claude/worktrees/fb-account-plan`, branched from **origin/main (PRODUCTION)**
**Written:** 2026-08-09 by the planning agent. **No product code was written in this lane.**
**Target:** ships to production off `main`. No V2 tokens, no V2 primitives, match main's conventions.
**Owner ask (2026-08-09):** *"a creator should be able to connect their Facebook ACCOUNT (personal profile) — not just a Page — for VIEW METRICS ONLY, NO POSTING. Apify scrapes it."*

---

## 0. ASSUMPTIONS

**Actor `KoJrdxJCTtpon81KY` returns posts with view counts for personal-profile urls — owner-confirmed 2026-08-09 ("for apify profile I know it works"; he configured the actor himself), not verified in-repo. The recorded probe fixture `lib/apify/__tests__/fixtures/facebook-posts-scraper.sample.json` is a PAGE run (`https://www.facebook.com/BBCEarth`), so nothing in this repository speaks to profile support either way.** This plan treats profile scraping as a working capability and does not design a fallback for it. The one downstream consequence that *does* need care is the **id shape** a profile item carries (§1.F3) — that is a matcher-coverage question, not a does-it-work question, and §3/WP-5 handles it with a real production counter rather than a guess.

Two smaller assumptions, flagged for the next reader:
- **The profile fixture used by WP-5's tests will start out SYNTHETIC** — hand-derived from the Page fixture by dropping the two Page-only fields and swapping the author block (§1.F2). The first real profile item that discovery pulls in production **must** be recorded and committed to replace it (WP-5's exit criterion).
- **Apify per-run cost is unknown to this repo.** `lib/usage/cost-model.ts:249` is a self-declared placeholder. §4 says what to do about that.

---

## 1. VERIFIED GROUND TRUTH (read from this worktree; two corrections to the brief)

Every finding below was read out of the tree in this worktree. **F3 and F4 were executed** against the repo's own code via a throwaway vitest probe (deleted before this file was written). Do not re-derive; do verify anything you intend to lean on.

### F1 — ★ **The Apify job cannot see an account that has never published. This feature needs a NEW ingest path, not a tweak to the existing one.**
`worker/facebook-metrics-refresh.ts::collectAccountGroups()` starts from
`prisma.platformPost.findMany({ platform:"FACEBOOK", viewsFrozen:false, … })` and **groups by account**. Accounts are discovered *from posts*, never the other way round; even `accountsConsidered` only counts accounts seen on a post row.

A metrics-only profile has **zero PlatformPost rows by construction** — it never goes through a publish path, so nothing ever mints one. "Connect the profile and the existing 6-hourly cron picks it up" **is false**. Something must **CREATE** PlatformPost rows from scraped items. That is a new discovery job (WP-5) and it is the largest piece of work in this plan. The brief under-weights it.

### F2 — What the recorded (Page) fixture actually contains, and which fields are Page-specific
`lib/apify/__tests__/fixtures/facebook-posts-scraper.sample.json` — 5 items, 145 KB, recorded 2026-07-17 against a PAGE vanity url. All five are structurally identical:

```
facebookUrl        "https://www.facebook.com/BBCEarth"     <- submitted start url, echoed
inputUrl           "https://www.facebook.com/BBCEarth"     <- same, echoed
pageName           "bbcearth"                              <- PAGE-SPECIFIC
pageAdLibrary      {"id":"118883634811868", …}             <- PAGE-SPECIFIC (Meta Ad Library node)
postId             "1599909428159513"                      <- NUMERIC
facebookId         "100044214140223"
feedbackId         "ZmVlZGJhY2s6MTU5OTkwOTQyODE1OTUxMw=="  <- base64 of "feedback:<numeric postId>"
url                "https://www.facebook.com/reel/1037896558834513/"
topLevelUrl        "https://www.facebook.com/100044214140223/posts/1599909428159513"
user               {id, name, profileUrl, profilePic}      <- GENERIC actor node
time / timestamp   ISO + epoch
isVideo            true   (all 5)
viewsCount / videoPostViewCount / likes / comments / shares   <- all present, all positive
topReactionsCount  count of distinct reaction TYPES, not a total (already documented in-repo)
media[]            deep FB GraphQL video node (~90 keys); thumbnail on an EXPIRING fbcdn `oe=` url
topComments[]      comment objects
```

**Exactly two fields are Page-specific: `pageName` and `pageAdLibrary`.** Expect both absent or null on a profile item; nothing may be keyed off them.

Two details that matter downstream:
1. `media[0].owner.__typename === "User"` and `user` is a generic actor node — the actor's author parser is not page-shaped, consistent with the owner's account.
2. `topComments[0].author.id === "pfbid0y6WxT5FxCpTFqRQCgSLHwfToZJbvony2cdMXMvW5LGJaxgHpmULJ3QCj4228yxUUl"` — a **real personal-profile identity, rendered as an opaque `pfbid…` slug, not a numeric id.** That is the in-repo evidence behind F3.

**The synthetic profile fixture** (WP-5) = this shape minus `pageName`/`pageAdLibrary`, with `facebookUrl`/`inputUrl` set to a profile url. Label it `SYNTHETIC` in a header comment and replace it with a recorded item as soon as one exists.

### F3 — ★ **The repo's own id extractor drops the three commonest personal-profile permalink shapes.** Proven by execution.
Ran `extractFacebookPostId` / `apifyItemCandidateIds` from `lib/apify/facebook-posts.ts` under the project's own vitest:

```
1037896558834513  <-  https://www.facebook.com/reel/1037896558834513/                        OK
1599909428159513  <-  https://www.facebook.com/100044214140223/posts/1599909428159513        OK
NULL              <-  https://www.facebook.com/permalink.php?story_fbid=pfbid02…&id=1000123…   DROPPED
NULL              <-  https://www.facebook.com/jane.doe.7/posts/pfbid02abcXYZdefLMNOPqrs       DROPPED
NULL              <-  https://www.facebook.com/share/p/1AbCdEfGhI/                             DROPPED
NULL              <-  https://www.facebook.com/photo/?fbid=1234567890123456&set=a.111          DROPPED
1234567890123456  <-  https://www.facebook.com/jane.doe.7/videos/1234567890123456/           OK
1234567890123456  <-  https://www.facebook.com/permalink.php?story_fbid=1234567890123456&…   OK
```
and for a `pfbid`-slug item:
```
apifyItemCandidateIds({postId:"pfbid02abcXYZ", url:".../posts/pfbid02abcXYZ", topLevelUrl:"…story_fbid=pfbid02abcXYZ&id=…"})
  ->  []
mapApifyPostMetrics(same)
  ->  {"candidateIds":[],"viewCount":4200,"likeCount":12}    <- metrics present, NO id to attach them to
```
`worker/facebook-metrics-refresh.ts` then does `if (metrics.candidateIds.length === 0) continue;` — silently drops it.

**Consequence, and how this plan handles it.** **Profile VIDEO and REEL posts extract cleanly; text / photo / share posts do not.** For this product that is close to harmless — RippleUGC pays on video views — so WP-5 ingests **only items that yield a numeric id**, and makes that a *stated, tested* limitation rather than an accident. It also emits a `itemsSkippedNoId` counter per run so we can **measure** the real drop rate against live profiles in week one instead of guessing. If that counter comes back high (profile *videos* also arriving as `pfbid` slugs), the fix is to key on **`feedbackId`** — present on all five fixture items, base64 of `feedback:<numeric postId>`, and stable — **not** to widen the numeric extractor (§6.7).

### F4 — `buildFacebookPageUrl` already builds a profile url, with one sharp edge. Proven by execution:
```
{platformUserId:"100012345678901", username:"jane.doe.7"} -> https://www.facebook.com/100012345678901
{platformUserId:null,             username:"jane.doe.7"} -> https://www.facebook.com/jane.doe.7
{platformUserId:null,             username:"Jane Doe"}    -> null      (space fails /^[A-Za-z0-9.]+$/)
{platformUserId:null,  username:"profile.php?id=1000123"} -> null      (?, = fail the same gate)
```
⇒ a profile identified only by a `facebook.com/profile.php?id=<n>` url **must have `<n>` parsed out at claim time and stored in `platformUserId`.** The url builder cannot be handed the raw pasted string. WP-3 owns that parser.

### F5 — ★ **CORRECTION to the brief: the Apify cron is 6-HOURLY, not 55-minute.**
`worker/index.ts:3551`:
```ts
if (roles.has("enrich")) cron.schedule("0 */6 * * *", () => {
  void safeWithCronLock("facebook-metrics-refresh", 55 * 60 * 1000, async () => { … });
});
```
`55 * 60 * 1000` is the **lock TTL**, not the cadence. `FACEBOOK_METRICS_STALE_MS = 5h` in the worker sizes the staleness window just under the 6h cadence. This materially changes §4's cost math.

### F6 — ★ **Creating PlatformPost rows for a campaign-attached account IS creating money.** Needs an owner decision.
- `lib/pay-cycle-service.ts:256` sweeps `prisma.platformPost.findMany({ where:{ connectedAccount:{ campaign:{ brandId }, disconnectedAt:null }, postedAt:{gte,lt} } })` — **no filter on how the row was created**, and none is possible: `scheduledPostTargetId` is nullable *by design* for scraped/feed-synced rows.
- `lib/sync/campaign-pay-snapshot.ts` stamps `paymentPerVideoSnapshot` / `cpm*Snapshot` at **CREATE** time.

⇒ Every post we scrape off a personal profile becomes a **payable video**, priced at the campaign rate, the moment we insert it. "View metrics only" is not automatically a read-only feature. §5.Q1. Do not let an implementer settle this by copy-paste.

### F7 — Cost shape is one actor run per account per pass, and the repo cannot price it.
`RESULTS_LIMIT_PER_PAGE = 50`; the loop is deliberately **serial, one url per run** (a shared `resultsLimit` starved every page after the first). Current fleet: **49 accounts × 4 passes/day ≈ 196 runs/day ≈ 5,900 runs/month.**
`lib/usage/cost-model.ts:249`: `centsPerUnit: rational(1n,1n)`, `source: "PLACEHOLDER — Apify compute-unit billing has no fixed per-run price; see CONCERNS"`. **The admin cost dashboard's Apify line is fiction, not a measurement.** The only real datum is the owner's: 49 accounts on this cadence exhausted a $5/month tier.

### F8 — Provider routing already fails CLOSED; every sync call site already catches.
`lib/providers/index.ts::castProviderName` throws for any unrecognized `provider` ("Please disconnect and reconnect this account"). All six `syncPostsForAccount` call sites sit inside `try/catch`:
`worker/refresh-orchestrator-tick.ts:408` · `app/api/dashboard/route.ts:868` · `app/api/accounts/[id]/sync/route.ts:68` · `app/api/campaigns/[id]/refresh-views/route.ts:193` · `app/api/brand/pay-cycles/[id]/refresh-views/route.ts:113` · `lib/brand-roster-sync.ts:113`.
⇒ a new provider value degrades to a logged error rather than a crash — but it renders a user-facing **"Sync failed" 500** on the manual-sync route and bumps `totalErrors` in the orchestrator. Those need **explicit skips** (WP-4), not an accidental throw.

### F9 — **"1 account per platform per campaign" blocks Page + Profile on the same campaign.**
Enforced in exactly two places: `app/api/accounts/[id]/route.ts:62` and `app/api/campaigns/[id]/accounts/route.ts:58` (match on `platform`, `disconnectedAt:null`, `id:{not:…}` → 409 *"This campaign already has a facebook account (@x). Remove it first."*). §5.Q3.

### F10 — Tokenless rows already have a convention.
`ConnectedAccount.accessToken` is `String @db.Text` **NOT NULL**. The PFM webhook (`app/api/webhooks/post-for-me/route.ts:190`) writes `encrypt("pfm:<sa.id>")` as a `placeholderToken`. A scrape row follows suit: `encrypt("scrape:<profileKey>")`, `tokenExpiresAt: null` (so `ensureFreshAccountToken`, `lib/token-refresh.ts:377`, returns it untouched).

### F11 — A distinct `provider` value keeps scrape rows out of PFM's disconnect sweep.
`lib/providers/pfm-reconcile.ts` marks any `provider:"POST_FOR_ME"`, `disconnectedAt:null` row whose `providerAccountId` is absent from PFM's connected list as disconnected. A profile row is not in PFM's list — **so it must NOT carry `provider:"POST_FOR_ME"`**, or the next reconcile would silently disconnect it.

### F12 — There are exactly three FB connect surfaces on `main`, and the shared one already covers both sides.
| File | Role | Copy that must change |
|---|---|---|
| `components/accounts/AccountsContent.tsx` | **THE shared surface** — rendered by `components/posts/AccountsModal.tsx` (`/posts/create?accounts=1`, canonical per `lib/accounts-surface.ts`) **and** by `components/creator/CreatorToolsHub.tsx`. Brand-side and community-side creators both land here. | `:102` "No connectable Facebook **Page** was found…" |
| `app/campaigns/[id]/page.tsx` | per-campaign connect card | `:2401` "Facebook connects through a **Page you admin** — a personal profile **won't work**." and `:1008` "Facebook only posts through a Page you admin…" |
| `components/campaigns/wizard/JoinStepConnect.tsx` | join wizard | `:126` same "No connectable Facebook Page was found" string |

**The owner's brand/community parity rule is already satisfied by the architecture**: `AccountsContent` is one component serving both sides. The other two are campaign-scoped, not side-scoped. **No fork, no extraction needed.**

### F13 — Guard-test reality on `main` (the brief's convention list is partly V2-only)
- `__tests__/design/no-hardcoded-palette.test.ts` **does not exist on main.** Neither does an `animate-spin` guard. Do not hunt for them; do not add allowlist entries to an allowlist that isn't there.
- `__tests__/design/strip-comments.ts` **does exist** and is the house source-guard idiom — use it for any new source guard.
- `__tests__/copy/no-emdash.test.ts` is scoped to **email templates only**, so UI copy may keep em dashes (matching every surrounding string in the files above).
- Existing FB/Apify tests a change must keep green or deliberately invert:
  `app/api/oauth/facebook/__tests__/route.test.ts` · `app/api/webhooks/post-for-me/__tests__/facebook-account-webhook.test.ts` · `__tests__/components/AccountsFacebookConnect.component.test.tsx` · `lib/apify/__tests__/facebook-posts.test.ts` · `lib/apify/__tests__/client.test.ts` · `worker/__tests__/facebook-metrics-refresh.test.ts` · `lib/providers/__tests__/pfm-facebook-dual-writer.test.ts` · `lib/providers/__tests__/normalize-facebook-post-id.test.ts`
- Migrations are **hand-written SQL, WRITTEN NOT APPLIED** (no DB is reachable from a worktree) — see `prisma/migrations/README.md` and `prisma/migrations/20260808160000_user_hidden_member_blocks/migration.sql` for the exact house style including the trailing `-- WRITTEN, NOT APPLIED` note.
- **Never run `prisma format`** for a small edit — it reflows 8.4k lines and destroys review.

---

## 2. THE DESIGN

### 2.1 ★ THE BIGGEST OPEN QUESTION: ownership of a pasted profile url

There is no OAuth here and there never will be. Meta grants **no** read scope for a personal profile's own post insights; `resolveDirectProviderFor` (`lib/providers/registry.ts:26`) has no FACEBOOK branch at all — it throws. So the creator declares the profile by **pasting its URL**, and the only real question is what stops Alice pasting Bob's profile and pulling Bob's metrics into her Ripple account.

**Recommended: a post-token challenge.** On claim we mint `ripple-verify-<8 lowercase base32 chars>` and show it. The creator posts that string publicly on the profile (or edits it into an existing public post) and clicks **Verify**. We run **one** actor pass over the profile and look for the token in any item's `text`.

*Why the post and not the bio:* the fixture proves `text` comes back on every item. **No bio/intro field appears anywhere in the payload** — a bio check would need a *different* actor and a second vendor surface. Use what we already own.

- Cost: exactly **one extra actor run per verification attempt**, rate-limited 5/hour/user (mirroring the limiter already in `app/api/accounts/[id]/sync/route.ts`).
- Flow: creator posts → clicks Verify → we scrape → stamp `profileVerifiedAt`. Token TTL 24h, one active challenge per user+platform.
- They may delete the post afterwards. Fine — we need proof of control **once**.

**Honest statement of what this does and does not prove.** It proves *control of that profile at that instant*. It does not prove ownership forever, and it cannot: a creator who borrows a friend's phone for thirty seconds passes it. It is the standard "put this string on the thing" domain-verification pattern and it is the strongest check available without a Meta grant that does not exist. **What it does buy is the thing that matters: a stranger's profile cannot be silently attached, because a stranger will not post our token.**

**The fallback, and when it is NOT acceptable.** Honour system + a hard duplicate block: store the claim, add a partial unique index so the same canonical profile identity cannot be held by two live accounts, and tell the creator plainly *"We can't verify this profile belongs to you. Claiming someone else's profile is a ban."* **This is acceptable only if §5.Q1 answers "profile posts never earn money."** If profile posts pay, an unverified claim is a way to **get paid for a stranger's views**, and the token challenge becomes mandatory. That coupling is the single most important sentence in this document.

**Refuse these, do not plan around them:**
- ✗ **Asking for the creator's FB password or session cookies to "verify".** The repo already has `ConnectedAccount.browserCookies` and a shelved engagement bot; `WARMUP_FEATURE_ENABLED` is off precisely because *"the headless-browser engagement bot … is the highest account-ban-risk surface in the product"* (`lib/feature-flags.ts`). Do not resurrect that surface for a verification nicety.
- ✗ **Forwarding the pasted string to the actor unvalidated.** `startUrls` is an outbound-fetch sink. Parse to a canonical `{kind, value}` at the API boundary and **rebuild** the url from parts. Never pass user text through.
- ✗ **Reusing `provider:"POST_FOR_ME"` for the profile row** (F11).

### 2.2 The data model — two independent, fail-closed barriers

One new column set, one new provider literal. Both default to today's behaviour.

```prisma
model ConnectedAccount {
  …
  // "PUBLISH" (default, every existing row) | "METRICS_ONLY".
  // METRICS_ONLY = a pasted, scrape-only identity (today: a Facebook personal
  // profile). It has NO provider credential and NO publish route: Meta offers
  // no posting API for a personal profile at all. Every publish choke point
  // asserts isPublishableAccount() before it can create a PostTarget or call
  // publishForAccount — see lib/accounts/connection-mode.ts.
  connectionMode String @default("PUBLISH")

  // Canonical claimed identity, e.g. "fb:profile:100012345678901" or
  // "fb:profile:jane.doe.7". Null for every OAuth-connected row. Partial-unique
  // among live rows so one profile can never be claimed by two accounts.
  claimedProfileKey String?
  // Stamped when the post-token challenge succeeded. Null = unverified claim.
  profileVerifiedAt DateTime?
}
```
plus `provider = "APIFY_SCRAPE"` — a new *string value*, deliberately **NOT** added to the `ProviderName` union in `lib/providers/types.ts`.

**Why both barriers.** `connectionMode` is the readable, filterable barrier the UI and the eleven publish choke points check. `provider = "APIFY_SCRAPE"` is the last-resort barrier: being absent from `ProviderName`, it makes `castProviderName` (`lib/providers/index.ts:22`) **throw**, so anything that slips past the mode check still cannot post. Two independent fail-closed barriers is this repo's house style — cf. the reviewer `DIRECT_PROVIDERS` guard at `worker/index.ts:1069` sitting *on top of* `castProviderName`.

**Rejected alternatives:**
- ✗ `Platform.FACEBOOK_PROFILE` — a new enum member ripples through ~40 exhaustive switches (`lib/platform-display.ts`, chart colours, pay aggregation, matching) for zero benefit. The platform *is* Facebook; the *connection* is what differs.
- ✗ `metricsOnly Boolean` — cannot grow a third mode. A string matches `markedIrrelevantBy` / `overrideSource` / `tiktokPrivacyLevel` precedent ("String (not enum) so a future value needs no migration").
- ✗ Overloading `disconnectedAt` / `needsReauthAt` — both are health signals; hijacking them corrupts the reconnect UX.

**Every publish choke point that must refuse a METRICS_ONLY row — this is the ownership list, WP-4 owns all of it:**

| # | File : line | What it does | Failure if unguarded |
|---|---|---|---|
| 1 | `app/api/posts/route.ts:202` | composer create — `accountIds` → `postTarget.create` at `:426` | metrics row becomes a live PostTarget |
| 2 | `app/api/posts/[id]/route.ts:2380` | retarget — `ownedAccounts` → `postTarget.createMany` at `:2666` | same, via edit |
| 3 | `lib/drive/target-seeds.ts::buildDriveTargetSeeds` | Drive seed builder — its `else` branch seeds **any** platform | every Drive drop targets the profile |
| 4 | `worker/index.ts:4532` | Drive watch — `postToAccounts` findMany feeding #3 | same |
| 5 | `lib/drive/recover-targetless-shells.ts:314` | recovery cron — re-seeds from `folder.postToAccountIds` | resurrects it after a fix |
| 6 | `worker/index.ts:5125` | VA-grid slot fill — `postTarget.createMany` from seeds | same |
| 7 | `app/api/campaigns/[id]/drive-watch/route.ts:173,319,611` | folder config — lets a user *save* the account into `postToAccountIds` | poisons #3–#6 at source |
| 8 | `worker/index.ts:1123` | the `publishForAccount` per-target loop | ★ **a real publish attempt** |
| 9 | `lib/posting/batch-publish.ts` claim loop + `applyBatchResult:199` | batched PFM cross-post | same |
| 10 | `lib/posts/retry-publish.ts:469` | manual retry-target | same |
| 11 | `app/api/accounts/[id]/route.ts` PATCH `campaignId` + `app/api/campaigns/[id]/accounts/route.ts` | campaign attach | F9 / §5.Q3 |

The right shape is **one tiny shared module**:
```ts
// lib/accounts/connection-mode.ts
export const CONNECTION_MODE_PUBLISH = "PUBLISH";
export const CONNECTION_MODE_METRICS_ONLY = "METRICS_ONLY";
export function isMetricsOnlyAccount(a: { connectionMode: string | null }): boolean;
export function isPublishableAccount(a: { connectionMode: string | null }): boolean;
/** Throws PublishRefusedError with a copy-ready message. */
export function assertPublishable(a: { id: string; username: string; connectionMode: string | null }): void;
```
called from all eleven, **plus a derived guard test** (WP-4) that greps the tree for `postTarget.create`/`createMany` and `publishForAccount(` on **comment-stripped** source and asserts every matching file imports this module. Derived from the tree, not a hardcoded list, so it cannot silently go stale — and comment-stripped because prose about publishing has outranked real code in this repo before.

### 2.3 The UI — Account vs Page is an explained choice **at the moment of connecting**

Today `AccountsContent.tsx` has one "Facebook" dropdown item wired straight to `/api/oauth/facebook`. It becomes a **two-option chooser**, rendered the instant the creator picks Facebook:

```
Connect Facebook
┌──────────────────────────────────────────────────────────────┐
│  ○  Facebook Page                              Posts + views │
│     A Page you admin. Ripple can publish to it and read its  │
│     view counts. This is the normal choice.                  │
├──────────────────────────────────────────────────────────────┤
│  ○  Facebook Account (your personal profile)   Views only    │
│     Paste your profile link. Ripple reads view counts from   │
│     your public posts.                                       │
│     ⚠  Ripple CANNOT post to a personal profile — Facebook   │
│        offers no way to. You keep posting by hand.           │
└──────────────────────────────────────────────────────────────┘
```

Non-negotiables for whoever builds it:
- The **"Views only — Ripple cannot post here"** line lives **in the option itself**. Not a tooltip, not help text, not behind a "learn more".
- Choosing Account opens an inline paste + verify step. **Do not** route it through `/api/oauth/facebook` — that route is PFM-only and would silently connect a *Page*.
- A connected METRICS_ONLY row carries a persistent **"Views only"** badge on its account card (`AccountsContent.tsx` ~`:1058-1096`) and an **"Unverified"** badge until `profileVerifiedAt` is set.
- It is **absent from every publish picker, client-side as well as server-side.** Silently ignoring a checked box is worse than never offering it.

**The copy that says the opposite is corrected in the same change** (F12). New line, roughly:
> *"Posting to Facebook needs a **Page you admin**. You can also add your **personal profile for view metrics only** — Ripple reads its numbers but can't post to it."*

**I cannot verify any of this visually.** No `.env.local`, no dev server, no browser in this lane. §7 lists exactly what needs screenshots.

### 2.4 The scraper — a separate job, and a docblock correction that is not optional

Do **not** widen `collectAccountGroups()`. Two reasons: (a) it is post-driven, and a profile has no posts to start from (F1), so the shapes genuinely differ; (b) profile rows need their own cadence and budget (§4), and one job with two cadences is how a cost regression hides.

```
lib/apify/facebook-profile.ts          NEW, pure. Profile-url parse/canonicalize/rebuild;
                                       Apify item -> PlatformPost CREATE payload; token match.
worker/facebook-profile-discover.ts    NEW job. Selects METRICS_ONLY FACEBOOK accounts,
                                       one actor run each, CREATES/UPDATES PlatformPost rows.
worker/facebook-metrics-refresh.ts     Touched only to EXCLUDE METRICS_ONLY accounts, so the two
                                       jobs never double-bill the same account.
lib/apify/client.ts                    Behaviour UNCHANGED. Docblock corrected (WP-1).
lib/apify/facebook-posts.ts            Behaviour UNCHANGED. Docblock corrected + one rename (WP-1).
```
Both jobs meter through `meterUsage({provider:"apify", operation:"actor-run", unit:"run"})` with the owner's `userAttributionKey`, `occurredAt` captured **before** the provider call — the existing contract.

**Distinctness rule:** the two jobs are disjoint by `connectionMode`. WP-5 ships a test that runs both fixtures through both selectors and asserts the account sets do not intersect.

**★ The docblock correction (WP-1) is a first-class deliverable, not tidying.** The repo currently asserts, in four places, that this actor takes **Page** urls — with a citation ("verified against the live actor build + a live probe run on 2026-07-17") that makes it read like a proven limitation rather than the scope of one probe. That claim is now **incomplete, not wrong**, and a stale comment asserting a limitation that does not exist is precisely how the next person deletes this feature by accident. This repo has been bitten by comment-vs-code drift four times. Fix it at the source, in the same release, before any profile code depends on it.

### 2.5 Rollout order

```
WP-1  docblock correction + rename (comments only)      -> merge     ← do this first, it's free
WP-2  schema (default-preserving, no backfill)          -> merge
WP-3  claim + verify API                                -> merge
WP-4  publish refusal + derived guard                   -> merge     ← MUST land BEFORE WP-5
WP-5  discovery job                                     -> merge
WP-6  UI chooser + copy correction                      -> merge
WP-7  cadence, budget cap, admin visibility             -> merge
      ── then ──
      enable for ONE pilot creator for a week; watch Apify spend, the itemsSkippedNoId counter,
      and the pay-cycle preview; record the first real profile item as the fixture
      enable generally
```

**WP-4 before WP-5 is not negotiable.** WP-5 is what puts rows in the database that *look* publishable. The refusal must already be in production when they arrive.

**On the feature flag.** `FACEBOOK_PROFILE_METRICS_ENABLED` (default off) is here for **staged rollout and cost control** — one pilot creator, one week, one invoice — not as a hedge against the actor. It is the same discipline `APIFY_TOKEN` already gives the existing job (`worker/facebook-metrics-refresh.ts` self-skips with a warning when unset). Flip it on for the pilot as soon as WP-6 merges.

---

## 3. WORK PACKAGES (ordered; one agent each, disjoint file ownership)

> Ownership map: no two packages list the same file. Where a later package must touch an earlier one's file, it is called out and the packages must be **sequenced, not parallelised**.
> The gate for every package is the full bare run from inside the worktree:
> `NODE_OPTIONS=--max-old-space-size=5120 npx tsc --noEmit` and
> `NODE_OPTIONS="--no-experimental-webstorage --max-old-space-size=5120" npx vitest run`.

---

### WP-1 · Correct the PAGE-only docblocks ★ do this first, it is comments + one rename
**Owns:**
- `lib/apify/facebook-posts.ts` (comments; plus rename `buildFacebookPageUrl` → `buildFacebookCrawlUrl`)
- `lib/apify/client.ts` (comments; plus rename the `pageUrls` parameter → `startUrls`)
- `worker/facebook-metrics-refresh.ts` (comments only in this WP; the `AccountGroup.pageUrl` field → `crawlUrl`)
- `worker/index.ts` (the cron comment block at `:3543-3549` only)
- `lib/apify/__tests__/facebook-posts.test.ts` (rename call sites only)

**Exact sites to correct** (all read from the tree):

| File : line | Current text | Correction |
|---|---|---|
| `lib/apify/facebook-posts.ts:12-15` | *"the actor accepts Facebook PAGE urls (`startUrls`) …"* | accepts Facebook **Page OR personal-profile** urls; keep the 2026-07-17 probe citation but scope it honestly: *"the recorded probe was a PAGE run; profile support is owner-confirmed 2026-08-09, see tmp/plans/fb-account-metrics-PLAN.md §0"* |
| `lib/apify/facebook-posts.ts:23` | ``` `startUrls` = FB PAGE urls ``` | ``` `startUrls` = FB Page **or profile** urls ``` |
| `lib/apify/facebook-posts.ts:42` | *"The page url we submitted"* | *"The start url we submitted"* |
| `lib/apify/facebook-posts.ts:112-115` | *"Build a Facebook PAGE url the actor can crawl"* | *"Build a crawlable Facebook url (Page **or** profile)"*; note `platformUserId` is the Page id for PFM rows and the numeric profile id for claimed rows |
| `lib/apify/client.ts:36` | *"against a batch of FB PAGE urls"* | *"against a batch of FB Page **or profile** urls"* |
| `lib/apify/client.ts:19` | *"per page url"* | *"per start url"* |
| `worker/facebook-metrics-refresh.ts:6,40,89,136` | *"crawls each account's FB Page"*, *"per page"*, *"crawlable FB Page url"*, *"no usable FB Page identifier"* | *Page* → *Page/profile* where the statement is about the actor; **keep** "Page" where the sentence is genuinely about today's PFM Page fleet, and say which |
| `worker/index.ts:3549` | *"ONE serial actor run per page"* | *"ONE serial actor run per account"* |

**The rename.** `buildFacebookPageUrl` has exactly **three** non-test references (definition at `lib/apify/facebook-posts.ts:118`; import + call at `worker/facebook-metrics-refresh.ts:25,133`) plus one test file. Renaming to `buildFacebookCrawlUrl` is cheap and kills the drift at its source — a function whose *name* asserts "Page" will re-mislead the next reader no matter what the comment says. **Do the rename.** No back-compat alias: dead aliases are their own kind of lie.

**Could break:** nothing at runtime — comments plus a rename `tsc` fully verifies. The one real risk is scope creep; this WP must contain **zero** behaviour change, and its diff should be reviewable as such.
**Proven by:** `tsc --noEmit` (rename completeness) + the full suite unchanged (`lib/apify/__tests__/facebook-posts.test.ts` updated for the new name, assertions untouched).

---

### WP-2 · Schema: `connectionMode`, `claimedProfileKey`, `profileVerifiedAt`
**Owns:**
- `prisma/schema.prisma` (ConnectedAccount block only)
- `prisma/migrations/<ts>_connected_account_connection_mode/migration.sql` (new)
- `lib/accounts/connection-mode.ts` (new)
- `lib/accounts/__tests__/connection-mode.test.ts` (new)

**Changes:** the three columns from §2.2 plus the predicate module. Hand-written SQL in house style, ending with the `-- WRITTEN, NOT APPLIED (no database is reachable from this worktree)` note, and including the partial unique index Prisma cannot express:
```sql
ALTER TABLE "ConnectedAccount"
  ADD COLUMN "connectionMode" TEXT NOT NULL DEFAULT 'PUBLISH',
  ADD COLUMN "claimedProfileKey" TEXT,
  ADD COLUMN "profileVerifiedAt" TIMESTAMP(3);
CREATE UNIQUE INDEX "ConnectedAccount_claimedProfileKey_live_key"
  ON "ConnectedAccount" ("claimedProfileKey")
  WHERE "claimedProfileKey" IS NOT NULL AND "disconnectedAt" IS NULL;
```
**Could break:** nothing at runtime — the default reproduces today's behaviour on all 49 live rows, no backfill. Real risks: (a) **`prisma format`** — DO NOT RUN IT; add fields by hand with matching alignment; (b) forgetting to declare the partial index as raw SQL means `prisma migrate diff --from-migrations` shows drift — follow `prisma/migrations/README.md` §3, which lists seven existing partial uniques as precedent.
**Proven by:** unit tests on the predicates, including the fail-closed direction: `isPublishableAccount` is **true only for `"PUBLISH"` or `null`** (legacy/NULL still publishes) and **false for any other value**, so an unknown *future* mode fails closed. Plus `npx prisma validate`.

---

### WP-3 · Claim + verify API (the ownership check)
**Owns:**
- `app/api/accounts/facebook-profile/claim/route.ts` (new)
- `app/api/accounts/facebook-profile/verify/route.ts` (new)
- `lib/apify/facebook-profile.ts` (new — pure url parse/canonicalize/rebuild + token match)
- `lib/apify/__tests__/facebook-profile.test.ts` (new)
- `app/api/accounts/facebook-profile/__tests__/*.test.ts` (new)
- `lib/feature-flags.ts` (append `FACEBOOK_PROFILE_METRICS_ENABLED` only)

**Changes.** `POST /claim` takes a pasted url, parses it to `{kind:"id"|"handle", value}`, canonicalizes to `claimedProfileKey`, mints the challenge token, and creates the row: `connectionMode:"METRICS_ONLY"`, `provider:"APIFY_SCRAPE"`, `platform:"FACEBOOK"`, `platformUserId:<numeric id or handle>`, `username:<handle or id>`, `accessToken: encrypt("scrape:"+key)`, `tokenExpiresAt:null`, `campaignId:null`, `profileVerifiedAt:null`, `disconnectedAt:null`. `POST /verify` runs **one** actor pass and stamps `profileVerifiedAt` on a token hit.

Parser must handle at minimum: `facebook.com/<handle>`, `facebook.com/profile.php?id=<n>` (**extract `<n>` — F4**), `facebook.com/people/<slug>/<n>`, `m.`/`web.`/`www.`/no-scheme, trailing slash, tracking junk (`?mibextid=…`); and **reject** `/pages/`, `/groups/`, `/events/`, `/share/`, non-facebook hosts, and anything containing a space. Rebuild the crawl url from parts.

**Could break:** (a) `@@unique([userId, platform, platformUserId])` collision when the creator's *Page* row already holds the same `platformUserId` — return a clear 409, **never upsert over it**; (b) unmetered cost — `/verify` **must** call `meterUsage` and be rate-limited 5/hr/user; (c) SSRF via unvalidated `startUrls`.
**Proven by:** table-driven parser tests over ~25 url shapes incl. every rejection; route tests with a mocked actor asserting (1) an unverified row never gets `profileVerifiedAt`, (2) a duplicate `claimedProfileKey` on a live row is refused, (3) `meterUsage` fires exactly once per verify attempt, (4) the whole surface 404s with the flag off.

---

### WP-4 · Publish refusal at all eleven choke points + a derived guard ★ ships before WP-5
**Owns:**
- `app/api/posts/route.ts` · `app/api/posts/[id]/route.ts`
- `lib/drive/target-seeds.ts` · `lib/drive/recover-targetless-shells.ts`
- `app/api/campaigns/[id]/drive-watch/route.ts`
- `worker/index.ts` (three regions: the `:1069` guard block, `:4532`, `:5125`)
- `lib/posting/batch-publish.ts` · `lib/posts/retry-publish.ts`
- `app/api/accounts/[id]/route.ts` · `app/api/campaigns/[id]/accounts/route.ts`
- the six F8 sync call sites — `worker/refresh-orchestrator-tick.ts`, `app/api/accounts/[id]/sync/route.ts`, `app/api/dashboard/route.ts`, `app/api/campaigns/[id]/refresh-views/route.ts`, `app/api/brand/pay-cycles/[id]/refresh-views/route.ts`, `lib/brand-roster-sync.ts` (**skip, don't throw**)
- `__tests__/lib/metrics-only-publish-refusal.test.ts` (new, derived guard)

**Changes.** Every selection site filters metrics-only rows out in its `where`. Every publish site calls `assertPublishable()`. `worker/index.ts:1069`'s existing `DIRECT_PROVIDERS` reviewer guard is the exact template: set the target `FAILED` with a copy-ready operator message and `continue`. The six sync call sites return/`continue` early rather than letting `castProviderName` throw (F8).

**The derived guard — this package's real deliverable:**
```
files := grep(tree, /postTarget\.create(Many)?\(|publishForAccount\(/)   on COMMENT-STRIPPED source
for f in files: assert f imports "@/lib/accounts/connection-mode"
assert files.length >= 9      // tripwire: if the derived set shrinks, the derivation broke
```
The `>= 9` floor is what stops this degenerating into a guard that cannot fail. Use `__tests__/design/strip-comments.ts` — a doc comment mentioning `publishForAccount` must neither satisfy nor trip it.

**Could break:** ★ **a `where` typo that excludes NORMAL accounts is the highest-severity failure in this plan** — it would silently stop everyone publishing. Mitigate by filtering `{ connectionMode: { not: "METRICS_ONLY" } }` rather than `{ connectionMode: "PUBLISH" }`, so any legacy/NULL row still publishes. Secondary: `worker/index.ts` is 5,000+ lines — coordinate with any concurrent worker lane.
**Proven by:** the derived guard; a unit test per choke point (metrics row in → zero targets created / target FAILED / publish never called); **and an inversion test at each of the eleven proving a normal PUBLISH row still creates targets.**

---

### WP-5 · Profile discovery job
**Owns:**
- `worker/facebook-profile-discover.ts` (new)
- `worker/__tests__/facebook-profile-discover.test.ts` (new)
- `lib/apify/__tests__/fixtures/facebook-profile-scraper.sample.json` (new — **SYNTHETIC** at first, per §0)
- `worker/facebook-metrics-refresh.ts` (**one line**: exclude METRICS_ONLY in the existing `connectedAccount` where-clause)
- `worker/index.ts` (**one region**: the new `cron.schedule` beside `:3551`)

**Changes.** Select live `FACEBOOK` + `METRICS_ONLY` + `profileVerifiedAt != null` + campaign-attached accounts whose last discovery is older than the cadence. One actor run each (`buildFacebookCrawlUrl` already works — F4). Per item: `apifyItemCandidateIds` → **skip if empty, and increment an `itemsSkippedNoId` counter (F3)** → `platformPost.upsert` on `@@unique([connectedAccountId, platformPostId])`; CREATE branch sets the money columns per §5.Q1's answer; UPDATE branch reuses `buildFacebookMetricsUpdate`'s existing no-overwrite guard.

**Could break — in descending severity:**
1. ★ **Minting payable rows** (F6). Whatever Q1 decides, the CREATE branch sets it **explicitly and visibly**, with a test asserting the exact values of `excludeFromEarnings` and `paymentPerVideoSnapshot`. Never implicit.
2. **Dual-writer clobbering.** These columns already have two writers (PFM feed sync + the Apify refresh job — see `lib/providers/__tests__/pfm-facebook-dual-writer.test.ts`). This is a **third**. Reuse the positive-only guard on the UPDATE branch, never write a bare `0`, and stamp `viewsSyncedAt` only when a view count was actually pulled.
3. **Expiring thumbnails.** `media[0].thumbnail` is an fbcdn url with an `oe=` expiry. `PlatformPost.thumbnailMirroredAt` + `lib/inspiration/thumbnail-mirror.ts` exist for exactly this. Either mirror, or accept blank tiles and say so in the PR.
4. **Backfill flood.** A profile with 300 old videos mints 300 rows on the first run — and, if they are payable, 300 payable videos dated before the campaign existed. Cap the first pass with `onlyPostsNewerThan` (already supported by `lib/apify/client.ts`): recommend the campaign start date, or 30 days, whichever is later.
5. **Cost** — WP-7.

**Proven by:** the synthetic fixture driven through the real mapper; a disjointness test vs. the Page job (§2.4); a dual-writer test (a sparse profile item must not clobber a real PFM-written value); a first-run cap test; explicit assertions on the money columns; a test that a `pfbid`-only item is skipped **and counted**.
**Exit criterion:** the first real profile item pulled in production replaces the synthetic fixture, and its header comment stops saying SYNTHETIC.

---

### WP-6 · UI: the Account-vs-Page chooser and the copy correction
**Owns:**
- `components/accounts/AccountsContent.tsx`
- `components/accounts/FacebookConnectChoice.tsx` (new) · `components/accounts/FacebookProfileClaimForm.tsx` (new)
- `app/campaigns/[id]/page.tsx` (the FB card region + the `:1008` toast copy only)
- `components/campaigns/wizard/JoinStepConnect.tsx` (the `:126` copy only)
- `app/api/accounts/route.ts` · `app/api/campaigns/route.ts` · `app/api/campaigns/[id]/route.ts` (add `connectionMode` + `profileVerifiedAt` to the response projections)
- `components/posts/composer/NewVideoComposer.tsx` (`availableAccounts` memo, `:219`)
- `components/posts/PlannerSlideout.tsx` (`validAccounts`, `:928`)
- `components/posts/DriveAutoPostSettings.tsx` (`:405` filter)
- `__tests__/components/AccountsFacebookConnect.component.test.tsx` (**EXTEND, never delete**)
- `__tests__/components/FacebookProfileClaim.component.test.tsx` (new)

**Changes.** §2.3. **One shared chooser serves both brand-side and community-side creators** because `AccountsContent` is already the single surface (F12) — no fork, no extraction. The three API projections must carry `connectionMode`, or the client filters silently no-op.

**Could break:** ★ `__tests__/components/AccountsFacebookConnect.component.test.tsx` currently locks *"Selecting it goes through the SAME warmed-up-account warning gate … and confirming opens the OAuth flow at /api/oauth/facebook."* A chooser **invalidates that assertion.** Per the house rail, **INVERT/EXTEND it, never delete it**: assert **Page** still reaches `/api/oauth/facebook` through the same warning gate, and add a sibling case for **Account** reaching the claim form and *never* touching `/api/oauth/facebook`. Also: the three API projections sit on the **forbidden-response-fields** path — add only the two new fields, never widen to a bare `include` (see the standing comment at `app/api/campaigns/route.ts:230`).
**Proven by:** component tests for both branches; a test that a METRICS_ONLY account is absent from the composer picker **and** `PlannerSlideout`'s `validAccounts` **and** `DriveAutoPostSettings`; a copy test asserting "won't work" no longer appears next to "personal profile" anywhere under `app/campaigns/`.

---

### WP-7 · Cadence, budget cap, admin visibility
**Owns:**
- `worker/facebook-profile-discover.ts` (cadence constants — **after WP-5 merges; sequence, do not parallelise**)
- `lib/usage/cost-model.ts` (the apify entry's `source` + a real figure once known)
- `app/admin/components/costs/*` (surface Apify run counts split by job)
- `worker/index.ts` (cron line only)

**Changes.** §4's cadence plus a hard per-run account cap. **Could break:** a cap set too low silently starves the tail of the fleet — log `accountsRemaining` loudly, exactly as `worker/refresh-orchestrator-tick.ts:380` already does for its truncation case. **Proven by:** a cadence unit test and a cap test asserting the remaining-count is logged.

---

## 4. COST

**Correcting the brief (F5):** the existing job is **6-hourly** (`0 */6 * * *`), not 55-minute. 55 minutes is the cron *lock TTL*.

**Per-account shape:** the unit is **one actor run per account per pass**, pulling up to `RESULTS_LIMIT_PER_PAGE = 50` posts. It is one-run-per-account *by design* (`resultsLimit` is a per-RUN budget; batching starved every url after the first). So cost is **linear in accounts × passes/day**, and each run's own cost scales with how many posts come back.

| | runs/day | runs/month |
|---|---|---|
| Today: 49 Pages × 4 passes | 196 | ~5,900 |
| +20 profiles at the same 6h cadence | 276 | ~8,300 (**+41%**) |
| +20 profiles at a **24h** cadence | 216 | ~6,500 (**+10%**) |

**The repo cannot price a run.** `lib/usage/cost-model.ts:249` is a self-declared placeholder (`centsPerUnit = 1/1`, *"Apify compute-unit billing has no fixed per-run price"*). **Do not cite the admin cost dashboard's Apify line in a budget decision — it is fiction.** The only real datum is the owner's: 49 accounts on the current cadence exhausted a $5/month tier, which means the *existing* fleet is already at or over budget and this feature adds to the same vendor bill.

**Recommendation:**
1. ★ **Profile discovery runs DAILY (`0 3 * * *`), not 6-hourly.** A creator posting to their personal profile is not posting four times a day, and profile numbers need not be fresher than a pay cycle. Biggest lever, near-zero product cost.
2. **Hard cap per pass** — start at 25 accounts/run, logging `accountsRemaining` on truncation exactly as the refresh orchestrator already does. Cost becomes bounded rather than fleet-proportional.
3. **`onlyPostsNewerThan` on every steady-state run** (already supported by `lib/apify/client.ts`) — smaller datasets, cheaper compute units.
4. **Put a real number in `cost-model.ts` before going wide.** Take it from one month of the actual Apify invoice ÷ metered run count. Shipping a second job onto a vendor line we cannot price is exactly how the $5 tier got exhausted the first time.
5. **Consider stretching the existing Page job to 12-hourly at the same time.** PFM's hourly feed sync already writes FB views (`lib/providers/post-for-me.ts` `normalizeMetrics` → `viewCount: m.video_views ?? m.media_views ?? 0`); the Apify path is explicitly a *supplement*. Halving the dominant cost line pays for this whole feature. **Owner's call — §5.Q5. I am not authorising it unilaterally.**

---

## 5. OWNER DECISIONS (not engineering choices)

**Q1 ★ — Do scraped personal-profile posts EARN MONEY?**
F6 proves they will *by default*: `lib/pay-cycle-service.ts` sweeps every PlatformPost under a brand's campaigns with no origin filter, and the rate is snapshotted at CREATE time.
- **(a) Yes, they pay like any other video.** Then §2.1's token challenge is **mandatory** — an unverified claim becomes a way to get paid for a stranger's views — and WP-5's first-run cap becomes a money control, not just a cost control.
- **(b) No — mint with `excludeFromEarnings: true`.** Metrics appear in dashboards and the creator's own stats; they never enter a pay cycle.
- **(c) Brand opts in per campaign.** More surface, more UI, later.
**Recommendation: (b) for v1.** It is what the ask says verbatim ("VIEW METRICS ONLY"), it keeps the feature genuinely read-only, and it turns Q2 from a money question into a data-quality one. If the real goal is "pay creators for personal-profile posts", say so — that is a **larger, different** feature and this plan's risk profile changes completely.

**Q2 ★ — Verification: token challenge, or honour system + duplicate block?**
If Q1 = (a), the token challenge is **not optional**. If Q1 = (b), the honour system is defensible: the worst case is a creator inflating their own vanity stats at the cost of one actor run a day. **This is now the biggest open question in the plan.**

**Q3 — May one campaign hold BOTH a Facebook Page and a Facebook profile?**
Today it cannot (F9: two 409 sites). Options: (i) leave the rule and make the creator choose; (ii) relax to "one **PUBLISH** account per platform per campaign" so a METRICS_ONLY row can coexist. **Recommend (ii)** — a two-line `where` change in two files, and "I post to my Page *and* my profile" is the obvious real-world case. Note it also relaxes the rule for any future metrics-only platform.

**Q4 — What happens when a profile goes friends-only, or the owner deletes the verification post?**
Scrape returns nothing → no rows → the account looks broken with no explanation. Proposal: after N consecutive empty runs, stamp `needsReauthAt` (reusing the existing reconnect-surfacing mechanism) and show *"We can't read this profile any more — is it still public?"* Needs a call on N and on whether it emails.

**Q5 — Should the Page job drop to 12-hourly?** (§4.5.) Halves the dominant Apify line; makes FB Page views up to 12h stale between PFM's hourly syncs.

**Q6 — Do we honour a profile claim from a creator with NO campaign?**
`campaignId` is nullable and WP-5 selects campaign-attached accounts. An unattached profile would be scraped for nothing. Recommend: allow the claim, **do not run discovery** until it is attached, and say so in the UI.

---

## 6. THINGS I BELIEVE ARE BAD IDEAS (stated plainly, not planned around)

1. **Widening `buildFacebookCrawlUrl`/`collectAccountGroups` to "just handle profiles too."** Looks like a two-line change; it is a trap. It silently enrols profile rows into the Page job's 6-hourly cadence and cost line, and it still would not work, because F1 means that job never sees an account with no posts. Two jobs.
2. **Adding `FACEBOOK_PROFILE` to the `Platform` enum.** ~40 exhaustive switches, chart colours, pay aggregation, matching, display helpers. The platform is Facebook; the *connection* differs.
3. **Cookie- or password-based "verification".** §2.1. `WARMUP_FEATURE_ENABLED` is off for exactly this reason.
4. **Shipping WP-5 before WP-4.** Rows that look publishable must never exist in production before the refusal does.
5. **Leaving the PAGE-only docblocks in place "because they're just comments."** They carry a probe citation that reads as proof of a limitation that does not exist. This repo has been bitten by comment-vs-code drift four times; WP-1 is cheap and it is the difference between the next engineer extending this feature and deleting it.
6. **Letting `excludeFromEarnings` be decided implicitly by whichever `create` block someone copy-pastes.** Q1 must be answered in writing and asserted in a test.
7. **"Fixing" F3 by teaching `extractFacebookPostId` to accept `pfbid` slugs.** Tempting and wrong: `pfbid` slugs are **per-viewer and non-stable** — the same post yields different slugs to different sessions. Keying `platformPostId` on one would mint duplicate PlatformPost rows on every scrape (and, under Q1=(a), pay for them twice). If the production counter shows profile *videos* arriving with only `pfbid` ids, key on **`feedbackId`** (stable, base64 `feedback:<numeric>`) and say so loudly. Do **not** widen the numeric extractor.
8. **Calling this "view metrics only" internally while it mints payable rows.** If Q1 = (a), rename the feature. The name is doing load-bearing safety work right now and it would be lying.

---

## 7. WHAT NEEDS HUMAN VERIFICATION (I could not check any of this)

**Visual — needs screenshots, no exceptions. I have no env, no dev server, no browser; I have not "seen" anything.**
- The connect chooser at `/posts/create?accounts=1`, light **and** dark (the repo is themed via `text-themed*` / `surface-*`).
- The same chooser inside `CreatorToolsHub` (community-side creators), proving the shared component renders identically on both sides.
- A connected METRICS_ONLY card with its **"Views only"** and **"Unverified"** badges.
- The corrected copy on `/campaigns/[id]` where "won't work" used to be.
- The composer account picker **with** a METRICS_ONLY account present, proving it is absent.
- Mobile width — `app/campaigns/[id]/page.tsx`'s FB card is a narrow column.

**Behavioural — needs a real environment:**
- The exact **id shape** a real profile item carries (F3) — drives whether `postId`/`url` or `feedbackId` is the matching key. Measured by WP-5's `itemsSkippedNoId` counter in pilot week, not guessed.
- That `meterUsage` books the verify + discover runs against the right owner.
- That WP-2's hand-written migration applies cleanly (no DB is reachable from a worktree; the SQL is written, not applied).
- Real Apify spend for the pilot creator over one week, against the invoice, before going wide.

---

## 8. ONE-PAGE SUMMARY FOR THE OWNER

- **Taking your word that the actor scrapes profiles**, and building it as a working capability. Recorded once in §0 for the next reader, with no hedging after that. The repo's own comments currently claim this actor is **Page-only**, citing a probe — that claim was just the scope of one Page test, and **WP-1 corrects it in four places first**, because a stale comment asserting a limitation that doesn't exist is how someone deletes this feature by accident.
- **The hard part is not the scraper.** Our Apify job only refreshes posts we *already know about*, and a personal profile has none — so this needs a **new discovery job that CREATES post rows**. And creating post rows on a campaign account is **creating money** unless we say otherwise (§5.Q1). I recommend **"metrics only, never paid"** for v1 — exactly what you asked for in words.
- **The real open question is ownership.** A pasted profile URL, on its own, lets one creator attach someone else's profile. The strongest check available without a Meta grant (which does not exist) is: **make them post a code, then scrape for it.** It proves control once, not ownership forever — that is the honest limit. **If profile posts earn money, that check is mandatory; if they never earn, we can skip it.** That coupling is the decision I need from you.
- **Cost:** your Page job is **6-hourly** (not 55-minute — 55 min is the lock), ~5,900 actor runs/month for 49 accounts, and our own cost model admits it has **no idea** what a run costs. Run profile discovery **daily**, cap it at 25 accounts/pass, and get one real invoice number before going wide. Halving the Page job to 12-hourly would more than pay for this feature — your call.
- **And yes** — the app currently tells creators a personal profile *"won't work"*, in three places. Fixed in the same change.
