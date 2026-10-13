# Boosted Facebook cross-post follows the UGC deal; toggle; YouTube title follows the caption

BUILD SPEC: Boosted Facebook cross-post follows the UGC deal; a toggle, not a checkbox; the boosted YouTube title follows the caption
Base: origin/main b4982a1eb (worktree RippleUGC-wt-crosspost2).

OWNER (verbatim): "If cross-posting to Facebook is on the UGC deal page, why is it not enabled on the slideout? Make sure it's aligned with the setting on the UGC deal page on the slideout and in the flow as well. If it's on by default for the UGC on the UGC deal page, then on the slideout, for every post, it should be automatically on. I should be able to turn it off as well if I want it disabled on a per-post basis. You need to make it a toggle, not like this checkbox thing. For the YouTube title for the boosted posting thing, make sure everywhere that it syncs with the caption"

ROOT CAUSE (Facebook): app/posts/create/page.tsx:1009-1035 drops boostedFacebookCrosspost before PlannerSlideout. Then SwelloInstagramSettings.tsx:21-23 seeds false and the slideout saves an explicit false (PlannerSlideout.tsx:2805). Inherit fills NULL only, so the false sticks.
ROOT CAUSE (YouTube): the slideout sends title "" (PlannerSlideout.tsx:2786). The consent checkbox freezes the title (PlannerSlideout.tsx:5576, ComposerPlatformsStep.tsx:409). Drive seeds native YouTube that the snapshot refuses (target-seeds.ts:76-83, schedule-snapshot.ts:78).

== ONE RULE FOR BOTH FIELDS ==
NULL on the target means "follow". A value means "this post's own choice".
- PostTarget.igFacebookCrosspost NULL = follow the UGC deal. It is resolved ONCE, inside authorizeSwelloSchedule's transaction, to (deal ON) AND (Page linked). That is the existing formula in boosted-facebook-crosspost.ts:65.
- PostTarget.youtubeTitle NULL on a Swello YouTube target = follow the caption. The snapshot resolves it to resolveYouTubeTitle({caption: post.description, videoName: video.filename}) || "Untitled" (lib/planner/youtube-title.ts:78). This is the caption flattened to one line and cut to 100 at a word boundary, else the filename without its extension. No hashtags are added.
- The client stores a Facebook choice only when it differs from the deal's effective value. A title equal to the caption-derived title is stored as NULL.

== SCHEMA / MIGRATION ==
None. Change doc-comment text only:
- prisma/schema.prisma:1483-1485 -> "Deal default for boosted Instagram targets. A post not yet sent to Swello follows it unless the post has its own choice."
- prisma/schema.prisma:2820 -> "Null = follow the UGC deal (resolved at Swello authorization). A boolean is this post's own choice."
Run `npx prisma validate`. No migration file.

== CHOKE POINTS ==
Facebook, server: lib/swello/authorization.ts, inside the $transaction at line 126.
1. Extract lines 127-147 into a local `prepare()`. It runs the snapshot, the video hash check, lead time, the transport read, caption, media expiry and bodies, and returns {source, fullSource, bodies, current}. Run it once.
2. Keep lines 148-163 unchanged: the SwelloOperation lock, prior, the credit account and its lock, the kill switch and funding.
3. Then add:
   if (!prior.length && funding.refundableCredits === 0 && await inheritBoostedFacebookCrosspostForNewTargets(tx, { scheduledPostId: input.scheduledPostId, userId: input.userId, createdPost: true }) > 0) ({ source, fullSource, bodies, current } = await prepare());
4. buildSwelloBillingAllocation(source.targets) (line 164) then runs on the rebuilt source.
Why this placement:
- The first snapshot already holds User->Campaign->Post->PostTarget->SwelloAccountMapping locks (schedule-snapshot.ts:32-34, 48; operation-journal.ts:65-70). The rebuild re-locks rows this transaction already holds, so it never waits.
- The deal writer locks User->Campaign in the same order (boosted-facebook-crosspost.ts:26-27).
- `!prior.length` keeps a replay's hash identical.
- `refundableCredits === 0` keeps pre-funded legacy posts Instagram-only at their historic price (authorization.ts:199-203). Without it, Facebook would go out unpaid.
Also in lib/connected-account/boosted-facebook-crosspost.ts:
- Make inherit return the number of rows it stamped (sum the updateMany counts at line 66).
- Rewrite the docblock at lines 43-47 to say: called only by authorizeSwelloSchedule, after the snapshot locks.
- Keep the guards at lines 57-61. They already allow null/SWELLO_PENDING and skip SWELLO-owned, handoff and unmapped rows.

Facebook, client:
- previewsFacebookCrosspost (batch-post-settings.ts:58-61) is the only reader of the effective value, for display and price.
- SwelloInstagramSettings is the only control. Its 4 call sites are ComposerPlatformsStep.tsx:422, PlannerSlideout.tsx:4125 and 5614, and DriveAutoPostSettings.tsx:2428.

YouTube, server:
- Read: buildSwelloScheduleSnapshotInTx derives the title (schedule-snapshot.ts:75, 93).
- Write: youtubeTargetFields normalizes (lib/swello/youtube-settings.ts:16-23).
YouTube, client: resolveYouTubeTitle for the displayed title everywhere.

== U1 SERVER CHANGES ==
1. authorization.ts and boosted-facebook-crosspost.ts as above.
2. Stop stamping at creation. Delete the four creation-time inherit calls:
   - lib/scheduling/create.ts:72-74, 81, 90 (remove the `inherit` closure; keep the callerExplicit check at 83-87 as is)
   - app/api/posts/[id]/route.ts:4510, 4513-4516 (`creatingFirstTargets` plus inherit)
   - worker/index.ts:6234-6237
   - lib/drive/recover-targetless-shells.ts:426
   Remove imports that are no longer used.
3. lib/swello/schedule-snapshot.ts:
   - Import resolveYouTubeTitle.
   - For a swelloYouTube target: title = target.youtubeTitle?.trim() ? target.youtubeTitle : (resolveYouTubeTitle({ caption: post.description, videoName: video.filename }) || "Untitled").
   - Refuse only when the stored title is > 100. Emit `title` for every swelloYouTube target.
   - Non-Swello YouTube is unchanged: title only when non-null (line 93).
   - Hash safety: a swelloYouTube target with a blank title was refused before, so no existing stamp contains one. Every existing stamp still hashes the same.
4. lib/swello/youtube-settings.ts:
   - line 8: SWELLO_ACCOUNT_DEFAULTS `title` becomes `.optional()`. Native stays required.
   - youtubeTargetFields(value, sources: { caption?: string|null; videoName?: string|null }), with sources REQUIRED so every caller must pass it. In SWELLO mode: youtubeTitle = value.title && value.title !== resolveYouTubeTitle(sources) ? value.title : null.
   - Native is unchanged.
   - Callers: app/api/posts/route.ts:757 (the request description and the video read at :398) and app/api/posts/[id]/route.ts:4111, 4378, 4734. For these, use the description in the body, else post.description, plus the filename of post.videoId's video.
5. app/api/posts/[id]/route.ts:4288: keep the kids check. Drop `!prior.youtubeTitle ||`. Carry `{ mode: "SWELLO_ACCOUNT_DEFAULTS", ...(prior.youtubeTitle ? { title: prior.youtubeTitle } : {}), madeForKids: false }`.
6. lib/drive/target-seeds.ts:65-83, YOUTUBE branch:
   - When folder.premiumRail: if folder.youtubePrivacy === "public" && folder.youtubeMadeForKids === false, push { connectedAccountId, status, swelloUseAccountDefaults: true, youtubeMadeForKids: false }. No title, privacy or category, so it follows the caption. Otherwise console.warn(`${label} Skipping YouTube @${username}: boosted posting is public and not made for kids. Set that in the Drive folder settings.`) and continue.
   - The normal rail is unchanged (category '24').
7. DO NOT write a repair script. The integrator ships the 17-row YouTube consent repair as a separate data-migration PR AFTER this change is live on Railway and Vercel (ordering: see EXISTING PENDING TARGETS).

== U2 CONTROLS, COMPOSER, BATCH, DRIVE PANEL ==
1. components/posts/SwelloInstagramSettings.tsx:
   - Delete the self-seed effect (lines 21-23).
   - Replace Checkbox with `Switch` from @/components/shadcn/switch (the same one as BoostedAccountCards.tsx:83, 200-207).
   - effectiveDefault = defaultFacebook && facebookAvailable. checked = typeof value === "boolean" ? value : effectiveDefault.
   - Render it whenever `available`, not only when value !== null.
   - onCheckedChange(next) -> onChange(next === effectiveDefault ? null : next).
   - disabled = disabled || !available || (!facebookAvailable && !checked).
   - Keep the `defaultFacebook?: boolean` prop. U3 passes it at its two sites.
2. components/posts/composer/batch-post-settings.ts:
   - line 68: facebookByAccount seeds null (or omit the key).
   - line 80: delete the `=== null -> "swello-consent"` gap. Keep the "swello-facebook" gap for an explicit true without a link.
   - Export facebookChoice(next, account) = next === previewsFacebookCrosspost(null, account) ? null : next.
   - lines 86-87, boosted YouTube: the gap only when the trimmed title is > 100.
   - line 137: `{ mode: "SWELLO_ACCOUNT_DEFAULTS", ...(title ? { title } : {}), madeForKids: false }` with title = youtubeByAccount[id]?.title?.trim().
3. components/posts/composer/NewVideoComposer.tsx:
   - Delete the Facebook seed (lines 2133-2142).
   - resolveYouTube (line 1412) passes the selected video's filename as videoName when it is known, so display matches the server.
4. components/posts/composer/ComposerPlatformsStep.tsx:
   - line 409: the consent onChange only calls onSwelloConsent(a.id, checked). Do NOT write youtubeByAccount.
   - line 422: value = facebookByAccount[a.id] ?? null, defaultFacebook = a.boostedFacebookCrosspost === true, plus linkState.
   - lines 291-300 (picker card): selected = previewsFacebookCrosspost(facebookByAccount[a.id], a); onClick -> onFacebook(a.id, facebookChoice(!selected, a)).
5. components/posts/SwelloYouTubeSettings.tsx:15:
   - Label "Title" (no " *"). Remove `required`.
   - aria-invalid only when the trimmed title is > 100.
   - Helper line: "Uses your caption. Type to change it."
   - "Not made for kids" stays a checkbox.
6. components/posts/DriveAutoPostSettings.tsx:
   - lines 1423-1426: on READY clear, setDriveSwelloInstagram(null) and do NOT set the Instagram reconfirmation (null now means follow the deal). The TikTok reset is unchanged.
   - Boosted rail YouTube note (around 2381): "Each video's title comes from its caption."
   - The save path is unchanged: null sends no Swello instagramSettings, and driveInstagramFields clears to null on premiumRail (lib/swello/drive-settings.ts:31).
7. components/campaigns/BoostedAccountCards.tsx:211 help text: "Boosted Instagram posts also go to the linked Facebook Page. A cross-posted post is charged as 2 platforms. Posts not sent yet use this setting, unless you changed it on the post."

== U3 PLANNER SLIDEOUT AND PAGE ==
Facebook:
- app/posts/create/page.tsx:1009-1019 and 1025-1035: add `boostedFacebookCrosspost: a.boostedFacebookCrosspost ?? null`.
- PlannerSlideout.tsx:166: make the field required (`boostedFacebookCrosspost: boolean | null`). tsc then refuses a future dropped map.
- PlannerSlideout.tsx:1321-1330: delete the Instagram seed block (state stays null = follow).
- Add local isPreSend(t) = t.status === "SCHEDULED" || t.status === "PENDING_APPROVAL", and fbOn(t) = isPreSend(t) ? previewsFacebookCrosspost(t.igFacebookCrosspost, existingInstagramAccount(t.connectedAccount.id) ?? { boostedFacebookCrosspost: null, swelloFacebookCrosspostAvailable: false }) : t.igFacebookCrosspost === true.
- Use fbOn at line 1272 (existingBillablePlatforms), line 3959 (the Facebook row) and line 4170. Summary copy: `Boosted posting · standard Reel · ${fbOn ? "Facebook on" : "Instagram only"}`, plus " · UGC deal setting" when the target is NULL.
- line 4111: keep the seed `t.igFacebookCrosspost ?? null`.
- line 4125: pass defaultFacebook={existingInstagramAccount(t.connectedAccount.id)?.boostedFacebookCrosspost === true}.
- line 1844 is unchanged: null sends the native shape, which stores NULL on a boosted post (instagram-settings.ts:21; route.ts:4113, 4747).
YouTube:
- line 5576: title = youtubeSettingsByAccount[acc.id]?.title ?? resolveYouTubeTitle({ caption: description, videoName: <the slideout's picked/persisted video filename, e.g. persistedVideoFilename> }). The consent onChange only sets swelloYouTubeByAccount.
- lines 2636-2642: use the same resolved title. The Swello branch requires consent and title <= 100 only.
- line 2786: send that same title, trimmed, and omit it when empty.
- line 4074: Edit seed is `target.youtubeTitle ?? resolveYouTubeTitle({ caption: existingPost.description, videoName: existingPost.video?.filename })`.
- line 4075: the read-only line shows the stored title, else `${derived} · from caption`.
- handleSaveYouTube (around 1766-1770): allow an empty title and send `title` only when it is non-empty.

== EXISTING PENDING TARGETS ==
- 17 pending boosted Drive posts (1 creator, IG NULL): under U1 they stamp ON at authorization (deal ON, Page linked). They are blocked today by the native YouTube seed. The U1 repair script fixes that (1 column, 17 rows).
- ORDER MATTERS. The retry sweep runs on Railway every 2 min (worker/index.ts:4460-4464). If the repair runs before U1 is live on Railway, they authorize Instagram-only, and Swello cannot PATCH facebook_crosspost after that.
- Deadline: authorize before 2026-10-13 ~10:00Z. The first post is at 14:00Z, and retry-pending-drive.ts:63-66 fails it at under 3h.
- 0 pending explicit-false targets exist. Nothing to clear.
- Both boosted Drive folders are NULL, so they follow the deal.
- Sent targets are unchanged.
- The owner's blank draft cmv5jxf350003lb0632d8ombw has 0 targets and a past time. It needs a new time; then its targets follow the deal.
- The 2 non-Drive pending boosted YouTube targets keep their stored titles. No backfill.

== BILLING SAFETY ==
- One decision point: stamp, snapshot, billing (billing-allocation.ts:13-16), debit (authorization.ts:196-198) and request bodies (authorization.ts:61, 144) all come from the same rebuilt source, in one transaction. What is charged is what is sent.
- The claim rebuild (authorized-claim.ts:78-81) reads the stamped boolean. A later deal toggle cannot change it, because inherit skips non-NULL and SWELLO-owned posts. No new SOURCE_CHANGED.
- A replay never stamps. Pre-funded and partly-funded posts never stamp. Exempt users are unfunded either way.
- Preview and charge use the same formula. If the deal flips between preview and authorization, the charge follows the deal at authorization (±0.5 per IG target). A short balance gives CREDIT_REFUSED -> BLOCKED, and the sweep retries. Nothing is sent at an unpaid price.
- The 17 repaired posts cost 1.5 credits each instead of 1.0 (+8.5 total). The balance is 90.
- YouTube title changes have no price effect.

== EXPLICIT-INTENT READERS (all unchanged unless noted) ==
- instagram-settings.ts:39-42: the definition.
- create.ts:83-87: reads caller-written values. Removing inherit removes its ordering hazard.
- enqueue.ts:192-195, 218, 221: boosted short-circuits on premiumRail; premiumRail never takes the legacy rail.
- messaging/index.ts:801-806: `!explicit && !premiumRail`.
- posts/[id]/route.ts:5098-5102 and 3530-3533: premiumRail short-circuit.
- posts/[id]/route.ts:4332-4337: carries prior booleans; NULL stays NULL.
- posts/[id]/route.ts:4441-4447: refuses mid-edit boolean changes only.
- recover-scheduled.ts:281-286: the CAS needs publishTransport null and a matching publishJobId; new boosted rows have neither.
- drive-settings.ts:69-83 and worker/index.ts:6150-6157: act only on a boolean folder value.
- worker/index.ts:6239-6243 (NOTE): boosted Drive YouTube seeds now count as persisted consent. A non-held row reserves SWELLO_PENDING in this transaction, the same as Swello TikTok today.
- schedule-snapshot.ts:73-74: boolean IG -> facebookCrosspost.
- transport-selection.ts:21: never reads the value.
- drive-watch/route.ts:661, 1225: equality CAS guards.

== COPY ==
- IG switch label: "Also post to Facebook".
- IG helper: "Uses the UGC deal setting." while following; "This post only." for an override.
- Unavailable: keep "Facebook crossposting is unavailable for this account. Your saved choice has not changed."
- YouTube: label "Title"; helper "Uses your caption. Type to change it."; read-only line "<title> · from caption".
- Slideout toasts: "Confirm the video is public and not made for kids." and "Keep the YouTube title to 100 characters or fewer."
- Drive: "Each video's title comes from its caption."
- Deal page: see U2.7.

== TESTS TO DEMAND ==
U1:
- New lib/swello/__tests__/authorization-facebook-follow.test.ts, mocked like authorization-billing.test.ts:
  (a) inherit is called once, AFTER the first snapshot call (assert mock call order), and the snapshot is rebuilt;
  (b) a stamped NULL IG target with deal ON and the Page linked bills 2 platforms and the body has facebook_crosspost true;
  (c) inherit returning 0 means one snapshot build;
  (d) a replay does not call inherit;
  (e) refundableCredits > 0 does not call inherit, and required = 0.5 x targets.
- Add an inherit mock to authorization-billing, authorization-platforms, admin-unfunded-authorization and confirmation-authorization.
- boosted-facebook-crosspost.test.ts: inherit returns its count; the guards still hold.
- create-boosted-facebook-inherit.test.ts, rewritten: creation leaves boosted IG NULL; a caller-written value still throws on failed selection.
- PATCH tests: blank-draft first targets stay NULL; a NULL prior Swello YouTube title carries without throwing.
- schedule-snapshot.test.ts:
  - Swello YouTube with a NULL title -> the flattened description;
  - an empty description -> the filename without its extension;
  - a stored title is kept;
  - > 100 is still refused;
  - the existing tests at :108-110 (bare YouTube, no title) and :131-136 (category refusal) are unchanged.
- youtube-settings.test.ts: Swello mode with no title parses; a title equal to the derived one -> NULL; a different title is kept; native is unchanged.
- target-seeds.test.ts:
  - boosted, public, kids=false -> a Swello seed with no title, category or privacy;
  - unlisted, or kids null/true -> skipped with a warning;
  - normal rail unchanged.
- One unit test: a boosted Drive seed passes buildSwelloScheduleSnapshotInTx.
- Worker Drive tests: no IG stamp on import.
- Integration (integration/swello-authorization.integration.test.ts via `npm run test:integration:pg:local`): a NULL IG target with deal ON and the Page linked is stamped true. Toggling the deal OFF between authorization and claim still validates the claim. If Docker is unavailable, say "not run".
U2:
- New swello-instagram-switch.test.tsx:
  - role="switch", no checkbox;
  - null + default ON -> checked, and no onChange on mount;
  - click -> onChange(false);
  - false + default ON, click -> onChange(null);
  - null + default OFF, click -> onChange(true);
  - Page unlinked -> off and disabled.
- Update swello-instagram-unavailable-copy.test.tsx:13-24 (no onChange on mount).
- batch-post-settings.test.ts:
  - the seed is null;
  - null gives no gap;
  - null + deal ON + linked costs 2 platforms;
  - null is not serialized;
  - an empty boosted YouTube title gives no gap and sends no title;
  - > 100 gives a gap.
- premium-rail-composer-wiring.test.tsx: tick and untick "Not made for kids", then edit the caption -> the title follows. The picker card and the switch show the same value, and flipping one flips the other.
- drive-swello-instagram.test.tsx: an untouched save sends no Swello entry; a READY clear asks for no Instagram reconfirmation.
- boosted-facebook-crosspost-switch.test.tsx: the new deal copy.
U3:
- planner-slideout-swello-instagram.test.tsx, with an account where deal=true and the Page is linked:
  - a new post -> switch ON; an untouched submit sends the native IG shape; toggled off sends {mode:"SWELLO",facebookCrosspost:false};
  - blank-draft mode (0 targets) -> switch ON;
  - an existing post with a NULL target -> the edit switch is ON, and Save sends the native shape;
  - the price label counts Facebook.
- New planner-slideout-youtube-title.test.tsx (rebuild the reader's deleted repro):
  - caption "Hello world caption" -> the box shows it, and the POST entry passes youtubeCreateSettingsSchema with no empty title;
  - a consent toggle, then a caption edit -> the title follows;
  - a blank draft with an empty caption and video "clip-3.mp4" -> "clip-3";
  - an existing post with a NULL title -> "· from caption".
- tsc passes with the required slideout field.

== GATE AND PROOF (integrator, once, foreground) ==
1. Forward-merge origin/main.
2. Run `NODE_OPTIONS=--max-old-space-size=5120 npx tsc --noEmit`.
3. Run `NODE_OPTIONS="--no-experimental-webstorage --max-old-space-size=5120" npx vitest run` (the full suite). Read the `Tests` and `Errors` lines.
4. Screenshot and Read each of these, deal ON:
   - slideout new post: switch ON;
   - blank draft: switch ON, and the title shows the caption or the filename;
   - existing-post edit with a NULL target: ON;
   - the composer IG card and picker card;
   - the Drive panel.
   Name each state you saw.

== DEPLOY AND OPS ==
1. Do the merge.
2. Wait for the Vercel ripple-ugc check.
3. Confirm the Railway worker services run the merged SHA.
4. Run the repair script as a dry run (expect 17), then with --apply.
5. Within about 5 min, run SELECT checks on the 17 posts:
   - 34 SwelloOperations;
   - IG igFacebookCrosspost=true;
   - 1.5 credits debited per post;
   - no BLOCKED UNSUPPORTED_SETTINGS.

== KNOWN LIMITS / DEFERRED ==
- Post-send YouTube title sync is DEFERRED. Blocker: once Swello owns a post, caption edits go to Swello as caption only (lib/swello/remote-edit.ts:20, 105). Our client schema accepts a PATCH `title` (client.ts:53), but its effect is not confirmed by readback, and remote-edit sends one shared patch to all schedules.
- SWELLO_PENDING posts refuse settings edits (PostTransportOwnedError, posts/[id]/route.ts:1640, 4700). Unchanged.
- The planner reads /api/campaigns once (page.tsx:351), so a deal toggle made in another tab shows late in the slideout. The server still decides at authorization.
- BatchPostPanel is unused and not touched.
- Native-rail YouTube titles are unchanged.

== PRODUCT DECISIONS (adopted by the orchestrator) ==
- NULL means 'follow the UGC deal' until the post is sent to Swello. This reverses the old rule 'copied onto each NEW target; never rewrites existing posts' (schema.prisma:1484; boosted-facebook-crosspost.ts:44). Recommended default: YES. The owner said 'for every post, it should be automatically on'.
- A per-post choice that equals the deal value is stored as NULL, so the post follows the deal again. Only a value different from the deal sticks as an override. Recommended default: YES.
- The 17 pending boosted Drive posts (1 creator, Oct 13-29): run the 1-column YouTube consent repair AFTER U1 is live on Railway and Vercel. They then post to Instagram, Facebook and YouTube at 1.5 credits each instead of 1.0 (+8.5 total; the balance is 90). Recommended default: YES, before 2026-10-13 10:00Z. If U1 is not live by then, run it anyway: an Instagram-only post beats a FAILED one.
- The boosted YouTube title is the flattened caption (else the filename), with no hashtags appended. This matches what the composer already shows. Recommended default: no hashtags appended.
- The YouTube title follows the caption until the user types their own. An empty box, or a title equal to the caption-derived title, means 'follow'. Recommended default: YES.
- YouTube title sync after Swello already owns the post (a caption edit on a scheduled boosted post): DEFER. Blocker: Swello PATCH title is not confirmed by readback, and remote-edit sends one shared patch. Recommended default: defer; schedule one live check next.
- The composer keeps both Facebook controls (the picker card and the settings-card switch), bound to the same value. Recommended default: keep both.
- 'Not made for kids' stays a checkbox, because it is a confirmation, not a setting. The owner's toggle ask named Facebook. Recommended default: keep it as a checkbox.
- The Drive folder Instagram value is NULL = follow the deal. Clearing the READY folder no longer forces an Instagram reconfirmation. Recommended default: YES.
- A boosted Drive YouTube post needs the folder set to public and not made for kids. Otherwise YouTube is skipped with a log, as it is today when the folder has no YouTube settings. Recommended default: YES.
- A pre-funded legacy post is never stamped at authorization: it stays Instagram-only at its historic price, so Facebook never goes out unpaid. Recommended default: YES.

== UNIT BRIEFS ==
# U1-server (risk: High: this is the money path. A wrong placement deadlocks (a PostTarget write before the parent locks), strands paid intents with SOURCE_CHANGED (a hash drift on existing stamps), or sends Facebook unpaid (stamping a pre-funded post). The YouTube derivation must stay limited to Swello targets with a blank title, a case that was refused before. Removing creation-time inherit changes four writers. Their tests must flip from 'stamped at creation' to 'NULL until authorization'.)
Server side of both features. Base origin/main b4982a1eb.

FACEBOOK:
- In lib/swello/authorization.ts, extract lines 127-147 into a local prepare() (snapshot, video hash, lead, transport read, caption, media, bodies) and run it once. After funding is read at line 163, add: `if (!prior.length && funding.refundableCredits === 0 && await inheritBoostedFacebookCrosspostForNewTargets(tx, {scheduledPostId, userId, createdPost:true}) > 0)` then re-run prepare(). Billing at line 164 runs on the rebuilt source.
- Never call inherit before the first snapshot call: the snapshot takes the locks itself (schedule-snapshot.ts:32-34, 48).
- inherit (lib/connected-account/boosted-facebook-crosspost.ts) returns the count it stamped. Rewrite its docblock.
- Delete the creation-time inherit calls at lib/scheduling/create.ts:72-74, 81, 90; app/api/posts/[id]/route.ts:4510, 4513-4516; worker/index.ts:6234-6237; lib/drive/recover-targetless-shells.ts:426.

YOUTUBE:
- schedule-snapshot.ts: a Swello YouTube target with a blank title gets resolveYouTubeTitle({caption: post.description, videoName: video.filename}) || 'Untitled'. Refuse only when a stored title is > 100. Non-Swello YouTube is unchanged.
- youtube-settings.ts: SWELLO-mode title becomes optional. youtubeTargetFields(value, sources) takes sources as required and stores NULL when the title is missing or equals the derived title. Update the callers at posts/route.ts:757 and posts/[id]/route.ts:4111, 4378, 4734.
- posts/[id]/route.ts:4288: carry a NULL prior title instead of throwing.
- lib/drive/target-seeds.ts YOUTUBE branch: when premiumRail and the folder is public with kids=false, seed {swelloUseAccountDefaults:true, youtubeMadeForKids:false} with no title, category or privacy. Otherwise warn and skip. The normal rail is unchanged.

SCHEMA: change the prisma/schema.prisma doc comments at 1483-1485 and 2820 only. No migration. Run `npx prisma validate`.

SCRIPT: add scripts/repair-boosted-drive-youtube-consent.ts. Dry-run is the default; --apply writes. Its WHERE is exactly the one in the spec; it expects 17 and refuses on any other count. It writes before-values JSON for a revert and prints no emails. Do NOT run it against production.

PROOF the verifier must demand:
- The new authorization-facebook-follow.test.ts:
  - mock call order shows inherit after the first snapshot;
  - the rebuilt source bills 2 platforms and the body has facebook_crosspost true;
  - no inherit call on a replay or a pre-funded post.
- Inherit mocks added to the 4 existing authorization unit tests.
- schedule-snapshot cases, with :108-110 and :131-136 unchanged.
- youtube-settings normalization tests.
- target-seeds boosted, skip and normal-rail cases.
- create-boosted-facebook-inherit rewritten so creation stays NULL.
- The integration case via `npm run test:integration:pg:local`, or an explicit 'not run'.
- tsc with a 5120MB heap and the full `npx vitest run` exit 0, with the summary line quoted.
OWNED: lib/swello/authorization.ts, lib/connected-account/boosted-facebook-crosspost.ts, lib/scheduling/create.ts, app/api/posts/[id]/route.ts, app/api/posts/route.ts, worker/index.ts, lib/drive/recover-targetless-shells.ts, lib/drive/target-seeds.ts, lib/swello/schedule-snapshot.ts, lib/swello/youtube-settings.ts, prisma/schema.prisma, lib/swello/__tests__/, lib/connected-account/__tests__/boosted-facebook-crosspost.test.ts, lib/scheduling/__tests__/, lib/drive/__tests__/target-seeds.test.ts, worker/__tests__/drive-instagram-consent.test.ts, worker/__tests__/drive-slot-fill.test.ts, app/api/posts/[id]/__tests__/, app/api/posts/__tests__/, integration/swello-authorization.integration.test.ts

# U2-controls (risk: Medium. Removing the self-seed changes every surface at once. The composer single mode builds its settings from resolved objects (NewVideoComposer.tsx:1475), so the null-gap removal and the serializer change must land together, or boosted posts block with 'swello-consent'. Drive's reconfirmation guard is deliberately narrowed for Instagram only.)
Shared controls, composer, batch and Drive panel. Base origin/main b4982a1eb.

1. SwelloInstagramSettings.tsx:
   - delete the self-seed effect (lines 21-23);
   - use the shadcn Switch the deal page uses (BoostedAccountCards.tsx:83, 200-207);
   - checked = value ?? (defaultFacebook && facebookAvailable);
   - render it whenever available;
   - onCheckedChange(next) emits null when next equals the effective default, else next;
   - disabled when unavailable, or when Facebook is unlinked and the switch is off;
   - keep defaultFacebook optional.
2. batch-post-settings.ts:
   - the seed at line 68 is null;
   - remove the null 'swello-consent' gap at line 80;
   - export facebookChoice(next, account);
   - boosted YouTube gap only when the title is > 100 (lines 86-87);
   - the serializer at line 137 omits an empty title.
3. NewVideoComposer.tsx: delete the Facebook seed (lines 2133-2142). resolveYouTube passes the video filename when known.
4. ComposerPlatformsStep.tsx:
   - the consent onChange at line 409 no longer writes youtubeByAccount;
   - the card at line 422 gets value ?? null and defaultFacebook from the account;
   - the picker card at lines 291-300 uses previewsFacebookCrosspost and facebookChoice.
5. SwelloYouTubeSettings.tsx:
   - label 'Title', not required;
   - aria-invalid only when > 100;
   - helper 'Uses your caption. Type to change it.';
   - the kids control stays a checkbox.
6. DriveAutoPostSettings.tsx:
   - a READY clear sets the Instagram value to null with no reconfirmation (lines 1423-1426);
   - boosted YouTube note: 'Each video's title comes from its caption.'
7. BoostedAccountCards.tsx:211: the new deal help copy from the spec.

PROOF:
- The new swello-instagram-switch.test.tsx: role=switch, no onChange on mount, the null-on-equal rule, unlinked disables.
- Updated swello-instagram-unavailable-copy.test.tsx.
- The batch-post-settings tests.
- The composer test: a consent toggle does not freeze the title; the picker card and switch stay in sync.
- The Drive test.
- The deal copy test.
- Screenshots, Read: the composer IG card ON with the deal ON, the picker card, the Drive panel.
- tsc and the full suite green on this branch.
OWNED: components/posts/SwelloInstagramSettings.tsx, components/posts/SwelloYouTubeSettings.tsx, components/posts/composer/batch-post-settings.ts, components/posts/composer/NewVideoComposer.tsx, components/posts/composer/ComposerPlatformsStep.tsx, components/posts/DriveAutoPostSettings.tsx, components/campaigns/BoostedAccountCards.tsx, components/posts/__tests__/swello-instagram-switch.test.tsx, components/posts/__tests__/swello-instagram-unavailable-copy.test.tsx, components/posts/__tests__/drive-swello-instagram.test.tsx, components/posts/composer/__tests__/, app/campaigns/[id]/__tests__/boosted-facebook-crosspost-switch.test.tsx

# U3-planner (risk: Medium. PlannerSlideout is 5,866 lines with three account sources: campaignAccounts, campaigns[].connectedAccounts and existingInstagramAccount at line 748. The fbOn guard must not show a Facebook row for already-sent targets. Display only; the server decides at authorization.)
Planner slideout and page maps. Build on U2's branch: its tests render U2's switch.

FACEBOOK:
- app/posts/create/page.tsx:1009-1019 and 1025-1035: forward `boostedFacebookCrosspost: a.boostedFacebookCrosspost ?? null`.
- PlannerSlideout.tsx:166: make the field required.
- Delete the IG seed block at lines 1321-1330.
- Add fbOn(t): for a pre-send target (SCHEDULED or PENDING_APPROVAL) it is previewsFacebookCrosspost(t.igFacebookCrosspost, existingInstagramAccount(id)), else === true. Use it at lines 1272, 3959 and 4170, with ' · UGC deal setting' when the target is NULL.
- Pass defaultFacebook at line 4125. Keep the seed at line 4111 and the save at line 1844.

YOUTUBE:
- The create form at line 5576 shows youtubeSettingsByAccount title ?? resolveYouTubeTitle({caption: description, videoName: the picked/persisted filename}). The consent onChange only sets swelloYouTubeByAccount.
- Validation at 2636-2642 uses the same value and checks only consent and > 100.
- The body at 2786 sends that title trimmed, or omits it.
- The existing-post Edit seed (4074) and read-only line (4075) use the derived title ('· from caption').
- handleSaveYouTube (around 1766-1770) allows an empty title and sends one only when non-empty.

PROOF:
- planner-slideout-swello-instagram.test.tsx, deal=true and the Page linked:
  - a new post shows switch ON; an untouched submit sends the native IG shape; off sends {mode:'SWELLO',facebookCrosspost:false};
  - blank-draft mode is ON;
  - an existing NULL target's edit is ON, and Save sends the native shape;
  - the price counts Facebook.
- The new planner-slideout-youtube-title.test.tsx:
  - 'Hello world caption' is shown and sent, and passes youtubeCreateSettingsSchema;
  - after a consent toggle, the title follows a caption edit;
  - a blank draft with an empty caption and clip-3.mp4 shows 'clip-3';
  - an existing NULL title shows '· from caption'.
- tsc catches a dropped map.
- Screenshots, Read: slideout new, blank draft and edit states with the deal ON.
- Full gate green.
OWNED: components/posts/PlannerSlideout.tsx, app/posts/create/page.tsx, components/posts/__tests__/planner-slideout-swello-instagram.test.tsx, components/posts/__tests__/planner-slideout-youtube-title.test.tsx
