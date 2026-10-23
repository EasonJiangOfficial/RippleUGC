# Native Creator Referral System

**Status:** Live foundation; cash-only policy updated September 13, 2026
**Owner:** Platform  
**Replaces:** Wave-3 #180 Rewardful (paid third-party) — build in-house instead.

## Goals

1. Every **creator** gets a unique referral link (`?ref=<code>`).
2. Referred creators pay the normal checkout price; referrals apply **no discount**.
3. Referrer earns a fixed cash reward per successful conversion: **Lite $5, Pro $15, Max $30**.
4. Referrer withdraws earnings via **Stripe Connect Express** (reuse existing `ConnectedPayoutAccount`).
5. **Admin** configures program + views full analytics (who referred whom, conversion funnel, payouts).
6. **Creator** page shows link, referred users, conversions, earnings, withdraw CTA.

## Third-party feature research (what to match)

| Feature | Rewardful / Tapfiliate | RippleUGC native |
|---------|------------------------|------------------|
| Unique referral links | ✓ | `CreatorReferralCode.code` + `?ref=` |
| Affiliate/creator dashboard | ✓ | `/referrals` |
| Click + conversion tracking | ✓ | `ReferralAttribution` status machine |
| Cookie / attribution window | ✓ (customizable) | `attributionWindowDays` + httpOnly cookie |
| Self-referral fraud detection | ✓ | block same user/email/IP hash |
| Fixed $ commission per conversion | ✓ | `referrerRewardCents` in settings |
| New-user discount | Often supported | Intentionally none; cash rewards only |
| Payout to bank/PayPal | Managed Payouts (3% fee) | Stripe Connect transfer (platform-funded) |
| Admin KPI dashboard | ✓ | Admin → Referrals tab |
| CSV export | ✓ | Phase 5 |
| API | Rewardful REST | Internal APIs only (Phase 6 optional) |

**We skip:** checkout discounts, white-label portal branding, multi-tier commission groups, and recurring commissions.

## Architecture

### Money flow

```
New creator signs up (?ref=CODE) → starts trial
  → pays first invoice (LITE/PRO/MAX)
    → ReferralAttribution CONVERTED
    → ReferralCommission APPROVED (ledger)
Referrer clicks Withdraw
  → ReferralWithdrawal created
  → stripe.transfers.create → ConnectedPayoutAccount (Express)
  → commissions marked PAID
```

Platform funds referrer rewards from **platform balance** (same Connect transfer primitive as pay-cycle payouts in `lib/stripe/connect-payouts-worker.ts`).

### Attribution

1. Landing with `?ref=CODE` → validate code → set cookie `ripple_ref` (httpOnly, max-age = window).
2. `POST /api/auth/register` → read cookie → create/update `ReferralAttribution` (`SIGNED_UP`).
3. Stripe webhook `invoice.paid` (first paid invoice for referred user) → `CONVERTED` + commission.
4. Self-referral: referrerId === referredUserId OR same normalized email → `INVALID`.

### Data model

See `prisma/schema.prisma`:

- `ReferralProgramSettings` — single row `id=default`
- `CreatorReferralCode` — one per creator
- `ReferralAttribution` — funnel record
- `ReferralCommission` — ledger (idempotent on Stripe event id)
- `ReferralWithdrawal` — batch withdraw request + Connect transfer

### Reuse

| Existing | Use for referrals |
|----------|-------------------|
| `ConnectedPayoutAccount` | Creator bank onboarding (`ConnectPayoutsCard`) |
| `lib/stripe/connect.ts` `createTransfer` | Withdraw execution |
| `lib/admin/settings` pattern | Admin config PATCH |
| Stripe webhook idempotency (`StripeEvent`) | Commission + withdrawal events |
| Existing checkout discounts | Preserved unchanged; referral code never adds or replaces one |

## Phases & merge loop

Each phase: **branch → implement → vitest → codex-rescue review → PR → merge on green → next phase**.

```
┌─────────────────────────────────────────────────────────┐
│  LOOP until all phases merged                           │
│    Explore → Build → Test → Codex Review → PR → Merge   │
└─────────────────────────────────────────────────────────┘
```

### Phase 1 — Foundation (schema + settings + codes)
- Prisma models + migration
- `lib/referral/settings.ts`, `codes.ts`, `types.ts`
- Admin API: `GET/PATCH /api/admin/referrals/settings`
- Admin tab: program toggle, tiered cash rewards, attribution days
- Auto-generate referral code on creator first visit to `/referrals` (or lazy on signup completion)
- **Tests:** settings validation, code generation uniqueness, admin auth

### Phase 2 — Attribution pipeline
- `lib/referral/attribution.ts` — cookie set/read, click tracking
- Middleware or `/api/referral/track` for `?ref=` landing
- Hook `app/api/auth/register` for signup attribution
- Hook Stripe webhook for first paid conversion
- **Tests:** cookie window, self-referral block, idempotent conversion

### Phase 3 — Creator dashboard
- Page: `app/(dashboard)/referrals/page.tsx`
- APIs: `GET /api/creator/referrals` (stats + list), `GET /api/creator/referrals/link`
- Sidebar nav entry for creators
- Copy link, table of referred users + status + earned $
- **Tests:** IDOR (can't read others' referrals), empty states

### Phase 4 — Withdrawals
- `GET /api/creator/referrals/balance`
- `POST /api/creator/referrals/withdraw` — min amount, Connect READY check
- `lib/referral/withdraw.ts` — transfer + commission marking
- Reuse Connect onboarding card when not READY
- **Tests:** min threshold, double-withdraw race, Connect disabled flag

### Phase 5 — Admin analytics
- `GET /api/admin/referrals` — paginated attributions, aggregates
- Admin tab: funnel metrics, top referrers, conversion rate, payout history
- Manual invalidate/reverse attribution (admin action)
- **Tests:** aggregates correctness, admin-only

### Phase 6 — Hardening
- Security: rate limits on track endpoint, IP hash storage
- Stress: 1k attributions query perf
- E2E: ref link → register → mock webhook → withdraw
- Codex adversarial review
- Feature flag: `REFERRAL_PROGRAM_ENABLED` (default off)

## Agent orchestration (multi-plan)

| Agent | Role | When |
|-------|------|------|
| **explore** | Map Stripe Connect + checkout touchpoints | Start of each phase |
| **code-architect** | Schema + API contract | Phase 1 |
| **generalPurpose** | Implement assigned slice | Per phase |
| **tdd-guide** | Write tests first for attribution/ledger | Phases 2–4 |
| **security-reviewer** | IDOR, self-referral, webhook replay | Phase 6 |
| **codex-rescue** | Review diff before every PR | Gate before merge |
| **ci-watcher** | Wait for Vercel green | After push |
| **typescript-reviewer** | Types + Prisma | After build |

**Branch naming:** `feat/referral-phase-N-short-desc`  
**PR target:** `main` — auto-merge when CI green (user request).

## Admin configuration guide

1. Admin → Referrals: confirm Lite `$5`, Pro `$15`, and Max `$30` rewards.
2. Enable the program when attribution and cash rewards should run.
3. The referred creator receives no referral coupon; unrelated checkout loyalty
   or general promotions remain governed by their own flows.
4. Historical `stripeCouponId` and `stripePromotionCodeId` values remain stored
   for audit compatibility only. New referral codes do not provision promos and
   checkout never applies those IDs.

## Open questions (defaults chosen)

| Question | Default |
|----------|---------|
| Conversion event | First `invoice.paid` after trial (not trial start) |
| Brand referrals | Out of scope — creators only |
| Recurring commission | One-time per referred creator (not recurring %) |
| Referred-user discount | None — cash-only program |
| PayPal direct | No — Stripe Connect only (already built) |

## Files (expected)

```
lib/referral/
  settings.ts
  codes.ts
  attribution.ts
  commission.ts
  withdraw.ts
  analytics.ts
app/api/admin/referrals/
app/api/creator/referrals/
app/(dashboard)/referrals/
app/admin/components/AdminReferralsTab.tsx
prisma/migrations/*_referral_program/
```

## Fraud model (vs Rewardful / Tapfiliate)

RippleUGC uses a **hybrid** approach: hard blocks for high-confidence abuse, plus a Rewardful-style **manual review queue** for edge cases.

| Signal | Action |
|--------|--------|
| Self-referral (same user id or email) | `INVALID` at signup — no commission |
| Same IP (signup vs linked click, or any recent click from referrer) | `INVALID` at signup |
| Same payment method fingerprint (referrer vs referred at conversion) | `INVALID` at conversion — no commission |
| Missing linked click, missing IP, or missing card fingerprint | `SIGNED_UP` / `CONVERTED` allowed; commission `PENDING` + admin alert |

Stored on `ReferralAttribution`: `clickIpHash`, `signupIpHash`, `referredPaymentMethodFingerprint`, `fraudFlags[]`.

Third-party tools (Rewardful, Tapfiliate) typically offer configurable fraud rules + manual approval queues. We match that with fewer moving parts: deterministic blocks + `PENDING` commissions for admin triage in the Referrals admin tab.

## Payouts: Stripe Connect only (PayPal note)

Creator referral withdrawals use **Stripe Connect Express** (`ConnectedPayoutAccount` + `stripe.transfers.create`) — same primitive as brand pay-cycle payouts.

**PayPal:** Stripe's [Payouts API](https://stripe.com/docs/payouts) can send to PayPal emails but requires separate business approval and is not integrated in RippleUGC. We intentionally stay on Connect for v1 to reuse onboarding, webhooks, and reconciliation. Revisit PayPal if creators without US bank accounts become a top support theme.

## Email alerts

| Event | Recipient | Preference |
|-------|-----------|------------|
| Referral conversion (clean) | Referrer | `emailOnEarnings` |
| Suspicious conversion (PENDING commission) | Admin (`adminRecipients()`) | always |
| Withdrawal paid via Connect | Referrer | `emailOnEarnings` |

All user-facing referral emails go through `EmailOutbox` (async worker drain). Admin fraud alerts use the same outbox path with per-recipient `messageKey` dedupe.
