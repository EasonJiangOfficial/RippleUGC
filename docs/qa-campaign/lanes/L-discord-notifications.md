# L-discord-notifications — 7 findings to fix

B0 / S7 / M0

## Files this lane OWNS (no other lane may touch them)

- `lib/discord/creator-join-gate.ts`
- `lib/discord/membership.ts`
- `lib/discord/provisioning.ts`
- `lib/discord/rest.ts`
- `lib/editor/notifications.ts`
- `lib/editor/request-emails.ts`
- `lib/editor/requests.ts`
- `lib/editor/withdrawal-notify.ts`
- `lib/email/outbox.ts`
- `worker/email-outbox.ts`

---

## 1. [SERIOUS] the email outbox crash-orphan re-claim keys on createdAt, not on claim time, so two drains DOUBLE-SEND an aged backlog

**Symptom:** A row older than SENDING_STALE_MS (10 min) that drainer A has just flipped PENDING->SENDING is treated as a crash orphan by drainer B in the same instant, and both send. A backlog older than ten minutes is duplicated wholesale; on a withdrawal or payout mail that is a duplicate money notification.

**Cause:** lib/email/outbox.ts:191-247 — the re-claim updateMany matches {status: SENDING, createdAt < now - SENDING_STALE_MS}. createdAt is when the mail was ENQUEUED, not when a drainer claimed it, so the per-row CAS protects only rows younger than the stale window.

**Invariant:** A crash-orphan re-claim must key on when the row was CLAIMED (a claimedAt/sendingSince column), never on when it was created; otherwise the staleness test is satisfied the moment a backlog forms.

**Repro:** Lane workers_crons (lane DB), injected provider, no network. scripts/qa/infra/qa.sh vitest -c vitest.qa.config.ts __tests__/qa/workers-crons/f6-outbox-stale-claim-double-send.db.test.ts — seeds rows aged 11 minutes and runs two drainOutbox() calls concurrently against a provider that sleeps; the aged batch is double-sent while the FRESH-row control stays single-send. Reproduced 2026-09-05.

**Failing test:** __tests__/qa/workers-crons/f6-outbox-stale-claim-double-send.db.test.ts

---

## 2. [SERIOUS] The outbox's atomic claim is not atomic against an aged row: two drainers both send it

**Symptom:** One business event, one messageKey, one row — delivered twice. Resend's Idempotency-Key hides it, but the SES fallback has no idempotency at all, so the moment Resend is systemically down and the chain rides SES (the documented degraded mode) it is a real second delivery. Withdrawal-request and withdrawal-settled mail rides this outbox, so the duplicate is a second 'you were paid' message.

**Cause:** lib/email/outbox.ts:243-253 (select) and :267-281 (claim) share a predicate keyed on createdAt, which the claim does not move; EmailOutbox has no updatedAt/claimedAt column (:189-192). worker/email-outbox.ts:53-54 (stalledInterval 5 min, maxStalledCount 2) is what re-runs a live tick.

**Invariant:** 'updateMany returns count===1 only for the single drainer that won the row; everyone else gets count===0 and must skip it — no provider call, no double-send' (lib/email/outbox.ts:261-266).

**Repro:** Lane discord_notifications, db ripplev2_qa_discord_notifications, WORKER_ROLES=housekeeping, no stub knobs. Insert one EmailOutbox row PENDING with createdAt = now - 20 min (a real backlog: a replica without RESEND_API_KEY skips the drain, outbox.ts:223-237). Call drainOutbox twice with an injected provider chain where Resend answers definite-failure/systemic and SES records its calls and holds the first open. Both drains claim the row (count===1 each) and both call SES. Run: scripts/qa/infra/qa.sh vitest -c vitest.qa.config.ts __tests__/qa/discord-notifications/dn-01-outbox-stale-sending-double-send.test.ts -> sesCalls has 2 entries with the same messageKey.

**Failing test:** __tests__/qa/discord-notifications/dn-01-outbox-stale-sending-double-send.test.ts

---

## 3. [SERIOUS] An outbox row parked UNKNOWN has no reconciliation surface anywhere in the app

**Symptom:** The ambiguous branch is correct — the provider may have accepted before the timeout, so falling through to SES would double-send — but the recovery it promises does not exist. drainOutbox selects only PENDING and stale-SENDING, so an UNKNOWN row is never re-picked; it is as terminal as FAILED. Nothing under app/ reads EmailOutbox except the Resend bounce webhook, which only writes.

**Cause:** lib/email/outbox.ts:535-561 writes UNKNOWN and alerts; :244-253 never re-selects it; no admin route or page reads the model.

**Invariant:** 'NEVER FALL THROUGH ON ambiguous… UNKNOWN rows are reconciled by a human' (lib/email/outbox.ts:26-28, :460, :535-538) — the first half holds, the second half has no implementation.

**Repro:** Lane discord_notifications, db ripplev2_qa_discord_notifications, WORKER_ROLES=housekeeping, no stub knobs. Insert one PENDING EmailOutbox row keyed editor-withdrawal-settled:qa-dn11-request:dn11@qa.local and drain it with an injected chain whose Resend returns {status:'ambiguous'} and whose SES throws if reached. Result: unknown 1, row status UNKNOWN, SES never called; a SECOND drain returns {sent:0, unknown:0, retried:0} (never re-selected). Then walk app/** for emailOutbox.findMany|findFirst|findUnique|count|groupBy -> zero files.

**Failing test:** __tests__/qa/discord-notifications/dn-11-unknown-outbox-rows-have-no-reconciliation-path.test.ts

---

## 4. [SERIOUS] The join gate tells the creator their channels failed while the sweep is actively self-healing the row

**Symptom:** A guild-wide 403 (the bot loses MANAGE_CHANNELS) parks members at failedAttempts 5. The sweep un-parks such a row on sight and retries it every ten minutes; the creator-facing gate still reads failedAttempts >= 5 and reports a terminal failure. failedAttempts is only reset inside the success path, so the wrong copy stands for the whole outage and for the window between the permission being restored and the next SUCCESSFUL tick.

**Cause:** lib/discord/creator-join-gate.ts:335-337 restates the parked condition as `row.failedAttempts >= MAX_PROVISION_ATTEMPTS` without the guild-wide exemption lib/discord/provisioning.ts:803-816 applies; the comment above it is the older reading of the code it cites.

**Invariant:** 'THE DONE-CONDITION IS DERIVED FROM THIS, NEVER RESTATED' (lib/discord/provisioning.ts:320-323), applied to the PARKED condition.

**Repro:** Lane discord_notifications, db ripplev2_qa_discord_notifications, WORKER_ROLES=housekeeping, no stub knobs. Seed one DiscordMemberProvision row in the state the owner-observed 2026-08-23 incident produced: guildId = DISCORD_COMMUNITY_GUILD_ID, a snowflake, failedAttempts 5, lastError exactly 'forbidden: [HTTP 403] Missing Permissions' (the string recordFailure writes), lastSeenAt now, neither channel column set. Then: isGuildWideFailureKind(failureKindOf(lastError)) === true (the sweep will retry it) while resolveCreatorChannelState(snowflake) === 'failed'.

**Failing test:** __tests__/qa/discord-notifications/dn-08-join-gate-says-failed-while-the-sweep-retries.test.ts

---

## 5. [SERIOUS] A failed channel create books its role writes as zero, so one provisioning tick's role writes are unbounded

**Symptom:** provisionMemberChannels reconciles the member's role first (up to a DELETE plus a PUT) and reports the cost back so the tick can spend a 50-write budget across the listing. The channel-create failure branch omits roleWrites, so `roleWrites += result.roleWrites ?? 0` books them as zero and the remaining budget stays at 50 for every member. On a guild where every create fails 'unavailable' — a category at Discord's 50-channel ceiling, a 5xx, a network throw, all folded into one kind at lib/discord/rest.ts:229-233 — the tick does NOT break (only rate_limited/unauthorized/forbidden do) and walks the whole listing spending unaccounted writes.

**Cause:** lib/discord/provisioning.ts:942-945; the accumulator is at :1356-1364. Every other post-role exit reports it (:751-757 already, :799 already, :810-816 parked, :856-864, :877-887, :898-906).

**Invariant:** 'STEADY STATE IS ZERO WRITES' for role reconciliation (lib/discord/provisioning.ts:498-508) and the tick-wide MAX_ROLE_WRITES_PER_TICK budget that bounds it — the exact hammering lib/discord/membership.ts:201-215 exists to prevent.

**Repro:** Lane discord_notifications, WORKER_ROLES=housekeeping. The lane's Discord stub has ONE global status knob, so it cannot fail a channel create while still answering role writes — the combination this needs — and the defect is therefore asserted on the return shape the tick's accumulator reads: take the body of provisionMemberChannels after `reconcileMemberRole` and check every `return { status: ... }` for roleWrites. Run: scripts/qa/infra/qa.sh vitest -c vitest.qa.config.ts __tests__/qa/discord-notifications/dn-10-role-write-budget-is-not-spent-on-a-failed-member.test.ts -> exactly one silent exit, `return { status: "failed", failure: created.failure, editorRoleGranted };`.

**Failing test:** __tests__/qa/discord-notifications/dn-10-role-write-budget-is-not-spent-on-a-failed-member.test.ts

---

## 6. [SERIOUS] An unreadable payout destination silences every withdrawal channel, including the address-free admin inbox row

**Symptom:** An editor's withdrawal request commits and NOBODY is notified: no admin inbox row, no admin e-mail, no owner Discord ping, no nudge in the editor's own room. One console.error is the whole trace. A single ENCRYPTION_KEY rotation puts every open request into this branch at once.

**Cause:** lib/editor/withdrawal-notify.ts:165-189 — the decrypt failure returns DESTINATION_UNREADABLE before notifyAdminsInApp (:257-270), before the editor-room nudge (:195-208) and before the owner ping. The stated reason ('No address means nothing useful to ping WITH') is sound for the channels that carry the address, but the very next block documents the admin in-app row as 'MASKED-FREE by design: it carries no address at all'.

**Invariant:** A money request always reaches a human through at least one channel that does not need the destination — the in-app row is documented as exactly that ('the fallback signal when no recipient address resolves', :255-257).

**Repro:** Lane discord_notifications, db ripplev2_qa_discord_notifications, WORKER_ROLES=housekeeping, no stub knobs. Seed one ADMIN user and one editor user, then call notifyOwnerOfWithdrawalRequest({requestId:'qa-dn05-request', editorUserId, editorName, editorEmail, amountCents:5000, requestedAt, paypalEmailCiphertext:'v1:rotated:ciphertext-that-no-longer-decrypts'}) — what a rotated ENCRYPTION_KEY leaves on an already-written row. Result: {notified:false, reason:'DESTINATION_UNREADABLE'} and ZERO Notification rows for the admin.

**Failing test:** __tests__/qa/discord-notifications/dn-05-unreadable-destination-notifies-nobody.test.ts

---

## 7. [SERIOUS] After a revision, the creator is never told their edit is ready a second time — both channels dedupe to silence

**Symptom:** Deliver -> the creator requests a revision -> the editor delivers again. The second delivery produces no in-app row, no e-mail and no badge. The creator is left refreshing the page they were promised a notification about, on the one transition they are actively waiting for.

**Cause:** lib/editor/notifications.ts:729 keys the inbox row `edit-request-delivered:${editRequestId}` and lib/editor/request-emails.ts:521-522 keys the mail the same way with the reason written down — 'Delivery is terminal, so the request id alone is a complete key'. Delivery is not terminal on this rail: revisions are unlimited and free (owner 2026-08-14, quoted at prisma/schema.prisma:8379) and deliverEditRequest calls the notifier on every delivery (lib/editor/requests.ts:1580-1582). The sibling named rail already keys delivery `editor-delivery:<post>:<revisionCount>`, and EditRequest._count.revisions is available here too.

**Invariant:** One notification per transition the creator is waiting on.

**Repro:** Lane discord_notifications, db ripplev2_qa_discord_notifications, WORKER_ROLES=housekeeping, no stub knobs. Seed a creator, an editor and one EditRequest in DELIVERED. Call notifyCreatorRequestDelivered(req) (delivery 1); create an EditRequestRevision revisionNumber 1 and flip the request CLAIMED then DELIVERED again with a new deliveredAssetPath; call notifyCreatorRequestDelivered(req) (delivery 2). Result: 1 Notification of type EDIT_REQUEST_DELIVERED and 1 EmailOutbox row with messageKey creator-request-delivered:<req>, not 2.

**Failing test:** __tests__/qa/discord-notifications/dn-06-second-delivery-is-deduped-into-silence.test.ts

---

