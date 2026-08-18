# Boosted account linking — implementation plan

Produced 2026-08-15 by a read-only design pass, grounded at `f6e7938b`. Nothing was built.
This is the plan for the owner's final shape: **the rail belongs to the campaign, boosted accounts
are admin-set handles, Ripple never stores credentials, analytics come from the partner's API.**

> ⚠️ Three premises the design was given turned out to be **stale**. Correcting them is most of the
> win — much of this feature already exists.

---

## 0. What already exists — DO NOT REBUILD

| Assumed missing | Actually present at `f6e7938b` |
|---|---|
| No admin route for attaching accounts | `app/api/admin/campaigns/[id]/connected-accounts/route.ts` — GET/POST/DELETE, `requireAdmin`, Serializable tx |
| — | `app/admin/components/AdminBoostedAccountsTab.tsx`, registered at `app/admin/page.tsx:722` as "Boosted Accounts" |
| — | `lib/connected-account/admin-connect.ts`, `admin-connect-policy.ts` (`campaignConnectMode`), `campaign-bind-guard.ts` |
| — | `AdminAccountConnection` model (`prisma/schema.prisma:1452`) + a boosted picker with a `needsAttach` flag |

**The only genuinely missing piece:** `adminConnectAccountToCampaign` can bind only an account that
**already exists**. Its own docblock admits it — *"the creator connected it, or an operator did out
of band"* — and there is no out-of-band path. **That gap is the whole feature.**

**Credential line:** the login handover happens on the partner call, out of band. Ripple stores the
**handle** and nothing else. This plan adds no credential field, no "share login" form, no secrets
store.

---

## 1. Data model — ZERO new columns, ZERO migrations

**A boosted account is a `ConnectedAccount` row with `accessToken: ""` and a synthetic
`platformUserId`.**

Three facts make this the codebase's own answer rather than an invention:
1. `accessToken: ""` is **already a shipped production state** —
   `app/api/auth/instagram-deauth/route.ts:59` writes exactly that.
2. Two readers already treat falsy as "no token" — `lib/instagram/profile.ts:149`,
   `app/api/accounts/[id]/tiktok-creator-info/route.ts:81`.
3. `scripts/rotate-encryption-key.ts` already skips zero-length values.

**Recommendation: do NOT make `accessToken` nullable.** `DROP NOT NULL` costs a migration (and the
drift guard needs `EXPECTED_TOTAL_MIGRATION_DIRS`, the 33-entry pending list and runbook §1 changed
together) **and** flips the Prisma type at ~15 read sites. `""` gets the identical predicate free.

**`platformUserId = "partner:" + handle.toLowerCase()`.** The unique key is
`@@unique([userId, platform, platformUserId])` and does **not** include `campaignId` — so two
campaign-scoped rows only coexist if their ids differ. Precedent: `lib/providers/pfm-reconcile.ts:476`
already synthesises ids and stores a fabricated token.

- **Do NOT call `recordFingerprintAndEnforce`** on the admin create path — it is keyed
  `(platform, platformUserId)` and a synthetic id would pollute the anti-trial-recycle table.
- **Accepted ceiling:** `claim-guard.ts` cannot see a partner handle colliding with the same handle
  OAuth-connected by a different user, because the ids differ. The admin is typing from a call.

**Rail = campaign.** `lib/connected-account/admin-connect-policy.ts#campaignConnectMode` already
encodes this and already fails closed on a missing column, an archived campaign, or a joined replica.
Reuse it; add no second notion of "boosted".

---

## 2. Every reader of `accessToken` — complete, not sampled

**A. Decrypts and calls a platform API → CRASHES** (`decrypt("")` throws *"decryption input must be
a non-empty string"*). All six sit **behind the §3 guard**, so all six become unreachable:
`lib/providers/meta-direct.ts:96,112` · `tiktok-direct.ts:79,97` · `youtube-direct.ts:65,86` ·
`lib/token-refresh.ts:269` · `app/api/dashboard/instagram-insights/route.ts:167` ·
`app/api/posts/[id]/insights/route.ts:147`

**B. Already falsy-safe:** `lib/instagram/profile.ts:149` · `tiktok-creator-info/route.ts:81` ·
`lib/platform-posts/thumbnail-heal.ts:79,145`

**C. Pass-through into B:** `lib/alerts/post-media.ts` · three thumbnail routes

**D. Writers only:** the three OAuth callbacks · `lib/token-refresh.ts:251,296,343` ·
`pfm-reconcile.ts:686,701` · `instagram-deauth/route.ts:59`

**E. Reads and discards:** `lib/posting/batch-publish.ts:311` (dead read) · `worker/index.ts:1088`

**F. ⛔ NEVER READS IT — the silent-failure vector.**
`lib/providers/post-for-me.ts` does not appear in the `accessToken` grep **at all**. PFM publishes
off `providerAccountId` + the PFM API key. A row with `accessToken: ""`, `provider:"POST_FOR_ME"`
and a non-null `providerAccountId` would **publish for real, successfully, with no token.** It
cannot arise from an admin-created row (`providerAccountId` is null and
`lib/posting/batch-publish.ts:381` refuses), but it must be guarded by a predicate, not by
coincidence.

**G. Ops:** `scripts/rotate-encryption-key.ts:235` safely skips, but its inline `// NOT NULL`
comment becomes a lie — fix it.

**Verdict: 6 crash sites all behind one seam, 1 silent-publish site, everything else already safe.**

---

## 3. The ONE guard

`lib/providers/index.ts#getProviderForAccount` is the seam — every publish and every sync routes
through it (`publishForAccount` from `lib/posts/retry-publish.ts:503` and `worker/index.ts:1254`;
`syncPostsForAccount` from six routes/workers). The file's docblock already states the contract:
*"No call site should hard-code a provider name."*

**Exactly one bypass, and the codebase already knows it.** `lib/providers/index.ts:52-57`:
*"one of exactly TWO edges that create a post on a real platform; the other is
`publishBatchPostForMe` — `publish-kill-switch.test.ts` fails if a third appears."*

So: **one predicate, asserted at the two edges an existing test proves are the complete set.**
- New `lib/connected-account/rails.ts` — pure `hasApiRail(account)` (`!!account.accessToken`) +
  a named `NoApiRailError`.
- `getProviderForAccount` throws it before `castProviderName`.
- One line in `lib/providers/post-for-me.ts:1235`, beside the existing
  `assertRealPublishAllowed("publishBatchPostForMe")`.

**Must verify during implementation:** that each of the six `syncPostsForAccount` callers catches
per-account and continues rather than failing the whole route. Two visibly do; **four are unverified.**

---

## 4. Rail = campaign

`resolvePublishDestination` currently needs `intent.premiumRail` **and** `campaignBoosted`. Drop the
per-post opt-in: `campaignBoosted ⇒ EXTERNAL_SHEET`.

**Two conditions must survive untouched — both are safety, not policy:**
- `if (!intent.willPublish || !intent.hasVideo) return "PUBLISH_QUEUE"` — planner shells and holds
  must not be swept-excluded.
- The `missingHandoffSheetEnvVars()` rollout gate. ⚠️ **Now dangerous in a new way:** today an
  unconfigured Sheet downgrades to the API rail; with a partner account that sends a token-less row
  into the publish queue. **Recommend REFUSING the schedule** when the campaign is boosted and the
  Sheet is unconfigured — an undeliverable boosted post should be visible at schedule time, not
  publish time. (Owner decision.)

**`ScheduledPost.premiumRail` — KEEP it as a stamp.** `boostedChangeFrozenFrom` reads it, so the
3-hour freeze is unaffected. Deriving it live from `Campaign.fulfilment` would **retroactively
unfreeze posts a partner is physically holding**. A stamp records what happened; a derivation
rewrites history. The column already exists.

**What becomes dead:**

| Path | Verdict |
|---|---|
| `components/posts/composer/PremiumRailControl.tsx` | delete |
| `components/posts/composer/use-premium-rail-gate.ts` | delete |
| `app/api/posts/premium-rail/route.ts` | delete |
| `lib/plan/premium-rail.ts` | delete |
| `lib/plan/premium-rail-gate.ts` | delete |
| `reconcilePremiumPostCharge` | **KEEP** — it has TWO callers and only `app/api/posts/[id]/route.ts:4380` is the rail switch. `:3360` is a different lifecycle event that was NOT investigated. Delete only the `:4380` call site. |

`StepFulfilment.tsx` / `FulfilmentChoice.tsx` are **not** dead — they become the primary rail choice.
Note `StepFulfilment`'s copy already promises *"you can switch it later"*, which now has account
consequences (§8).

---

## 5. Admin surface — extend, do not build a shell

`AdminBoostedAccountsTab.tsx` already has campaign picker → attach → audit trail, and renders
server-authored refusal strings verbatim. **One change:** the account dropdown gains a second mode,
*"Add a handle the partner manages"* — platform select + handle field + the existing note field.

New driver `adminAttachPartnerHandle` in `lib/connected-account/admin-connect.ts`, inside the **same**
Serializable transaction shape, reusing the same refusal enum:
1. re-read the campaign, refuse unless `campaignConnectMode === ADMIN_CONTROLLED`
2. upsert on `userId_platform_platformUserId` with `platformUserId:"partner:"+handle`,
   `accessToken:""`, `providerAccountId:null`, `username:handle`, `campaignId`
3. re-check the platform slot (`PLATFORM_SLOT_TAKEN`)
4. write the `AdminAccountConnection` attribution row in the same tx

**Wrong-handle defence — three layers:** the picker already shows `ownerLabel` (the creator's name)
while the admin types · **require a typed confirmation of the handle** (the only real synchronous
defence against a plausible typo) · the partner analytics job (§7) is the only automatic detector,
which is why its alert must name the **creator**, not just the handle.

`AdminAccountConnection.note` is where the operator records the call — **not credentials.**

---

## 6. Creator surface — read-only

⚠️ `accessToken` is in `CONNECTED_ACCOUNT_FORBIDDEN_SELECT_FIELDS` and select-shape sentinels
enforce it, so `partnerManaged` **cannot** be derived from it in a response route.

**Recommendation: set `provider: "PARTNER"` on handle-only rows.** It is a plain
`String @default("META_DIRECT")` column, **not an enum** — zero migration — and `castProviderName`
**already throws on an unknown value**, giving the §3 guard a free second layer. It is also the field
`app/api/accounts/route.ts` already selects and branches on.

Then `partnerManaged: a.provider === "PARTNER"`, added to the accounts projection in
`app/api/accounts/route.ts` and `app/api/campaigns/[id]/route.ts`. Keep `!accessToken` as the
**safety** predicate; use the provider marker for **display**.

`components/accounts/AccountsContent.tsx` already renders per-account chips and already gates
reconnect on provider — add a "Managed by the Ripple team" chip and suppress Reconnect/Disconnect.

**The empty state — where most creators are on day one:**
> *Your boosted accounts are set up by the Ripple team after your onboarding call. Nothing to do here yet.*

Not a connect button, not a spinner, **not "coming soon"** — `__tests__/design/no-coming-soon.test.ts`
exists because those keep reappearing.

The creator is already frozen out of changing these by
`campaign-bind-guard.ts#refuseAdminControlledCampaignWrite`, which covers all seven creator-reachable
`campaignId` writers with a source-scanning coverage test.

---

## 7. Partner analytics — contract and failure behaviour

**Structural precedent to copy: `worker/facebook-metrics-refresh.ts`.** It is already a PlatformPost
view-refresher fed by a **scraper**, not an account token: selects stale rows by `viewsSyncedAt`,
writes under a no-overwrite guard, snapshots, meters usage, and **skips with a warning when its env
var is unset** rather than crashing. Every property needed, already solved.

**New modules:** `lib/partner-analytics/config.ts` (`missingPartnerAnalyticsEnvVars()`, mirroring
`lib/sheets/handoff-config.ts`) · `lib/partner-analytics/client.ts` (shaped like
`lib/providers/pfm-request.ts` — timeout, circuit breaker, classified errors) ·
`worker/partner-analytics-refresh.ts` registered beside the writeback cron at `worker/index.ts:1883`.

**Contract:** out `{platform, handle}[]` → in `{handle, posts:[{url|id, views, likes, comments,
postedAt}]}`. Match back on `(connectedAccountId, platformPostId)` — the key `trackPublishedPost`
already upserts on.

| Failure | Behaviour |
|---|---|
| Unconfigured | log once, `skipped-no-token`, write nothing |
| 5xx / timeout | **write nothing**, leave stale, WARN, retry. **Never write 0.** |
| 429 | back off, no alert first time |
| 401/403 | **CONFIG fault** — CRITICAL, operator-fixable, never shown to a creator (see the `CONFIG` vs `GRANT` split in `lib/token-refresh.ts`, which exists because collapsing it once mass-emailed creators a useless remediation) |
| Handle unknown | **do not zero.** Count consecutive misses, then alert naming **handle + creator + campaign** |
| Fewer views than stored | keep the higher value |
| Partial batch | settle what resolved, leave the rest stale |

**Blocker to fix first:** `handoff-writeback.ts` parses the pasted permalink but persists only
`platformPostId` — **the URL string is discarded**, despite `PlatformPost.permalinkUrl` existing.
~4 lines to thread it through `trackPublishedPost`; it gives the partner job a stable join key and
the fallback scraper a free input.

**Free fallback worth knowing:** `lib/scrape/fetch-single-video.ts#fetchSingleVideo` already returns
view/like/comment counts from a bare URL with no credentials.

---

## 8. Fulfilment change — the migration question this design creates

`app/api/campaigns/[id]/boost/route.ts` currently touches **no** accounts.

- **NORMAL → BOOSTED:** detach the OAuth accounts (`campaignId: null`). They survive account-level —
  the schema's stated intent, and `lib/campaign-delete.ts` already does exactly this. The campaign
  then shows `needsAttach: true` in the admin picker, and **the admin queue IS the anti-half-linked
  mechanism.**
- **BOOSTED → NORMAL:** detach the partner rows and prompt an OAuth connect.

⚠️ **This reverses a deliberate existing decision** in
`app/api/admin/campaigns/[id]/connected-accounts/route.ts`: *"STALE ROWS ARE REPORTED, NEVER HIDDEN
AND NEVER AUTO-CLEARED."* That reasoning assumed the stale account **still worked**. A token-less row
cannot publish, so leaving it attached is strictly worse — the campaign looks linked and silently
produces nothing. **Scope the reversal to token-less rows only.**

**Owner decision:** block un-boost while boosted posts are inside the 3-hour freeze? **Recommend
yes** — one query, and it prevents pulling the rug from under a partner mid-post.

---

## 9. Units — disjoint ownership, ordered

| # | Unit | Size | Owns | Order |
|---|---|---|---|---|
| 1 | **Rail predicate + guard** | S | `lib/connected-account/rails.ts` (new), `lib/providers/index.ts`, `lib/providers/post-for-me.ts` (1 line), new test | **FIRST — non-negotiable** |
| 2 | Admin handle creation | M | `lib/connected-account/admin-connect.ts`, `app/api/admin/campaigns/[id]/connected-accounts/route.ts`, `AdminBoostedAccountsTab.tsx` | after 1 |
| 3 | Creator read-only surface | S | `app/api/accounts/route.ts`, `app/api/campaigns/[id]/route.ts` (projection only), `AccountsContent.tsx`, `AccountStatusIndicator.tsx` | after 1, ∥ 2 |
| 4 | Campaign rail + fulfilment transitions | M | `lib/scheduling/destination.ts`, `lib/plan/publish-routing.ts`, `lib/scheduling/hooks.ts`, `app/api/campaigns/[id]/boost/route.ts` | after 1, ∥ 2/3 |
| 5 | Partner analytics | M | `lib/partner-analytics/*` (new), `worker/partner-analytics-refresh.ts` (new), `worker/index.ts` (registration), `lib/alerts/registry.ts`, `track-published-post.ts` + `handoff-writeback.ts` permalink passthrough | ∥, verify after 2 |
| 6 | Dead-code removal | S | the five premium-rail files + the `:4380` call site | **LAST, after 4** |

Unit 1 first because every later unit can mint token-less rows and one reaching `post-for-me.ts`
publishes for real. Unit 6 last because Unit 4 is what makes those files dead.

**Migrations: ZERO.** No new deploy debt. The feature is dark until the owner applies
`20260809120000_v2_pricing_ladder` and `20260813120000_admin_account_connection` — both already in
the pending set, both already required by the shipped admin screen.

---

## 10. Risks, stated before they bite

1. **§2F is the real one.** `post-for-me.ts` never reads `accessToken`. **Unit 1 must land before
   anything can create a token-less row.**
2. The `missingHandoffSheetEnvVars` downgrade routes an undeliverable boosted post to the API rail
   on purpose; with partner accounts that becomes a token-less publish attempt.
3. **Four of the six `syncPostsForAccount` callers are unverified** for per-account error tolerance.
4. `scripts/rotate-encryption-key.ts:235`'s `// NOT NULL` comment becomes misleading — a wrong
   comment in the encryption-rotation tool is expensive later.
5. **`reconcilePremiumPostCharge`'s `:3360` caller was never determined. Do not delete the function.**
6. The wrong-handle typo has **no synchronous detector**; the analytics alert lags by N ticks.
7. `claim-guard.ts` cannot see a partner/OAuth handle collision. Accepted.

## Could not determine
- **The partner's scraping API shape** — auth, rate limits, batch size, pull vs push. §7 designs a
  config-gated seam that no-ops until it exists; **the contract is a guess and must be replaced.**
- Whether `app/api/posts/[id]/route.ts:3360`'s `reconcilePremiumPostCharge` call is rail-related.
- `docs/plans/admin-controlled-connect.md` is referenced by `prisma/schema.prisma:1450` and
  `admin-connect.ts` but **does not exist** — two docblocks point at a missing file.
