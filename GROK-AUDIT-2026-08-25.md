# Audit of the Grok-era merges — 2026-08-25

Range audited: `24e071db6..52cc39e75` on `origin/main` — ~44 squash-merged PRs (#1508–#1548),
merged 2026-08-24/25 while the owner ran Grok instead of the usual Claude pipeline.
Audited by: one Claude verifier agent (deep audit, filed 16 tickets, batch `a1764d73` on Sift Q)
plus one completed Codex/GPT pass on the pay/view-freeze theme (1 new ticket, 3 corroborations).
Method: static code tracing + read-only production measurements + standalone numeric repros.
NOT done: no test suite run, no UI rendered, #1531–#1548 UI polish only skimmed,
Codex passes on metrics-accuracy / org-providers / general themes never completed (quota).

**Sift Q is the system of record — every finding below is a ticket there.** This file is a
frozen reference snapshot; check ticket status before acting on any item.

## The headline: the invoiced-pay ruling was HONOURED

The 2026-08-24 handoff required the retroactive `viewsFrozen` backfill (~18,550 posts already
invoiced to brands) to ship dry-run-only pending an explicit owner yes. **It did.** PR #1513 is
script-only, dry-run by default, wired to no cron. Production confirmed: 18,934 past-window
`PlatformPost` rows still `viewsFrozen=false`; all 2,992 frozen rows are organic forward-sync
writes since #1508. No invoiced post had its pay changed.

Also verified correct: #1508 (freeze reaches `lib/providers/post-for-me.ts` on both writers,
matches `instagram-sync.ts`, per-campaign overrides honoured via `resolveViewFreezeDays`),
#1509, #1514, #1520, #1523, #1524, #1540. No Prisma enum deletion was possible (no
`enum Provider` exists); the only schema change in the whole range is one additive column.

## Status, 2026-08-26

**Eight PRs merged to `main`**, every one verified independently (real merge commit,
`autoMergeRequest: null`, changed files confirmed present on `origin/main`):

| PR | Merge | Covers |
|---|---|---|
| #1553 | `a9aad232` | pay hole, divergent backfill, day-math |
| #1554 | `0ab9c3a2` | row-deleting phantom merge, roster freshness |
| #1555 | `7491fc42` | freeze window ×5 paths, missing `posted_at`, promotion window, merge TOCTOU + snapshot |
| #1556 | `a405b3f4` | month pager, frozen "today", compact-unit carry |
| #1557 | `a196f33f` | portfolio engagement, em-dash sweep, dead `PostTarget.viewCount` reads |
| #1558 | `e432dde8` | cross-creator merge made unrepresentable, unusable accounts made visible |
| #1559 | — | leaderboard `fmtCompact` delegates to the one canonical ladder |
| #1560 | `e3b4e580` | donut centre vs slices, uncapped public payload |

### Found only because agents measured instead of trusting the ticket

- **Every published post was charted twice** for brands. `graph-data`'s dedupe compared
  `PostTarget.platformPostId` — a provider id like `18096976457163692` — against
  `PlatformPost.id`, a cuid. They can never be equal, so the dedupe never deduped.
- **A revenue figure was still reading the creator-writable column** that #1553 closed
  everywhere else: the post-detail route's `bestPlatformViews` kept the fallback.
- **The fabricated `0` was on nine surfaces, not two.** And the measurement that settles
  it: of 25,912 rows, 2,029 are never-measured and **zero** carry a genuine stamped
  zero — so every `0` on screen was invented.
- **The engagement discrepancy was visible in a real creator's numbers**: one portfolio
  showed 3.94% where the truth is 4.43%, because the tile and the chart above it were
  two sums under two different rules.
- **The uncapped payload's worst case spanned 4,750 days**, streaming roughly 4,750 rows
  per series on every anonymous request. Now capped at 180 buckets — the span is not
  truncated, the buckets widen, so totals stay exact.

**Repeatedly, the audit's description was incomplete and the fix agent's measurement
was better.** The hardcoded freeze window was five paths, not three. The month pager did
not bounce users to a default — it **stranded** them with both arrows dead. The
row-deleting merge was not merely mis-tuned; it had reused a different operation's
24-hour constant and dropped four of five guards. Measuring before fixing is what
caught all three.

**Still open** — the two product decisions below, plus the data write in
`scripts/retire-invalid-live-accounts.mts`, which the permission classifier blocks from
an agent session and the owner must run.

## Fixed

| Ticket | PR | What shipped |
|---|---|---|
| `34fc69a8` `8f8d2c4b` `ac0465e5` | **#1553**, merged `a9aad232` | `PATCH /api/targets/[id]` deleted — it was the ONLY writer of the creator-editable `PostTarget.viewCount`, and its single UI caller was already dead code. The divergent `backfill-pfm-view-freeze.ts` deleted rather than repaired: #1510's all-provider version is a strict superset, and all 21,059 unfrozen view-synced rows are Post-for-Me anyway, so the PFM narrowing bought nothing. Two guard tests pin both deletions; both were proven to fail on `bbf7f4f12` first. |

Measured while fixing, all read-only: only **2** of 8,303 `PostTarget` rows carry a
non-zero `viewCount`, and both are QA fixtures whose creator has no pay-cycle entries.
**0** of 6,760 published targets rely on the fallback. The two day-boundary comparisons
disagree on **311** rows.

| `36a88bc1` `384bf947` | **#1554**, merged `0ab9c3a2` | The destructive merge reused `PROMOTE_WINDOW_MS` — the **24-hour** promotion window — and dropped four of the five row guards the vetted repair script states. Restored as one shared pure function `vettedPhantomMergeRefusal` (`lib/providers/phantom-duplicate.ts`): 300s, 7-day minimum age, phantom at zero views and never read, Facebook/TikTok only, twin actually read. A feed item with no `posted_at` is now skipped rather than read as "posted now". Roster collapse now keys the freshness roll-up on **every** member (worst freshness wins, null if any member is unread) and carries `refreshIds` so hidden accounts stay refreshable. |

Measured before fixing, read-only: the shipped rule nominated **572** rows for
deletion against the vetted rule's **270** — 302 rows, 53%, were deletable that the
vetted script would never touch. On the roster: **16** live collapse groups, **13**
where the survivor was over an hour fresher than a hidden sibling, and **2** where a
hidden sibling had **never been read at all**.

The delete was kept rather than softened to a retire, and the reasoning is worth
preserving: the phantom's only unique data is its `UNIQUE scheduledPostTargetId`, which
the merge must free for the twin either way, so a soft-retired row still holding it
would defeat the merge. With the narrow rule restored, deleting is exactly what the
vetted, reviewed script already does.

### ⚠️ New finding, not on the original list

**A. A dead column still on screen.** `PostTarget.viewCount` is now write-dead but is
still **read** by five brand-facing surfaces: `/api/brand/leaderboard`,
`/api/brand/campaigns`, `/api/brand/export`, `/api/posts/graph-data`, and
`app/posts/[id]/page.tsx`. They display `0` for 8,301 of 8,303 rows — and did before the
fix too, so nothing regressed. It is a pre-existing display defect, and it is now the
only thing keeping a dead column alive.

**B. The promotion path still runs a 24-hour window.** #1554 narrowed the DESTRUCTIVE
merge to 300 seconds but deliberately left the promotion path at 24 hours, because
promotion only corrects a row's id, deletes nothing, and pre-dates #1517 — it was
outside that brief. It can still fold two genuinely different same-caption videos
posted a day apart into one row. Non-destructive, but wrong, and it deserves its own
fix.

---

## The remaining findings, re-verified against `origin/main` @ `0ab9c3a21`

⚠️ **This section is now the only readable record.** These were filed to Sift Q, whose
auth broke on this machine, so the board cannot be read. Everything below was
re-checked against main AFTER #1553 and #1554 landed, not copied from the original
snapshot.

⚠️ **`8f8d2c4b` did not come from the Claude auditor.** It is the Codex pass's ticket.
The two audits used separate id spaces; do not assume a shared board.

| # | Ticket | Finding | Severity | Lane |
|---|---|---|---|---|
| 1 | `72e33bd1` | Videos donut centre contradicts its own slices — 10 videos cross-posted to two platforms renders two "50%" slices around a centre of 10 (`PortfolioAnalyticsCharts.tsx:130`, `public-analytics.ts:182-187`) | medium, public page | metrics |
| 2 | `d820e717` | Public portfolio payload uncapped — the old `.slice(0, 400)` is gone, so `range=all` streams ~1,100 rows per series plus one per post on every anonymous request (`profile.ts:679`, `:154`, `:216`) | medium, availability | metrics |
| 3 | `bc2288a2` | A brand hidden from the public portfolio still appears by name in the deal chart's legend and tooltip on the same page; raw campaign ids ship as dataKeys (`public-analytics.ts:293`) | medium, privacy-adjacent | metrics |
| 4 | `90bf4ee0` | The earnings-drift warning is dismissed forever by one click and never returns (`DealViewWindowBanner.tsx:42`) | medium, money-adjacent | **unassigned — needs an owner call** |
| 5 | `3b52101a` | Month "Next" jumps to the default over an empty month; a tab open across UTC midnight highlights the wrong day; `formatViews` prints `1000.0K` instead of `1.0M` | low, user-visible | dashboard |
| 6 | `1dec51cc` | Phantom-merge TOCTOU: the twin link is read outside the transaction and overwritten with no constraint violation, so the `P2002` catch never fires. Plus a pay snapshot stamped at feed-create rather than publish time | low-medium, money-bearing | freeze |
| 7 | `6b0b23cc` | `collapseLiveAccountCards` takes `userId?` optional — **no live bug**, all five callers pass it. Type-level hazard only | low, internal (**downgraded from medium — originally over-stated**) | accounts |
| 8 | `98159c32` | Two live `META_DIRECT` accounts on Facebook/TikTok that the support matrix forbids, failing silently forever; 1 live `OUTSTAND` row on a cancelled provider; a comment claiming "ten live OUTSTAND rows" when the truth is 1 | low, internal + **owner data decision** | accounts |

### Still needing an owner decision

- **`90bf4ee0`, second half.** `lib/campaigns/deal-view-window.ts:68` fires the warning on
  `postedAt < dealAt`, so a single back-catalogue post older than the campaign trips it —
  near-permanently true for most deals. Whether that is the intended trigger is a product
  call, so no agent is assigned to it.
- **`bc2288a2` product question.** Does "Uncheck to hide one from your public portfolio"
  mean hide from the brand list, or from the entire public page? The fix agent will
  implement the reading it judges correct and state the alternative.
- **`98159c32` data half.** Repointing or disconnecting those three rows is a production
  write. The agent will produce the exact command; it will not run it.

**Freeze-window sanity check, measured during re-verification:** `viewsFrozen` is now
3,095 of 25,912, up from 2,992 of 25,756. Growth is organic forward-sync only, which is
consistent with #1553 having deleted the divergent backfill and no mass apply having run.

---

## Highest severity — act first

| Ticket | Sev | Finding |
|---|---|---|
| `34fc69a8` | HIGH (money hole, pre-existing but live) | `lib/pay-cycle-service.ts:742` falls back to `PostTarget.viewCount`, which any creator can PATCH to any number via `api/targets/[id]`. Bypasses the freeze window entirely — creators can inflate their own pay today. |
| `36a88bc1` | HIGH (deletes data) | #1517's phantom-merge matches same-caption within **24 hours**; the vetted script it claims parity with used **300 seconds** plus three more constraints the live path drops. It DELETES the losing row. Measured: 15,017 same-caption pairs within 24h vs 622 within 300s — thousands of legitimate posts at risk of being merged away as "duplicates". |
| `384bf947` | HIGH (payout integrity) | #1519's roster collapse drops a stale account from the payout-freshness roll-up (defeating a rule documented four lines above it). Approver sees "synced 10m ago" over a basis containing never-refreshed views; the hidden account can never be refreshed from that screen. 18 collapse groups live. |
| `8f8d2c4b` | HIGH (false confidence) [codex] | `backfill-pfm-view-freeze.ts --apply` claims it "stops pay-counting", but `lib/pay-cycle-service.ts` never reads `viewsFrozen` — pay is computed from `viewCount` alone. The forward freeze works only indirectly (sync stops updating `viewCount`); backfilling the flag on old posts changes nothing about pay. Corroborated independently by Claude tickets below. |

## View-freeze window residuals (high, latent)

| Ticket | Finding |
|---|---|
| `ac0465e5` | `backfill-pfm-view-freeze.ts:123` uses millisecond `>` where the sync uses truncating `differenceInDays` — they disagree across the whole day-14→15 band. 219 posts sit in that band now. #1510 already shipped a correct all-provider version; #1513 is a divergent duplicate. |
| `dab2c1e3` | Three code paths pass no site value and silently use the hardcoded 14 (incl. dead plumbing in `campaigns/[id]/page.tsx:1806` — `effectiveViewFreezeDays` is never sent by the route — and a fabricated-green test). Correct today ONLY because `SiteSettings.viewFreezeDays` happens to be 14. |
| `d0615eb0` | Absent/invalid `posted_at` (optional on the DTO, ~line 268 of the PFM provider) is treated as "posted now", which can UN-freeze a frozen post. Only 22 feed-created rows measured; the update path is unmeasurable. |

## Metrics / display

| Ticket | Finding |
|---|---|
| `70a37792` | Public portfolio discards 3,968 likes / 705 comments; two disagreeing totals render on one page. |
| `975df9bd` | #1528 ("fabricated 0") is incomplete — two sibling surfaces still print `0` for never-measured views. |

Plus lower-severity tickets in batch `a1764d73`: donut chart, payload cap, warning-dismissal,
TOCTOU, and footgun items — see the board.

## Codex second-opinion status

Only the pay/view-freeze theme completed (findings above; 3 corroborations of `ac0465e5`,
`dab2c1e3`, `d0615eb0` — two independent reviewers agree). The other three themes
(metrics accuracy, org+providers, general) were killed by ChatGPT quota on both attempts;
the owner then cancelled the Codex consultation (2026-08-25). If it is ever retried:
pre-extract the themed diffs and paste them into the prompt — do NOT let Codex explore the
repo (that burned 300–450k tokens per pass before any verdict).
