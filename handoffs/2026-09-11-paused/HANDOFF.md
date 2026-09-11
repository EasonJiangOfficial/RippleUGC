# PAUSED — for local Claude to pick up — 2026-09-11

Owner: *"pause everything and put it into the handoff for local claude to handle"*.

Branch `claude/charming-bardeen-k6bcei`, head `b682dd26e`, **pushed**.
Read `handoffs/2026-09-10-swello-and-v2-admin/HANDOFF.md` for the full session
history — this file is the DELTA since it, plus the one thing that changes
everything: **the Swello partner answered.**

---

## 0. STOP HERE FIRST — THE BRANCH TYPECHECK IS RED

`tsc --noEmit` exits **2** with **6 errors**. All are in test files from the
kill-switch lane; none are in shipped source. Fix these before anything else.

```
app/admin/components/__tests__/admin-settings-tab-wise-launch.test.tsx(42,3)
  TS2322  swelloEnabled: boolean | undefined not assignable to boolean
lib/swello/__tests__/status-degradation.test.ts(35,63)   TS2739
lib/swello/__tests__/status-degradation.test.ts(149,24)  TS2322
lib/swello/__tests__/status-degradation.test.ts(159,73)  TS2739
lib/swello/__tests__/status-degradation.test.ts(167,67)  TS2739
lib/swello/__tests__/status-sync-budget.test.ts(127,24)  TS2739
```

**Diagnosis, already done — do not re-derive it:**
1. **The wise-launch one**: `SiteSettingsData` now requires `swelloEnabled`, and
   that test's fixture predates the column. Add it to the fixture.
2. **The five `status-degradation` / `status-sync-budget` ones**: the kill switch
   made `clientFor` **async**, so its type is now
   `Promise<Pick<SwelloClient,"posts"> | null>`. Those tests assign a *synchronous*
   `{ posts: vi.fn() }` mock to it. Wrap the mocks in a resolved promise.

⚠️ `npx prisma generate` is REQUIRED after pulling — the new `swelloEnabled`
column will otherwise report as "does not exist" on `SiteSettings`. Three of an
earlier run's errors were exactly that and vanished after regenerating.

---

## 1. ⭐ THE PARTNER ANSWERED — AND SEVERAL ANSWERS CHANGE THE CODE

This resolves both blockers from the question document. **Swello's real
behaviour differs from what the code currently assumes in six places.**

### 1.1 THE LOCK IS **2 HOURS**, NOT 3 — and it covers cancels too
> *"posts lock 2 hours before their time, for both edits and cancels. The '3
> hours' came from the old sheet process; the API has only ever enforced 2.
> Inside 2 hours, PATCH and DELETE both return `423 locked` and change nothing."*

⚠️ **THIS TOUCHES AN OWNER RULING.** The owner ruled a **3-hour** lock
(`BOOSTED_CHANGE_FREEZE_MS`). That is not wrong — 3h is *stricter* than the
provider's 2h, so Ripple locks earlier than Swello does, which is safe. But the
owner should be told the provider only enforces 2, and asked whether Ripple's
own lock should stay at 3 or move to 2. **Do not silently change it.**
`lib/swello/dispatcher.ts` already uses `MIN_LEAD_MS = 2h`, which now has a
documented basis.

Also unresolved and now more pointed: the owner's ruling that **cancel stays
available inside the lock and still spends credits**. The provider returns
`423 locked` on DELETE inside 2h, so a Ripple-side cancel inside the window
cannot reach Swello. The credits ruling still works (we charge regardless), but
the post will still publish. **That needs an owner decision.**

### 1.2 Cancelled posts DO stay in the feed — BLOCKER RESOLVED
They remain in `GET /v1/posts?status=all` as `status: "cancelled"` (14 on our
feed today). `cancelled` is terminal through the API; no automation revives one.
**Cancel-and-recreate is implementable.** The double-post gate's core assumption
holds.

### 1.3 ⭐ THERE IS A PER-SUBMISSION LOOKUP — this simplifies a lot
```
GET /v1/schedule/{content_id}
```
Live, **no cache**. Returns every post under the submission with `status`,
`caption`, `scheduled_for`, `title`, `url`, `account_id` and a **`locked`** flag.
Unknown or not-ours returns `404 not_found`.

**This is the confirm-before-recreate tool, and it removes the bounded
page-scan readback entirely.** `client.findPostById` currently scans pages of
the feed because we believed no per-id lookup existed. It should become this
call. It also resolves the "no patched fields in the feed" blocker — `caption`
and `scheduled_for` ARE available here.

### 1.4 PATCH re-randomises the time by ±60 min ON EVERY CALL
Confirm against the `scheduled_for` **in the response**, never against what was
requested. Our readback logic currently treats a third value as INDETERMINATE —
correct while unknown, and now tightenable.

### 1.5 Always send `Idempotency-Key` — it is load-bearing
> *"client_reference alone doesn't stop duplicates, it's just for looking things up."*

The code treats the header as best-effort and `client_reference` as meaningful.
**Both assumptions are backwards.** This is a duplicate-send risk.

### 1.6 The video is downloaded during the schedule call
So the **1-hour signed URL is fine**. The media-expiry risk flagged in the
previous handoff is **closed** — no long-lived mirror needed.

### 1.7 `scheduled` is NOT a status value
It is a **filter group** on `GET /v1/posts?status=scheduled` meaning
`queued | assigned | in progress`. Do not put it in the recognised-status set.
The complete set is:
```
queued · assigned · in progress · posted · failed · cancelled
```
`version` on `GET /v1/capabilities` changes if a value is ever added. Refusing to
act on an unrecognised status is confirmed as the right policy.

### 1.8 Two fields we do not model yet
- **`late: true`** — past its time but STILL LIVE in their queue. It can still
  publish. **It is not failed.** Treating late as failed would refund a post
  that then goes out.
- **`failure_reason`** — set only when `status` is `failed`, one of
  `media_rejected · account_unavailable · platform_rejected · stale ·
  device_error`. A post unpublished 24 h past due is swept to `failed / stale`
  hourly; before that sweep it is `late`, not failed.

### 1.9 PATCH contract
`PATCH /v1/schedule/{content_id}`, accepting only `scheduled_for`, `caption`,
`title`, `sound_url` (plus `force`, which PATCH ignores). Anything else is
`400 unsupported_setting`. **It applies to EVERY post under that content_id.**
Success envelope is `{ data: { object: "reschedule", content_id, posts[],
changed[], unchanged[] } }`, where each `unchanged` entry carries a `reason`.

> The owner's message notes the full answer document runs to ~390 more lines than
> what reached this session. **Get the rest of it before implementing §1.3–§1.9.**

---

## 2. WHAT LANDED SINCE THE LAST HANDOFF

| Commit | What |
| --- | --- |
| `3473cfbad` | **The admin kill switch.** One `SiteSettings.swelloEnabled` replaces five `SWELLO_*` env toggles, following the proven `stripeConnectEnabled` precedent. |
| `b682dd26e` | Four follow-ups from adversarial verification of that lane (below). |

### The kill switch, as built
- **Default OFF**, deliberately: all five env flags are unset in every
  environment today, so OFF preserves today's behaviour exactly. `true` would
  have enabled a partner integration with open double-post findings on every
  database the moment the column landed, chosen by no operator. The owner's
  *"it should just be enabled"* becomes one click on the admin dashboard.
- **`SWELLO_API_KEY` stayed in env** — it is a credential, not a flag. Two new
  guards keep secrets out of settings: a test failing on any settings key
  matching `/key|secret|token|password/`, and one pinning `SWELLO_API_KEY` as the
  only `process.env.SWELLO_*` read left in the repo.
- **Fails safe**: a thrown settings read, an absent row, and a missing column all
  read as OFF.
- Verifier: **FLAWED but safe to keep**; `apiKeyStayedInEnv: true`,
  `failsSafe: true`.

### The four follow-ups in `b682dd26e`
1. **HIGH** — the gate read was happening *while holding a row lock*
   (`SELECT ... FOR UPDATE` then a SiteSettings read on a second pooled
   connection). Free `process.env` before; a deadlock risk after. Now read
   before the lock.
2. The readiness script **reports** the switch rather than ignoring it —
   deliberately not gated, because it is the check you run to decide whether to
   flip the switch.
3. The freshness test **proved nothing** (a rejected read never populates the
   cache, so the call count grew either way). Now uses a succeeding read and
   asserts both directions.
4. Three raw NUL bytes replaced with escapes — this was blocking the pre-push
   gate.

---

## 3. STILL OPEN — nothing here is in production

**Eight HIGHs carried over from the previous handoff (§3 there), unchanged.**
The one to do first is still the **double-post gate** — and §1.2/§1.3 above make
it easier, because confirmation is now a definitive lookup rather than a scan.

**One MEDIUM from the kill-switch verifier, not yet done:** turning the switch
OFF is one click with no warning, but OFF *between authorization and dispatch*
leaves a post charged and stamped that no rail will pick up. The confirm dialog
only guards the ON direction.

**Owner decisions outstanding:**
- 3h vs 2h lock (§1.1), and what cancel-inside-the-lock means now that the
  provider returns `423` (§1.1).
- Which provider outcomes are a "confirmed total refusal" — still gates the
  one-time refund, still deliberately unbuilt.
- Whether the consent toggle should be visible while Swello is disabled.

**Operator actions outstanding:**
- Run `scripts/swello-stranded-cancel-refund.mts` (dry run first). **Owner runs
  it, not an agent** — agents hold read-only production credentials.
- Delete the 75 stale branches:
  `xargs -a stale-branches-to-delete.txt git push origin --delete`.

---

## 4. THE ORDER I WOULD GO IN

1. **Fix the 6 typecheck errors** (§0) — the branch is red.
2. **Get the full partner document** — ~390 lines did not reach this session.
3. **Re-point readback at `GET /v1/schedule/{content_id}`** (§1.3). It deletes
   the page-scan, resolves the PATCH-confirmation blocker, and makes the
   double-post gate cheap.
4. **Fix `Idempotency-Key` handling** (§1.5) — currently backwards, and it is a
   duplicate-send risk.
5. **Model `late` and `failure_reason`** (§1.8) — treating `late` as failed would
   refund a post that still publishes.
6. **Close the three double-post HIGHs.**
7. **Take the lock question to the owner** (§1.1).
8. Only then: the remaining V2/admin/Decide HIGHs from the previous handoff.

⛔ **Do not merge to main.** `tsc` is red, the full suite has not run on a merged
head, the integration and QA suites have never run against any of this (no
disposable Postgres in the cloud container), and eight HIGHs are open.
Production still contains only PR #1660.
