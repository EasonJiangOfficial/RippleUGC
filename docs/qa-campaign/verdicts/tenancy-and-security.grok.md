I'll treat each finding as unproven and try to refute it from the code. First I'll locate the named files and the guards they claim are missing.Handoff is from today. I'll read it, then pull the named functions and routes so I can test each claim against the actual guards.The first pass missed `middleware.ts`. I'll read the claimed line ranges next, then the sibling guards that might already close those holes.The edge flag is signature-only, as claimed. Next I’ll check whether a later guard still blocks the request, then pull the rest of the twelve files.I read the named files. I tried to break each claim. Ten hold. Two do not. Claimed **BLOCKER** on #1 is too high.

---

### 1. Revoked act-as cookie lifts confinement

**CONFIRMED.** Severity **too high**: claimed BLOCKER → **SERIOUS**.

Edge flag is signature + audience only:

```583:586:middleware.ts
  const adminActingAs =
    (await verifyAdminImpersonationToken(
      req.cookies.get(ADMIN_IMPERSONATION_COOKIE)?.value,
    )) !== null;
```

That boolean skips editor confinement (`:680`), VA confinement (`:787`), and the role=BRAND wall (`:891`). Live-row / still-admin checks are only in `validateAdminImpersonationClaimForSession` (`lib/admin/impersonation.ts:102-136`). Those decide **whose** data is served, not whether the page is reached.

The 2026-08-02 test closed forgery, not revocation. Middleware even says it only proves the cookie is ours (`:579-582`).

What the claim overstates:
- Identity is **not** swapped after revoke. The person acts as **themselves**, not the target.
- `/api/brand/campaigns` still 403s, as they said. This is a confinement hole, not a brand-manager steal.
- BLOCKER means “a real person cannot finish a real job.” This is extra access, not a blocked job.

---

### 2. Demoted admin cannot clear the act-as cookie

**CONFIRMED.** Severity **SERIOUS** is fair.

Exit handler is not `requireAdmin` (`app/api/admin/impersonate/exit/route.ts:13-15, :26-38`). The coarse admin wall still 403s it once the JWT is not ADMIN and has no grant (`middleware.ts:925-933`). Role refresh zeros both fields (`lib/auth.ts:399-403`, interval 5 min at `:48`).

`POST /api/auth/clear-impersonation` only deletes `rc_impersonate` (`:38-46`). It never touches `ADMIN_IMPERSONATION_COOKIE`.

`endAdminImpersonation` is the only writer of `endedAt` for that session (`lib/admin/impersonation.ts:289-292`). Status GET does not clear the cookie either (`app/api/admin/impersonate/status/route.ts:70`). Banner goes away; cookie and live row stay.

---

### 3. `page:stats` reads Manage-tab user rows

**CONFIRMED**, narrower than claimed. Severity **SERIOUS** is a bit high → **SERIOUS** for emails, not for “full Users page.”

`allUsers` **is** gated (`app/api/admin/route.ts:490-492`). `topUsers` and `brandList` are not (`:489`, `:523-536`). Same `mapUserRow` shape (`:60-99`).

Corrections:
- `topUsers` is 10 rows, and the Stats tab is built to show “Top 10 Most Active Users” (`AdminStatsTab.tsx:907-923`).
- `brandList` is `take: 20`, not the full roster (`:355`).
- Manage Creators list renders `allUsers`, not `topUsers` (`AdminManageTab.tsx:242`).
- This is not the enum path for deleting a full admin.

The handler’s own comment still names `brands.brandList` as Manage-tab data (`:106-108`) and then ships it to a stats-only caller.

---

### 4. PATCH settings returns hidden fields

**CONFIRMED.** Severity **SERIOUS** is fair.

GET wraps with `filterUnreadableSettings` (`app/api/admin/settings/route.ts:238-243`). PATCH does not (`:444-451`):

```444:451:app/api/admin/settings/route.ts
  return NextResponse.json({
    ...updated,
    brandSeatPriceUsd: toNum(updated.brandSeatPriceUsd),
    droppedKeys,
  });
```

Write-strip is real. Only the response leaks. `droppedKeys` names the refused writes while the same body carries the live values.

---

### 5. Instagram debug is public

**REFUTED** as the claimed defect. Severity **too high**: claimed SERIOUS → not a defect, or **MINOR** hygiene.

The route is public **on purpose**: “without requiring a session” (`app/api/oauth/instagram/debug/route.ts:5-8`). No app secret is returned.

The Safe Browsing rule does not apply here:
- Middleware 404s only bare `/api/oauth` and `**/callback` with no `code` (`middleware.ts:140-152`).
- This path is not a callback.
- It returns JSON, not an HTML document.

`INSTAGRAM_APP_ID` is the public OAuth client id. `NEXTAUTH_URL` is the origin the caller already hit. `lib/admin-auth.ts` fail-closed does not bind this route; it is not an admin route.

---

### 6. Editor reference-video exemption is dead

**CONFIRMED.** Severity **SERIOUS** is fair (could argue BLOCKER: they cannot play the clip a claim rests on). They can still claim from the thumbnail.

Middleware still says those routes are `requireSession()`, not plan-gated (`middleware.ts:324-329`). Both routes now call `requireInspirationUser` (`insights/route.ts:48`, `play/route.ts:250`). That is `requirePlanAccess(INSPIRATION_PLANS, "Pro")` with `INSPIRATION_PLANS = ["PRO","MAX","ADMIN"]` (`lib/plan-entitlement.ts:436`).

A confined editor is not on that list (default plan is `FREE`; V2 seats are LITE). `InlineVideoPlayer` probes `.../play?probe=1` (`InlineVideoPlayer.tsx:367`). Thumbnail still uses `requireSession()` so the card looks playable. 403 copy is “This is a Pro feature. Upgrade to access it.”

---

### 7. Handoff video link survives cancel / retract

**CONFIRMED** for the download. Severity **SERIOUS** is fair if the sheet is still world-readable (the module says it is). One part of the claim is wrong.

Route select is only `videoId` (`app/api/posts/handoff-video/[token]/route.ts:43-46`). No `status`, no `publishHandoff`. Cancel does **not** detach the video; it sets `CANCELLED` and calls `retractStaffSheetRow` (`app/api/posts/[id]/route.ts:5413-5417`).

**Staff are told.** Retraction writes `ripple_status` to `RETRACTED … do NOT publish this row` (`lib/sheets/handoff-writer.ts:1434-1439`, `:97-99`). The “told nothing” half is false. The `video_url` cell still 302s.

---

### 8. Concurrent act-as starts leave N live rows

**CONFIRMED.** Severity **SERIOUS** is a bit high → **SERIOUS** for the audit lie, not for a second stolen cookie unless one was kept.

Start does “close others, then insert” in one transaction (`lib/admin/impersonation.ts:227-235`). Schema has `@@index([adminId, endedAt])`, not a unique partial index (`prisma/schema.prisma:5174-5176`). Under Read Committed, two concurrent starts can both insert live rows.

Exit closes only `claim.sessionId` (`:289-292`).

The “Exit with no claim returns 200 and closes nothing” half is a no-op: missing cookie → `null` (`:284-286`); route still `{ok:true}`. An **invalid** cookie **is** cleared (`:280-285`).

---

### 9. Admin fan-out limiter fails open

**CONFIRMED.** Severity **SERIOUS** is fair for vendor spend during a Redis blip. It is admin-only, and the cap is 1/min (double-click), not a hard spend ceiling.

`checkRateLimit` fails open unless `failClosed: true` (`lib/rate-limit.ts:128-135`). None of the six routes pass it (e.g. `bulk-enrich-creators/route.ts:30-33`). Portfolio’s own rule is fail-closed for spend (`lib/portfolio/rate-limit.ts:7-10`). Auth routes that spend nothing **do** pass `failClosed`.

---

### 10. `adminCapabilities` / `isCreatorEnabled` survive the swap

**CONFIRMED.** Severity **MINOR** is right.

Spread copies the real admin (`lib/admin/effective-user.ts:121-135`). Comment says privileges must not leak (`:131-133`). Only `adminRole` is forced to `"USER"`. `SessionUserShape` (`:34-45`) does not list those two fields, so TypeScript cannot catch it. `lib/auth.ts:583` puts `adminCapabilities` on `session.user`. I found no creator route that reads `session.user.adminCapabilities` today.

---

### 11. Missing `x-real-ip` shares one rate-limit bucket

**CONFIRMED** as a real effect. Severity **MINOR** is right. Also partly by design.

`getClientIp` / `getIp` trust only `x-real-ip`, else `"unknown"` (`lib/rate-limit.ts:207-211`, `middleware.ts:66-74`). The four failClosed auth routes key on that. The docblock chose this to stop `x-forwarded-for` spoofing. Vercel sets the header, so production is fine today.

The Redis-outage 429 on `/api/auth/2fa/start` is fail-closed doing its job, with a bad sentence. That is a different issue.

---

### 12. Junk `rc_*` cookie wedges the account

**REFUTED.** Severity stays **MINOR** even if you still dislike the UX.

Presence-based wall is the stated design (`lib/community/mutation-guard.ts:55-58, :77-81`). Exit paths are exempt (`:84-90`).

A sibling already explains the 403: `ReadOnlyPreviewNotice` watches `code: "read_only_session"` and shows “Read-only preview. Exit the preview to make changes.” (`components/ReadOnlyPreviewNotice.tsx:47-48, :94-100`). A junk cookie set from the console is **not** httpOnly, so the same script can delete it. Identity banners need a cookie that decodes; that is the only residual, and it is copy/UX.

---

## Extra defects (same files, same bar)

1. **Cover link has the same cancel hole as the video link.** `app/api/posts/handoff-cover/[token]/route.ts:88-90` selects only `videoId`. After cancel/retract, `cover_url` still 302s.

2. **Status never clears a dead act-as cookie.** `GET /api/admin/impersonate/status` returns `impersonating: false` on a failed claim (`:70`) and does not `Set-Cookie`. That is why #1 and #2 can sit together: banner gone, cookie still lifting the edge.

3. **A live audit row has no TTL.** `endAdminImpersonation` only closes a row when the cookie still verifies (`:284-292`). If the cookie expires first, `endedAt` stays `null` even for an admin who was not demoted. The panel can show a live act-as with no cookie.

4. **Stats tab still paints plan / admin-role toggles on `topUsers`.** `AdminStatsTab.tsx:924-936`. Writes are gated (`PATCH` needs `page:manage` / full admin, `app/api/admin/route.ts:586-611`). A stats-only admin still sees the controls, clicks, and gets 403.
