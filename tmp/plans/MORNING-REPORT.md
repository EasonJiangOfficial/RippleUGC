# MORNING REPORT — 2026-08-10

## STATE

**Production `origin/main` @ `4738328e`** — 12 PRs merged and deployed today.
**V2 epic `feat/ripple-v2-hyper-credits` @ `0cd0a654`** — 0 behind main, 193 ahead.
  gate: prisma generate 0 · tsc 0 · vitest 0 (**2308 files / 31,320 tests**, no Errors line) · build 0
  warmup still dead: 63/63 · inspiration noise 0 (was 100)
  NEVER PUSHED, as instructed.

---

## WHAT TO TEST IN THE MORNING

### On PRODUCTION (live now)
1. **`/posts/create` → schedule a post.** It used to white-screen the whole app when the server
   rejected it. Try a blank caption with a YouTube account connected — you should get a clear
   message naming the account, not an error page. (`.rac`'s bug.)
2. **Planner Add row.** Open the planner on an account with everything already posted — the
   Add row control should still be there. Then on a normal board, check it appears under
   Up next / This week / Later but NOT under Posted.
3. **Drive auto-post toggle.** Pause should always work. Resume should either work or tell you
   exactly why it can't (usually: no folder chosen yet).
4. **Reminders.** Set one as a manager; check another logged-in team member sees it.
5. **Weekly goals / to-dos.** The org-wide toggle is ON for all 167 orgs.

### On the V2 EPIC (local only — needs a dev server)
6. **Landing page** — the pricing section now leads with an earnings calculator, prices below it.
7. **`/posts/create` → "Batch plan vids"** — third card. Upload several files or pick a Drive
   folder, spread them, mark some premium, commit. Check the failure list and "Retry N failures".
8. **Editor withdrawals + tax forms** — request a withdrawal as an editor; the W-8BEN/W-9 gate.

---

## DECISIONS I MADE (say if any are wrong)

- **Composer YouTube title is now the caption's FIRST LINE**, not the first 95 characters. A
  two-paragraph caption was pushing its second paragraph into a field YouTube treats as one line.
- **Add row's empty state keys on "no UPCOMING section"**, not "no sections at all", and says
  *"Nothing coming up."* rather than *"Nothing planned yet."* when there is an archive.
- **Batch plan does NOT charge credits and does NOT publish.** Rows land in the planner with no
  targets; premium is stored as intent and the 2-credit charge falls due when each row is
  scheduled. A premium batch is refused up-front with nothing created if you can't afford the
  whole thing — planning "as many as you can afford" would split them across two rails silently.
- **Batch upload rebuilt from scratch.** The old `BatchDriveModal` was recovered and rejected: it
  was a batch *scheduler* (demanded campaign + accounts + per-account compliance for every file),
  Drive-only, pre-credits, and pre-V2 visually. Only its per-file loop was kept.
- **Admin-controlled connect keys on `Campaign.fulfilment`, not `boostedAt`.** boostedAt is the
  billing-order key and is deliberately nullable on a boosted row. Fails closed to
  creator-connected on any doubt.
- **Un-boosting does NOT detach the account.** It keeps posting, control returns to the creator,
  the audit row survives, and the admin view flags it. Auto-detach would mean a creator 5 credits
  short at 03:00 wakes to a campaign that silently stopped publishing.
- **Earnings calculator default rate is $1.00/1,000 views** — sourced from the placeholder your
  own CPM field shows a brand. I did NOT use the "$2" in `lib/pay-cpm.ts`'s docblock, which is a
  worked example and would have doubled every headline. **If you want a different number, say it
  and I'll change the constant and its citation together.**

---

## TWO SECURITY FINDINGS

1. **The RLS sentinel was satisfied by comment prose.** Deleting the entire
   `ENABLE ROW LEVEL SECURITY` block from three migrations left the suite GREEN. Replaced with a
   matcher that strips comments and understands the real idiom; the same three deletions are now RED.
2. **The "public S3 bucket" claim in our code was stale.** I verified live: an unauthenticated GET
   returns **403**. Three files asserted otherwise in the present tense. They now carry both dated
   readings. ⚠️ **All four PublicAccessBlock settings are still off** — one policy edit re-opens it.
   That is an infra action only you can take.

---

## YOU MUST DO — BEFORE V2 SHIPS

- **Discord commands are still unregistered.** Your error never came through; paste it and I'll fix it.
- **Stripe prices**: LITE $49 / PRO $149 / MAX $349 + packs $25/$100/$300/$750.
- **`HANDOFF_SHEET_*` env** — the premium rail renders nowhere without it.
- **`V2_LIST_PRICING_LIVE_AT`** on launch day.
- **⚠️ DEPLOY ORDER — see `tmp/plans/V2-DEPLOY-RUNBOOK.md`.** 16 migrations pending; 15 are
  additive and safe. **`20260808170000_delete_in_app_warmup_product` MUST be held back** — the
  build runs `prisma migrate deploy` BEFORE `next build`, so it would drop 3 columns off two hot
  tables while the OLD build is still serving. Deploy without it, confirm the new code is live,
  then apply it by hand with a short `lock_timeout`. I verified all four warmup tables are empty.

## KNOWN, NOT FIXED
- The stress test `invite-flow-scale` claims to bound work including the inspiration fan-out. That
  fan-out has always died on its first call, so the bound measures less than it says. Low severity,
  documented in-file, deserves its own ticket.
- 187 further harmless "Cannot read properties of undefined" log lines from partial prisma mocks in
  other suites. All exit 0.
