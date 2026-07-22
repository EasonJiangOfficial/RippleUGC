# Wise Payouts — Production Launch Design

**Date:** 2026-07-21
**Status:** Awaiting owner review
**Owner decisions this design encodes:**

1. Payouts are **never time-scheduled**. Money moves only when an authorized brand owner explicitly closes a pay cycle.
2. A cycle with a **ready payout rail** (Wise or Stripe Connect) closes via a button labeled exactly **“Close and Pay Cycle.”**
3. A brand with **no usable payout provider** can still close — button labeled exactly **“Close Cycle”** — and payments stay pending for manual payout. The confirmation must say plainly that no creators will be paid now.
4. A previewed pay action is **never silently downgraded** to a close-only action; readiness drift forces a fresh preview.
5. Launch target is **production ASAP**, with exhaustive automated testing first. No live Wise credentials, funded balance, or controlled recipient exist yet, so evidence is tiered honestly: automated proof and production-deploy proof are deliverable now; the real-money smoke is deferred and gated.

This design was produced from four independent read-only audits (architecture, money boundaries, test coverage, production ops) plus three adversarial challenge passes (correctness, security/abuse, completeness), then synthesized and re-verified against the code. Verified anchors: `lib/brand/close-cycle-label.ts:31`, `app/api/brand/pay-cycles/[id]/funding-preview/route.ts:40-152`, `app/api/brand/pay-cycles/[id]/retry-wise-batch/route.ts:33-124`, `components/brand/PaymentIntegrationsCard.tsx:74`.

---

## 0. Combined verdict

| Lens | Verdict |
|---|---|
| Production readiness | BLOCK public/live Wise launch as-is; core close/idempotency/webhook/reconciliation are hardened but launch surface + money-boundary gaps remain |
| Deployment readiness | Dark **sandbox-only** deploy is reasonable *after* a clean release + server-side gate; live money blocked pending prod-config, role ownership, migration, alert, and canary evidence |
| Security/abuse | BLOCK until the six reachable abuse paths (S1–S6) are closed |

Consensus: **ship as a Wise-first, server-gated, sandbox-dark deployment; do not move real money until the canary phases and their gates pass.**

The current checkout is the dirty `feat/member-statuses` branch with unrelated work; it is **not** a release candidate. All work below lands on a clean branch off current `origin/main`.

---

## 1. Current-state facts (verified)

### 1a. Already strong — do not rebuild

- **Close transaction**: campaign advisory lock, re-checks OPEN under lock, recomputes entries, atomically materializes one `Payment` per creator, stamps provider lane, persists durable `PayCycle.payoutRoute` before commit. Concurrent close is serialized correctly (`lib/pay-cycle-service.ts:922-1186`, `lib/pay-cycle-boundary-lock.ts:40-67`).
- **Wise preview→close drift bind**: exact route + exact cents + exact `creatorId:amountCents` eligible-set digest, rejected with 409 and zero side effects (`lib/payout/wise-eligibility.ts:24-38,97-195`, `lib/pay-cycle-service.ts:833-865,986-1038`).
- **Wise idempotency**: deterministic `customerTransactionId` from `paymentId`; transfer ID persisted *before* funding; atomic PENDING/APPROVED→SENT claim on both batch and manual lanes; ambiguous funding stays SENT for reconciliation, never guessed FAILED.
- **Preview auth**: `funding-preview` calls `guardAdminImpersonation`, 404s foreign/unknown cycles, pure calculator (no writes, no lock).
- **Retry endpoint**: `retry-wise-batch` is OWNER-only, act-as/community-guarded, tenant-scoped, gated on durable `payoutRoute=WISE_BATCH` + immutable `wiseEligibleAtClose` rows, fresh retry jobId. It has **no UI caller** today.
- **Credentials**: AES-256-GCM (random IV + auth tag) via `lib/encrypt.ts`; integration APIs return only redacted status; secrets decrypted server-side only.
- **Row-level batch safety**: only `CLOSED`+`WISE_BATCH` executes; kill switch read fresh before batch and before each creator; distinct handling for definitive-reject / ambiguous / missed-webhook / no-ID strand / non-terminal strand / post-confirm reversal.
- **Local baseline is green**: `tsc --noEmit` OK; full Vitest 17,965 passed / 22 skipped. A baseline, not a launch receipt.

### 1b. Verified gaps — the launch blockers

- **G1 Launch surface is neither safely-off nor usably-on**: `PAYOUT_INTEGRATIONS_ENABLED = false` is a **client-only** constant (`PaymentIntegrationsCard.tsx:74`); the integration, rail-selection, manual-payout, close-routing, and retry APIs are all callable server-side, and `SiteSettings` payout switches **default `true`** (`schema.prisma:1274-1297`).
- **G2 Wrong CTA copy**: ready routes render `"Close Cycle + Pay Creators"` (`close-cycle-label.ts:31`); the contract requires `"Close and Pay Cycle"`. Tests lock the old string.
- **G3 Preview is not pay-committable**: WISE_BATCH preview returns eligible totals but **no Wise balance**; the only balance check runs *after* the cycle is CLOSED (`wise-batch.ts:451-515`). A successful close can pay nobody.
- **G4 Preview-failure copy is affirmatively false**: on preview error with an unavailable rail, fallback body copy still promises auto-pay while the server closes LEGACY_MANUAL (`app/brand/payments/page.tsx:544-640,2644-2658`).
- **G5 Cross-process Wise spend is not serialized**: `concurrency:1` is per process; default `WORKER_ROLES` registers housekeeping on every full worker. Two cycles for one brand, or a manual Pay Now racing a batch, can both pass one balance snapshot → partial cycle, violating all-or-nothing (`worker/index.ts:2121-2174`, `wise-batch.ts:347-516`).
- **G6 Close→dispatch is non-atomic**: cycle commits CLOSED, *then* enqueue runs post-commit; failure returns a generic 500 after durable close; no automatic re-enqueue (`pay-cycle-service.ts:1169-1249`).
- **G7 Retry UI + recovery links missing/broken**: nothing calls `retry-wise-batch`; failure/reversal notifications link to `/brand/payments/<paymentId>` (route doesn’t exist); Pay-Now “missing integration” CTA links to `/brand/settings#integrations` (renders elsewhere, disabled).
- **G8 Kill-switch semantics incomplete**: `wisePayoutsEnabled` gates only automatic batches; manual Wise Pay Now bypasses it; no global Wise emergency stop; the batch check is not re-run immediately before transfer create/fund.
- **G9 Webhook environment/rotation handling**: public key chosen solely by global `PAYMENT_MODE`, cached indefinitely, key-fetch failure collapsed to 401; reversal events skip delivery-ID dedup; a redelivery can suppress a lost notification (`wise-webhook.ts:54-128,238-354,356-587`).
- **G10 Reconciliation starvation + silent poll-null**: SENT/reversal/no-ID/strand sweeps use fixed `take:200/100` with no ordering/cursor; a SENT row whose status poll returns null is skipped with no alert.
- **G11 CONNECT confirmation binds total only** (1% / 2¢ tolerance, no recipient/per-creator digest); post-commit prep **recomputes recipients + amounts from current READY accounts** (`pay-cycle-service.ts:780-898,1188-1220`, `connect-payouts-worker.ts:585-655`). An equal-total creator swap pays a different plan than confirmed.
- **G12 Link-only creator records**: UI/API accept a `wise.com/pay/me` link with no email, but batch eligibility and manual payout both require `wiseEmail` → accepted-but-unusable.
- **G13 Multi-profile silent selection**: `wiseTestConnection` silently picks the first BUSINESS (or first) profile; no profile stored/displayed; a multi-business token can debit the wrong balance.

### 1c. Security findings (each becomes an invariant + test)

- **S1 Impersonation payout redirect**: creator `brand-payout-info` GET/POST/DELETE never call `guardAdminImpersonation`; a valid admin act-as can read decrypted destinations and replace/delete them; no change history or notification.
- **S2 PayPal OAuth confused-deputy**: callback trusts request-controlled `merchantIdInPayPal`; HMAC state is replayable ~1h; no persisted nonce/referral binding; neither OAuth route blocks act-as. *(PayPal does not ship this launch; the gate blocking it does.)*
- **S3 Currency spoof**: manual `POST /api/brand/payments` accepts any 1–10-char currency; payout routes discard it and send the numeric amount as **USD**. 100,000 JPY confirmed → USD 100,000 sent.
- **S4 Sandbox counterfeit**: `live:false` is request-controlled; sandbox sends still flip production `Payment` rows to SENT/CONFIRMED and notify creators; `PaymentTransaction` stores no environment.
- **S5 Recipient not bound to confirmation**: Pay Now re-reads the mutable payout record at send; modal reads unmasked fields the API doesn’t return; no recipient fingerprint/version persisted.
- **S6 Manual status PATCH**: owner can move PENDING→CONFIRMED with no reference, provider proof, transaction row, or creator notification.

### 1d. Deployment unknowns (evidence required, not assumptions)

`PAYMENT_MODE` parity (Vercel↔Railway), `ENCRYPTION_KEY` parity, `WORKER_ROLES` ownership, Redis health, `SiteSettings` values, migration/`tmp_wise_eligibility_cutover` trigger state, Wise webhook registration, queue/heartbeat state, alert-recipient config.

---

## 2. Scope and non-goals

### In scope

1. Enable the brand Wise connection UI (replace the client-only disable with a server gate); remove “Coming soon” copy; add explicit Wise **profile selection**.
2. **Server-side rollout gate + emergency Wise stop** covering connect/disconnect, rail selection, manual Wise Pay Now, automatic close routing, and retry (fail-closed; UI consumes the same effective gate).
3. **CTA copy contract** for all routes (CONNECT ready / WISE_BATCH ready / LEGACY_MANUAL / zero-eligible / unresolved).
4. **Balance-bound, pay-committable Wise preview** + execution recheck.
5. **Global per-brand Wise spend serialization** (durable reservation + Postgres advisory lock) across batch workers and the manual route.
6. **Transactional close→dispatch outbox** with a truthful `{closed, dispatchPending}` API contract.
7. **CONNECT immutable-plan binding + eligible-set digest** (Stripe is an explicit ready route in the product decisions).
8. **Wise webhook hardening** (env provenance, key TTL/refresh, 5xx-vs-401, reversal dedup, notification exactly-once).
9. **Cursor-based reconciliation** + poll-failure alerts + cycle **PAID** rollup.
10. **Retry Wise payout UI**, payment/cycle **audit view**, repaired recovery deep links, FAILED-row retry correctness.
11. **Security fixes S1–S6.**
12. **Creator method decision**: require `wiseEmail`; remove link-only acceptance (recommended).
13. **Docs/env**: `.env.example`, `DEPLOYMENT.md`, `RUNBOOK.md`.

### Non-goals (explicitly gated OFF or deferred — truthfully)

- **PayPal payouts do not ship this launch.** They are blocked by the same server gate; the PayPal OAuth/reconciliation fixes are a separate workstream.
- **Multi-currency** — out; enforce USD-only.
- **Live real-money Wise smoke** — deferred until a live token, funded balance, and controlled recipient exist; documented, gated canary later.
- **Post-confirm reversal accounting automation** — remains alert-only + manual remediation, made observable.
- **Scheduled 90-day credential purge** — tracked, may follow launch.
- **Time-scheduled payouts** — prohibited by product decision.
- **Removing the `tmp_wise_eligibility_cutover` trigger** — stays until both platforms run close-time-stamp code; removed later via a new forward migration.

---

## 3. Architecture / data flow

### 3.1 Rollout gate (foundation)

A single fail-closed policy resolved server-side — `lib/payout/launch-gate.ts` → `assertPayoutLaunchAllowed(brandId, rail)` — backed by `SiteSettings` (global enable + optional per-brand allowlist). Every money/config route calls it *before* any read/decrypt/write; `resolvePayoutRoute` consults it so a gated-off brand resolves LEGACY_MANUAL. The UI fetches the same effective gate (new field on `GET /api/brand/integrations`).

Two switches (renamed for clarity, seeded **OFF**):
- `wiseAutoBatchEnabled` (was `wisePayoutsEnabled`) — gates automatic batch routing/execution only.
- `wiseAllSendsEnabled` (new emergency stop) — gates **every** Wise send incl. manual Pay Now, checked as the final gate immediately before transfer create **and** before funding.

### 3.2 Close → dispatch (transactional outbox)

```
Preview (GET funding-preview)  ── pure calc; route + set + total + ineligible + BALANCE(new) ──▶ modal
       │  brand confirms (echoes route, total, eligible-set digest, balance observation)
       ▼
closePayCycle (single txn, campaign advisory lock):
   re-check OPEN under lock
   RE-RESOLVE route prerequisites under lock (new)  ── drift → 409, zero side effects
   recompute entries; materialize Payments; stamp lane; wiseEligibleAtClose
   bind exact route + cents + eligible-set digest (Wise) / immutable plan + digest (CONNECT, new)
   write PayCycle.status=CLOSED, closedAt, durable payoutRoute
   write PayoutDispatch outbox intent (new)  ◀── same txn
   COMMIT
       ▼
Outbox dispatcher (worker, idempotent claim of PayoutDispatch):
   Wise → enqueue wise-batch-payouts (fresh/deterministic jobId)
   CONNECT → enqueue prep consuming the IMMUTABLE plan (no recompute)
API returns { closed: true, dispatchPending: <bool> }   (never a generic 500 after commit)
```

### 3.3 Wise batch execution (per-brand serialized)

```
Worker claims wise-batch job
   acquire Postgres advisory lock keyed by brandId (new)  ── shared with manual route
   load frozen eligible set (wiseEligibleAtClose)
   preflight available USD balance
   create/refresh durable WiseSpendReservation covering the WHOLE batch (new)
      insufficient/unknown → send nothing, alert, release, retry-eligible
   for each row: atomic PENDING/APPROVED→SENT claim
      FINAL wiseAllSendsEnabled gate (new) before transfer create AND before fund
      recipient(email) → quote(BALANCE→BALANCE) → transfer(idempotent) → PERSIST transferId → fund
      classify COMPLETED / REJECTED / AMBIGUOUS; persist providerEnvironment (new)
   release unused reservation after terminal outcomes
   release advisory lock
```

Manual Wise Pay Now takes the **same** brand advisory lock + reservation before its single send. Correctness no longer depends on “one housekeeping consumer” (that stays an operational preference).

### 3.4 Webhook + reconciliation

- Webhook key selected by the **stored transaction environment** (or verify both keys); key cache gets a TTL + one forced refresh on signature failure; key-fetch infra failure → **retryable 5xx**, not 401. Delivery-ID dedup extended to reversal events. Status/dedup commit + notification move into one durable unit (notification outbox) so redelivery completes a lost side effect exactly once.
- Hourly `:25` observers rewritten as **oldest-first cursor sweeps** with persisted progress + bounded budget; poll-null past a threshold emits a deduped, cause-classified poll-failure alert. Reversal notifications carry a dedup marker. New **cycle PAID rollup**: when every payable row is terminal, atomically set `PayCycle.status=PAID`, `paidAt`.

### 3.5 New/changed data model (additive; forward migration)

- `SiteSettings`: `wiseAutoBatchEnabled`, `wiseAllSendsEnabled`, `payoutLaunchAllowlist` — all default false/empty.
- `Payment` / `PaymentTransaction`: `providerEnvironment` (SANDBOX|LIVE, immutable), `recipientFingerprint` (HMAC), `payoutInfoVersion`, bound `currency` (USD); copy `transferId` onto `Payment.providerPayoutId` even on FAILED.
- `WiseSpendReservation` (brandId, cycleId|paymentId, amountCents, state, createdAt/releasedAt).
- `PayoutDispatch` (outbox: payCycleId, route, state PENDING/CLAIMED/DONE, attempts, lastError).
- `CreatorPayoutInfoHistory` (actorType, realAdminId, brandId, method, oldFingerprint, newFingerprint, at).
- `PaymentIntegration`: persisted `wiseProfileId/Name/Type`; PayPal OAuth `oauthNonce/referralId/consumedAt` (schema lands now, feature deferred).
- Keep the `tmp_wise_eligibility_cutover` trigger until cutover is confirmed.

---

## 4. UI states and copy

### 4.1 Close-confirm modal — the exact contract

Copy is chosen from the **server-resolved `route` + `balanceState`**, never from the brand’s chosen rail. Never silently downgrade a payable preview to close-only.

| Preview result | Button label | Body copy (must state outcome truthfully) | Enabled? |
|---|---|---|---|
| `LEGACY_MANUAL` (no usable provider) | **Close Cycle** | “This records each creator’s payment as pending. **No creators will be paid now** — pay them manually from their configured method.” + names the lapsed rail | Yes |
| `CONNECT`, `totalDebitCents>0` | **Close and Pay Cycle** | route (Stripe ACH), payable creator count, ineligible remainder, exact fee breakdown + total debit, readiness | Yes |
| `WISE_BATCH`, `eligibleCount>0`, `balanceState=sufficient` | **Close and Pay Cycle** | “Pay **N creators** $X.XX from your Wise balance now.” + manual-remainder line + “Wise available: $Z (sufficient)” | Yes |
| `WISE_BATCH`, `balanceState=insufficient` or `unknown` | **Close and Pay Cycle** (disabled) | “Wise balance is insufficient/unknown ($Z available, $X required). Top up Wise and refresh.” + **Refresh preview** action | **Disabled** |
| `WISE_BATCH`/`CONNECT`, `eligibleCount=0` / `totalDebitCents=0` | **Close Cycle** | “No creators are eligible for automatic payout. Closing records payments as pending for manual payout.” | Yes |
| Preview loading | (spinner) | — | Disabled |
| Preview error / unresolved route | **Close and Pay Cycle** (disabled) | “Couldn’t determine the payout route. Retry the preview.” Never show auto-pay copy | **Disabled** |
| 409 drift on close | re-fetch preview → re-render per above | “The cycle changed since preview — review updated totals.” | Disabled until fresh preview |

Duplicate-click: one in-flight request; button disabled while pending; a second tab must re-preview before it can act.

### 4.2 Wise connection card states

- **Disconnected**: “Connect Wise” primary button (server gate ON) → connect modal.
- **Connecting/testing**: spinner; token trimmed + redacted.
- **Multiple profiles**: explicit profile selection step (id · name · type); require Business by default.
- **Connected**: badge with `Live`/`Sandbox`, profile name + type, `lastTestedAt`.
- **Error**: `lastError` surfaced. **Disconnected-but-retained**: “Reconnect.”
- **Gate OFF**: card explains the feature is not enabled for this brand (server-driven); no dead “Coming soon” string; no hidden network calls.

### 4.3 Recovery / audit

- Closed-cycle **Retry Wise payout** button (OWNER-only) when `payoutRoute=WISE_BATCH` has unsent eligible rows; shows `queued / running / blocked-by-balance / blocked-by-switch / dispatch-pending`.
- **Payment/cycle audit view** (new `/brand/payments/[paymentId]` route): provider transfer id + status, last webhook/poll time, retry eligibility, route, environment, dispatch attempts. Repair all notification/CTA deep links.

Mandatory visual gate (project CLAUDE.md): Playwright screenshots of every state above at 1440×900 **and** narrow mobile, light + dark, reviewed like a design reviewer before “done.”

---

## 5. Failure / rollback behavior

| Failure | Behavior |
|---|---|
| Enqueue/dispatch fails after commit | Outbox row stays PENDING; dispatcher retries; API returns `{closed:true, dispatchPending:true}`; UI shows dispatch-pending |
| Balance insufficient/unknown at execution | Reservation fails; send nobody; alert; retry UI shows blocked-by-balance (preview already blocked the payable close — this is the residual race only) |
| Kill switch flips mid-batch | Stops before next row claim; final gate before transfer-create and before fund; an in-flight transfer persists its id and is left for reconciliation |
| Redis / worker outage | No batch; outbox + strand observer recover; owner sees dispatch-pending + Retry |
| Cross-process / manual-vs-batch race | Brand advisory lock + reservation → at most one whole spend plan; never a partial second cycle |
| Webhook key outage/rotation | Retryable 5xx (Wise redelivers); TTL + forced refresh recover a rotated key |
| Webhook notification failure | Notification outbox → redelivery completes exactly once |
| Poll returns null persistently | Deduped, cause-classified poll-failure alert; row never silently stranded |
| Reconciliation at scale | Cursor sweeps visit every row oldest-first; no starvation |

**Rollback runbook (rehearsed in staging before launch):**
1. `wiseAllSendsEnabled` **OFF first** (stops automatic *and* manual). `wiseAutoBatchEnabled` OFF stops new auto routing.
2. **Do not** flip `PAYMENT_MODE` live→sandbox while live transfers are unresolved; stop new sends via the switches/allowlist and keep live mode for reconciliation.
3. Roll Vercel + Railway to the **same** prior SHA. Leave additive schema in place; forward-only migrations.
4. Partially-paid cycle: per-row remediation via the audit view; the reservation ledger prevents re-paying already-funded creators.

---

## 6. Security invariants (each gets a test)

1. Every money/config route: `requireBrandSession` + OWNER + `guardAdminImpersonation` + `blockIfCommunityOrg` + tenant scope + **launch gate**. Add `guardAdminImpersonation` to creator `brand-payout-info` routes and PayPal OAuth start/callback.
2. Payout-destination changes are auditable: `CreatorPayoutInfoHistory` row (actor, realAdminId, old/new fingerprint) + notify creator and brand.
3. Currency invariance: `currency: z.literal("USD")` at creation; payout routes reject non-USD before claim/provider call.
4. Environment isolation: live deployments reject `live:false` sends; sandbox results never flip real obligations or notify as paid; immutable `providerEnvironment` persisted per transaction and reconciled by it.
5. Recipient binding: preview returns masked recipient + `payoutInfoVersion` + recipient HMAC; POST echoes them; 409 on drift before claim; fingerprint + version + amount + currency + environment persisted on `PaymentTransaction`.
6. Manual status evidence: PENDING→CONFIRMED/SENT requires a non-empty external reference, creates a MANUAL `PaymentTransaction`, and notifies the creator; terminal rows cannot be re-armed.
7. Membership check on `GET /api/creator/brand-payout-info/[brandId]` (same 404 for foreign + unknown).
8. PayPal OAuth binding (nonce/referral/consume) lands as schema now; the launch gate blocks PayPal entirely until its fixes ship.
9. Secrets never returned; AES-256-GCM retained; disconnect retains creds for read-only reconciliation only.

---

## 7. Test matrix (exhaustive, categorized)

### 7.1 Unit
- **Copy contract** (rewrite `close-cycle-label.test.ts`): exact `"Close and Pay Cycle"` (ready CONNECT/WISE) and `"Close Cycle"` (LEGACY_MANUAL, zero-eligible, unresolved); reject the old string; remainder-line singular/plural/zero.
- **Wise client**: sandbox/live URL gate; multi-profile (multiple BUSINESS, PERSONAL-only rejection); balances success/multiple-USD/case-insensitive/malformed/empty/negative/NaN/Infinity/duplicate-currency/cent-boundary.
- **Wise payouts**: deterministic `customerTransactionId` stability; reject zero/negative/NaN/Infinity/sub-cent/over-Decimal; missing BALANCE→BALANCE option; 204/empty fund body; unknown statuses; duplicate txn-id recovery; empty token.
- **Wise batch**: frozen eligibility; nonpositive rows never sent; disconnect mid-batch; token revocation after preflight; 429/5xx never misclassified as success; DB failures at each seam; final kill gates; reservation acquire/release.
- **Money edge cases**: Decimal(12,2) max, one cent over, half-cent rounding ±, aggregate overflow.

### 7.2 API (route)
- `payout/wise`: claim=0 → 409 with zero Wise calls; persistence-hook throw still copies `transferId` everywhere; FAILED+transferId disables retry; non-USD rejected before claim; recipient drift → 409.
- `payments` create: `z.literal("USD")`; the 100,000-JPY exploit regression.
- `funding-preview`: WISE_BATCH returns `availableBalanceCents` + `balanceState`; act-as blocked; 404 parity.
- `close`: `{closed, dispatchPending}` contract; route/debit/set drift 409 with zero side effects; prerequisite re-resolution under lock.
- `retry-wise-batch`: keep the existing gate suite.
- `integrations/wise`, `payout-method`, PayPal OAuth: launch gate off → fail closed with zero provider calls; act-as blocked; `live:false` rejected in live mode.
- `creator/brand-payout-info`: act-as → 403 with zero decrypt/write; membership on `[brandId]`; history + notification on change.
- `payments/[id]` PATCH: manual confirm requires reference + MANUAL txn + notification.
- `webhooks/wise`: key-fetch infra failure → 5xx, not 401.

### 7.3 Component (RTL)
- **Close modal**: sufficient/insufficient/unknown balance; preview-failure with unavailable rail (no auto-pay promise); zero eligible; mixed eligibility; preview loading + retry; malformed 200; 409 re-preview; close network/500; rapid double-click = one request.
- **PaymentIntegrationsCard**: server-gate on/off; zero hidden network calls while off; connected/error/reconnect; live/sandbox; profile selection; double-submit debounce; token trim/redaction; focus/Escape handling.
- **PayNowModal**: masked fields render; recipient version/HMAC echoed; 409 drift forces re-preview; displayed currency == bound currency.
- **WiseOnboardingWizard**: delete (recommended) or make canonical + test.

### 7.4 Integration (real Postgres)
- `pay-cycle-close-race`: two clients close concurrently → one CLOSED, one Payment/creator, one outbox intent.
- `wise-batch-concurrency`: same cycle twice → one send per Payment; two cycles vs finite balance → reservation keeps each all-or-nothing; manual-vs-batch interleave.
- `wise-webhook-concurrency`: same/different delivery ids; duplicate reversals; notification failure → redelivery completes once; state permutations.
- `wise-environment-provenance`: sandbox transfer → live reconnect → reconciliation still polls the original env/profile.
- `pay-cycle-dispatch-outbox`: commit + enqueue failure → dispatch-pending; exactly-once dispatch; HTTP retry makes no second payment set.
- `connect-close-plan-binding`: equal-total creator swap before close → 409; post-commit readiness change cannot alter the confirmed plan.

### 7.5 Worker / queue
- jobId dedup (initial + minute-bucket retry boundary); attempts/backoff; cron ids; lock contention; enqueue-failure alert; stalled-job retry; heartbeats; SIGTERM at every provider-call/DB-write seam; rolling-deploy job-payload compatibility.

### 7.6 Webhook / signature
- key cache: mode selection, one fetch per mode, timeout/429/5xx, malformed key, rotation, forced refresh, concurrent cold-start coalescing.
- state machine (property): arbitrary duplicate/reordered event streams; monotonic terminal invariants; FAILED never resurrects to CONFIRMED.

### 7.7 Property
- order-independent cent totals; preview==persist equivalence; no negative Payment; digest set/amount sensitivity; `customerTransactionId` shape stability.

### 7.8 Stress (bounded, deterministic)
- **Reconciliation starvation**: seed 501/501/501/201 rows over each sweep cap; fixed clock; assert oldest-first cursor coverage, no starvation, deduped alerts for poll-null/malformed ids.
- **Batch scale**: 5,000 → 20,000 mixed rows; assert bounded query count (no N+1), Postgres parameter limits, deterministic totals, stable memory.
- **Cross-process reservation**: two clients, two cycles, balance covers one → at most one whole batch; manual Pay Now interleaved.
- Determinism: fixed seeds, injected clock, mocked provider seams, no wall-clock sleeps.

### 7.9 Browser E2E (deterministic fake Wise server; no conditional skips)
- `wise-pay-cycle.spec`: connect (with profile step) → select rail → preview (mixed eligibility) → close-and-pay → duplicate click → two tabs → insufficient balance → top-up/retry → webhook-confirmed refresh → reversal notice → disconnect/kill-switch manual fallback → dispatch-pending recovery → repaired deep links.
- Gate matrix: UI/server on/off combinations; auto-off/manual-off.
- Visual: desktop + mobile, light + dark, focus trap, keyboard activation.
- CI: add Playwright to `test.yml` (it does not run today).

### 7.10 Full suite + production verification
- `tsc --noEmit` + bare `npx vitest run` (read the `Errors` line) + real-Postgres integration job + Playwright + gated **Wise sandbox contract smoke** (promoted `scripts/smoke-wise-payout.ts`).
- Production preflight (§8). **Deferred, documented:** live real-money canary.

---

## 8. Production rollout

**Release**: clean branch off `origin/main`; both merge-blocking checks green; visual gate captured; squash-merge per project policy (never `gh pr merge --auto`).

**Preflight (evidence, not assumptions):**
1. `prisma migrate status` on the direct URL — baseline resolved, Wise columns present, cutover trigger present.
2. `SiteSettings` row exists with **explicit** `wiseAutoBatchEnabled=false`, `wiseAllSendsEnabled=false`, empty allowlist.
3. Env parity: Vercel ↔ every non-portfolio Railway service (`DATABASE_URL`, `DIRECT_URL`, `REDIS_URL`, `ENCRYPTION_KEY`); `PAYMENT_MODE=sandbox` both platforms for phase 1.
4. Railway ownership: exactly one `housekeeping` consumer during canary; every role deliberately owned; startup rejects unknown/empty role sets.
5. Redis health: TLS/auth, persistence, eviction, memory, queue depth snapshot.
6. Data anomaly scan: link-only records, CLOSED WISE_BATCH cycles with pending rows, SENT/null-id, FAILED-with-id, orphans — repair + sign-off per non-zero count.
7. Alert delivery verified end-to-end (synthetic alert reaches a real inbox).
8. Backup/PITR checkpoint; migration + rollback rehearsed on a prod-sized snapshot.

**Phased rollout:**
- **Phase 1 — dark, sandbox**: deploy clean release, both switches OFF; confirm boot, migrations, single housekeeping heartbeat, truthful UI.
- **Phase 2 — sandbox proof**: sandbox token smoke (recipient→quote→transfer→fund), sandbox webhook, signed state-change + poll fallback.
- **Phase 3 — live manual canary** *(deferred until live token/funded balance/controlled recipient exist)*: allowlisted brand, auto OFF, one minimal manual payout, full evidence chain.
- **Phase 4 — automatic canary**: one tiny independently-checked cycle with `wiseAutoBatchEnabled` ON; hold ≥ one hourly reconciliation pass (preferably 24h) before widening.

**Go/no-go per phase**: zero duplicate sends, durable provider id, expected notification, signed webhook, successful poll fallback, fresh heartbeat, empty unexplained queue, zero open CRITICAL/ERROR. Any red → rollback (§5).

---

## 9. Implementation order (dependency-ordered phases)

- **A — Gate + schema + kill switches**: migration (all new switches default OFF), `lib/site-settings.ts`, `lib/payout/launch-gate.ts`, apply gate to every money/config route, expose effective gate.
- **B — Copy contract**: `close-cycle-label.ts` + tests + modal states in `app/brand/payments/page.tsx`.
- **C — Balance-bound preview + reservation + brand lock**: `wise-brand-lock.ts`, `wise-batch.ts` reservation/final-gates, preview balance fields, manual-route lock + USD guard + recipient binding.
- **D — Dispatch outbox + CONNECT plan binding**: close txn writes outbox + immutable plan; worker dispatcher; `{closed, dispatchPending}`.
- **E — Webhook hardening.** **F — Cursor reconciliation + PAID rollup.**
- **G — Connection UI + profile selection + creator method cleanup.**
- **H — Security S1–S6.** **I — Audit/recovery UI + link repair.**
- **J — Full test matrix (§7), stress, E2E, CI Playwright, docs.**

Each phase iterates to green (`tsc` + bare `vitest run` + integration + Playwright + visual) before integration; one integrator merges; full-suite proof + production preflight before the Phase-1 deploy.

---

## 10. Honest evidence tiers

| Tier | Deliverable | When |
|---|---|---|
| Automated proof | unit / API / component / integration / worker / webhook / concurrency / property / stress / E2E / full suite | now |
| Production-deploy proof | sandbox-dark deploy + full preflight evidence | now |
| Real-money proof | live manual + automatic canary | **deferred** until live Wise credentials, funded balance, and a controlled recipient exist |
