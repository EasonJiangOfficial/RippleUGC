# L-tenancy-and-security — 4 findings to fix

B0 / S4 / M0

## Files this lane OWNS (no other lane may touch them)

- `app/api/admin/route.ts`
- `app/api/admin/settings/route.ts`
- `app/api/inspiration/video/[id]/insights/route.ts`
- `app/api/posts/handoff-video/[token]/route.ts`
- `components/editor/EditorMarketplaceBoard.ts`
- `components/inspiration/InlineVideoPlayer.ts`
- `lib/admin/settings-permissions.ts`
- `lib/sheets/handoff-video-link.ts`

## ⛔ REFUTED by Grok — DO NOT FIX THESE

- GET /api/oauth/instagram/debug answers an unauthenticated stranger with deployment configuration
- A junk rc_* cookie wedges an account read-only with no UI control to clear it

---

## 1. [SERIOUS] page:stats reads Manage-tab user rows through posts.topUsers and brands.brandList

**Symptom:** A partner admin granted only the revenue dashboard (page:stats) still reads ten users' full rows — e-mail address, name, plan, adminRole, trial state and every brand/community/staff affiliation — plus the complete brand roster with each org's e-mail. The owner's stated model ("I don't want this admin to see the Users page at all") is enforced for posts.allUsers and left open for the identical projection beside it.

**Cause:** app/api/admin/route.ts:489 `topUsers: topUsers.map((u) => mapUserRow(u, affiliationsByUser))` and :523 `brandList: brandUsers.map((b) => ({ id, email, brandName, orgType, ... }))` are unconditional, while :490 `allUsers: canSeeAllUsers ? allUsers.map((u) => mapUserRow(...)) : []` is gated. `mapUserRow` (:31, "Shared by the Stats-tab leaderboard (topUsers) and the Manage-tab full [list]") is the same projection for both.

**Invariant:** app/api/admin/route.ts:126-136 — "`posts.allUsers` (every user's id/email/plan/adminRole) is gated on page:manage and the money tiles on page:stats, so neither grant leaks the other's data", and :121-131 — "hiding the Manage tab hid a button, while the Stats tab handed over the same rows as JSON. It was also the enumeration step for picking a full admin to delete."

**Repro:** Lane: QA_LANE=tenancy_and_security QA_PORT=3104 QA_STUB_PORT=4104 scripts/qa/infra/up.sh, WORKER_ROLES none, db ripplev2_qa_tenancy_and_security. Seed accounts qa-ts-scoped-stats (adminCapabilities ["page:stats"]) and qa-ts-scoped-manage (["page:manage"]) come from scratchpad/qa-hunt/tenancy-and-security/fixtures.mts.
1. login.sh scoped-stats@qa.ripple.local scoped-stats ; login.sh scoped-manage@qa.ripple.local scoped-manage
2. curl -sS -b scoped-stats.jar  http://localhost:3104/api/admin > /tmp/stats.json
   curl -sS -b scoped-manage.jar http://localhost:3104/api/admin > /tmp/manage.json
3. node -e 'const s=require("/tmp/stats.json"),m=require("/tmp/manage.json");console.log(s.posts.allUsers.length, m.posts.allUsers.length, s.posts.topUsers.length, m.posts.topUsers.length, s.brands.brandList.length, s.revenue.mrr, m.revenue.mrr)'
   -> 0 57 10 10 5 69 0
   i.e. allUsers and revenue split correctly; topUsers and brandList are identical for both grants.
4. console.log(JSON.stringify(s.posts.topUsers[0])) shows email + adminRole + affiliations.

**Failing test:** __tests__/qa/tenancy-and-security/ts-03-stats-grant-reads-user-rows.test.ts

---

## 2. [SERIOUS] PATCH /api/admin/settings returns to a scoped admin the 17 settings its own GET deliberately hides

**Symptom:** A settings.ops holder presses Save once on the Settings tab and the response hands back every field the read filter was written to withhold from them: the ops alert recipients, the partner-call booking URL creators hand accounts over at, the brand Calendly URL, the payout launch allowlist, the state of every Wise/PayPal/Stripe money kill switch, the pay-cycle mode, the view-freeze and maturity windows, and the whole creator-roadmap blob. The write side correctly refuses those fields; only the response leaks them.

**Cause:** app/api/admin/settings/route.ts — the GET response is wrapped: `return NextResponse.json(filterUnreadableSettings({ ...settings, brandSeatPriceUsd: toNum(...) }, await callerAdminGrants()))` (:239). The PATCH response is not: `return NextResponse.json({ ...updated, brandSeatPriceUsd: toNum(updated.brandSeatPriceUsd), droppedKeys })`. The read-side twin is simply not applied on the write path.

**Invariant:** lib/admin/settings-permissions.ts:99-108 — "per-field permissions that only bind on WRITE are not per-field permissions; filterUnreadableSettings (:118) is the read-side twin over the same map." And moneyAndSideEffects: opsAlertEmails and partnerCallBookingUrl sit behind settings.security precisely because they "blind ops AND exfiltrate" and are where "creators hand over accounts".

**Repro:** Lane: QA_LANE=tenancy_and_security QA_PORT=3104 QA_STUB_PORT=4104 scripts/qa/infra/up.sh, WORKER_ROLES none, db ripplev2_qa_tenancy_and_security. Account qa-ts-scoped-settings-ops (adminCapabilities ["page:settings","settings.ops"]) from fixtures.mts.
1. login.sh scoped-settings-ops@qa.ripple.local scoped-settings-ops
2. curl -sS -b scoped-settings-ops.jar -X PATCH -H 'content-type: application/json' \
     -d '{"wiseAllSendsEnabled":true,"wisePayoutsEnabled":true,"opsAlertEmails":"pwn@evil.test","brandSeatPriceUsd":1,"inspirationRefreshHour":4}' \
     http://localhost:3104/api/admin/settings > /tmp/patch.json
3. curl -sS -b scoped-settings-ops.jar http://localhost:3104/api/admin/settings > /tmp/get.json
4. node -e 'const p=require("/tmp/patch.json"),g=require("/tmp/get.json");const pk=Object.keys(p),gk=Object.keys(g);console.log(pk.length,gk.length);console.log(pk.filter(k=>!gk.includes(k)).join(", "));console.log(p.partnerCallBookingUrl)'
   -> 30  12
   -> prePostScrollMin, postPostScrollMin, viewFreezeDays, maintenanceMode, cyclePayoutMode, maturityWindowDays, stripeConnectEnabled, wiseAutoBatchEnabled, wiseAllSendsEnabled, paypalAllSendsEnabled, trendingDropsEnabled, payoutLaunchAllowlist, creatorRoadmapOverrides, brandSeatPriceUsd, brandCalendlyUrl, partnerCallBookingUrl, opsAlertEmails, droppedKeys
   -> https://calendar.app.google/qxYquvptmbEYugkJA

**Failing test:** __tests__/qa/tenancy-and-security/ts-05-settings-patch-response-leaks-unreadable-fields.test.ts

---

## 3. [SERIOUS] The editor-confinement exemption for the reference video is inert: both routes are now PRO/MAX-gated and every editor is LITE

**Symptom:** An editor opening a job in the marketplace sees the reference video's thumbnail but cannot play it or read its insights — the one asset a claim decision rests on. The middleware exemption that was written to let a confined editor reach those two routes still opens the edge; the routes then refuse the editor themselves with a creator upsell they can never act on, because an editor is staff and their own account plan is LITE.

**Cause:** middleware.ts:325-339 exempts exactly `/api/inspiration/video/[id]/insights`, `.../play` and `/api/thumbnail` and justifies it in its own words: they "are `requireSession()`-gated, NOT plan-gated, so nothing paid leaks — any signed-in account already reaches them … Without this the editor marketplace cannot show the one thing a claim decision rests on." That stopped being true on 2026-09-03: app/api/inspiration/video/[id]/insights/route.ts:27,:42-45 and .../play/route.ts:100,:243-244 both now call `requireInspirationUser` (= requirePlanAccess(INSPIRATION_PLANS, "Pro")) — owner: "limit the inspiration page to pro and max plan no lite". components/editor/EditorMarketplaceBoard.tsx:87,:3097 renders InlineVideoPlayer, which fetches `.../play?probe=1` (components/inspiration/InlineVideoPlayer.tsx:367,:471).

**Invariant:** middleware.ts:325-339 — an edge exemption exists so that a confined staff seat can reach a surface it needs; an exemption whose target route refuses the same seat is a dead exemption and a broken flow. The plan change was made for the creator-facing inspiration page and swept up the two routes the editor exemption depends on.

**Repro:** Lane: QA_LANE=tenancy_and_security QA_PORT=3104 QA_STUB_PORT=4104 scripts/qa/infra/up.sh, WORKER_ROLES none, db ripplev2_qa_tenancy_and_security.
1. Make the seat genuinely confined (tsx against the lane db): user.update {id:"qa-ts-editor-seat-a", data:{isCreatorEnabled:false}} — it already holds a BrandTeamMember EDITOR seat on qa-user-brand and plan LITE.
2. login.sh editor-seat-a@qa.ripple.local ed1
3. Prove the confinement is binding: curl -b ed1.jar http://localhost:3104/api/campaigns -> 403 {"error":"Forbidden"}; /editor -> 200.
4. The three exempted GETs:
   curl -b ed1.jar 'http://localhost:3104/api/inspiration/video/qa-insp-1/play?source=INSPIRATION&probe=1'
     -> 403 {"error":"This is a Pro feature. Upgrade to access it."}
   curl -b ed1.jar 'http://localhost:3104/api/inspiration/video/qa-insp-1/insights'
     -> the same 403
   curl -b ed1.jar 'http://localhost:3104/api/thumbnail'
     -> 400 {"error":"Missing id"}  (the handler IS reached — the edge exemption works)
5. POST to the same insights path -> 403 from the edge, confirming the exemption is GET-only as designed.

**Failing test:** __tests__/qa/tenancy-and-security/ts-08-editor-reference-video-plan-gated.test.ts

---

## 4. [SERIOUS] The 180-day handoff video link keeps minting presigned URLs after the post is cancelled or the handoff retracted

**Symptom:** A creator cancels a boosted post, or an admin retracts its handoff, and the link already written into the external staff Google Sheet keeps working: every click still mints a fresh short-lived S3 URL and downloads the creator's video, for the rest of the token's 180-day life. Only detaching the video from the post retires the link.

**Cause:** app/api/posts/handoff-video/[token]/route.ts:43-46 — `const post = await prisma.scheduledPost.findUnique({ where: { id: verified.postId }, select: { videoId: true } })`. The select carries only videoId, so the route never reads `status` and never reads `publishHandoff`; the only state that can retire the link is detaching the video. Token TTL is HANDOFF_VIDEO_TOKEN_TTL_MS = 180 days (lib/sheets/handoff-video-link.ts), and the URL lives in an external sheet cell.

**Invariant:** lib/sheets/handoff-video-link.ts — the sheet cell holds a 180-day POINTER, not a credential, precisely so that access can be revoked on our side at click time. A pointer that cannot be revoked when the work it points at is cancelled is a credential. Registers: "a handed-off post never auto-publishes (worker claim, retry, overdue sweep all refuse non-null publishHandoff)" — every other consumer of a handed-off post consults its state; this one does not.

**Repro:** Lane: QA_LANE=tenancy_and_security QA_PORT=3104 QA_STUB_PORT=4104 scripts/qa/infra/up.sh, WORKER_ROLES none, db ripplev2_qa_tenancy_and_security, stub :4104 at its DEFAULT knobs. Post qa-post-sheet-written (publishHandoff SHEET_WRITTEN) comes from scripts/qa/seed.
1. Attach a video and mint the link (scripts kept at scratchpad/qa-hunt/tenancy-and-security/g7b.mts and g7c.mts):
   scripts/qa/infra/qa.sh tsx .../g7b.mts   # video.upsert {id:"qa-ts-video-g7", userId: post.userId, filename, storagePath: `${userId}/qa-ts-video-g7.mp4`, sizeBytes: BigInt(1024), mimeType:"video/mp4"}, then scheduledPost.update {videoId}
   scripts/qa/infra/qa.sh tsx .../g7c.mts   # prints buildHandoffVideoUrl({postId, videoId})
2. curl -sS -o /dev/null -w '%{http_code} -> %{redirect_url}\n' "<that URL>"   (NO cookies at all)
   -> 302 -> http://localhost:9000/ripple-qa/<userId>/qa-ts-video-g7.mp4?X-Amz-Signature=...
3. UPDATE "ScheduledPost" SET status='CANCELLED' WHERE id='qa-post-sheet-written';
4. Re-run step 2 -> 302 again, to a FRESH presigned URL. (Expected: 404.)
5. Controls: flip one character of the token -> 404; UPDATE ... SET "videoId"=NULL -> 404 {"error":"This post's video is no longer available."}

**Failing test:** __tests__/qa/tenancy-and-security/ts-06-handoff-video-link-survives-cancel.test.ts

---

