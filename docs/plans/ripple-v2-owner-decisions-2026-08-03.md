# Ripple V2 — owner decisions, 2026-08-03

Answers given in a single session, in the owner's own words where the wording
matters. These supersede the corresponding "Still unanswered / Still OPEN"
entries in `ripple-v2-spec-decisions.md`.

Written as a separate file rather than edited into the spec because three build
agents were live in this worktree at the time; fold it in when the tree is quiet.

---

## D1 — Editors reuse the EXISTING account system

> "for the editor accounts use the existing system"

`EditorProfile` hanging off `User` stays exactly as built. The owner initially
picked "separate editor account type" and then reversed within the same session
once told it contradicted the shipped model — **no migration, no new auth, no
rework.** Spec Q12 #1 is closed.

## D2 — Pricing

| Tier | Monthly | Annual |
|---|---|---|
| LITE | **$99** (was $49) | $990 (10× monthly, existing rule) |
| PRO | $129 | $1,290 |
| MAX | $349 | $3,490 |

⚠️ **Flagged and not yet addressed:** LITE at $99 sits close to PRO at $129. The
owner was shown this and proceeded. Not an objection, a recorded observation.

`STRIPE_LITE_PRICE_MONTHLY` / `_YEARLY` still resolve to `""` — LITE remains
unsellable until those are configured. That is now the ONLY thing between LITE
and being purchasable.

## D3 — Campaign TYPES (new concept)

Two types, chosen at creation, **changeable later**:

- **Normal** — the campaign that exists today.
- **Autocampaign** — NEW. Carries **autowarmup + autoposting**.

Who may create which:

| Plan | Normal | Autocampaign |
|---|---|---|
| LITE | ✅ | ✅ |
| PRO | ❌ | ✅ |
| MAX | ❌ | ✅ |

> "only allow lite plan to create those 2 types of campaigns the pro and max
> plan can only create the auto campaigns"

**Normal campaign COUNT is uncapped on every plan** ("remove normal campaign cap
for all plans") — which in practice means uncapped for LITE, the only plan that
can create them.

## D4 — Autocampaign allowance and overage

Included free: **LITE 0 · PRO 1 · MAX 3**.

> "users can add as many as they want for more money $25 per campaign"

Unlimited additional autocampaigns at **$25 per campaign**.

Note the interaction: LITE *can* create autocampaigns but gets **zero** free, so
every autocampaign a LITE user makes costs $25. That is coherent, not a
contradiction — worth confirming it reads as intended once it is on screen.

Open sub-questions the owner has NOT been asked yet (do not guess):
- Is $25 **one-time** or **recurring monthly** per campaign?
- Paid in dollars, or in credits?
- What happens to a paid autocampaign on downgrade / cancellation?

## D5 — Metering split

- **Normal autoposting → 50 posts/day, LITE only.** This is the LITE daily cap
  the spec flagged as never supplied (`LITE_LIMITS_ARE_PROVISIONAL`).
- **Autocampaign autoposting → credit-metered**, and that is the ONLY posting
  path on PRO/MAX.

> "for normal autoposting it's 50 a day which is only available on the lite
> plan, for the other plans it should only be the other type of autoposting that
> requires credits"

This makes the existing engine-side LITE-outside-credits separation
(`lite-not-metered.test.ts`, `effective-plan.ts`) *correct* and load-bearing —
and makes the `/posts/create` "Videos today 0/10" bug worse than cosmetic: it
shows a PRO creator a meter that does not govern them at all.

LITE's three OTHER numeric caps (connected accounts, campaigns, Post-for-Me
quota) are still unset. Only the daily post limit was supplied.

## D6 — Google Sheet handoff: TURN IT ON

Spec Q4 stands. The owner mints a Google refresh token with the `spreadsheets`
scope; the rollout gate in `lib/scheduling/destination.ts:203` is then flipped.

**Stale-Sheet-row alerting ships AT THE SAME TIME, not after.** Q10 traded away
customer-facing transparency ("the customer is never told a human is involved")
*in exchange for* internal alerting. Only half that trade has been paid. Turning
the gate on without the alerting is the exact failure the spec feared.

Until the token exists, PRO/MAX continue to auto-publish, contrary to Q4.

## D7 — Editor payouts: wire them, existing rails

Rails: **the existing Wise / PayPal integrations.** No new payment vendor.
1099 filing handled **separately** (filing service or accountant, annually) —
not built into the product.

Constraints that do NOT relax:
- Stays behind the fail-closed `EDITOR_PAYOUT_ENABLED` flag, default **OFF**.
- Kill switch required, fails closed.
- Idempotent per `EditorEarning` — a retry must never double-pay.
- ⛔ Do **not** flip `PAYMENT_MODE`. Do **not** touch `EscrowAccount`,
  `EscrowLedgerEntry`, or `lib/escrow/**`. Paying an editor from Ripple's own
  revenue is an ordinary contractor payment and is a DIFFERENT thing from the CA
  escrow-licensing exposure in task #37.

## D8 — Notifications: email BOTH sides

> editor → "new job available", creator → "your edit is ready"

Reverses the agent-made in-app-only decision (`skipEmail: true` everywhere in
`lib/editor/notifications.ts`). Rationale accepted: without email an editor must
be sitting in the app to catch a **24h** claim window, which is how jobs expire
unclaimed.

## D9 — Unclaimed job returns to pool: TELL the creator

> "deadline is 24 hours if still unclaimed tell user it's been re-added into the
> pool"

The 24h window and the sweep already exist. The **notification** is the new part.

## D10 — Credit charge timing (confirms what is built)

Charge **on request**, refund if never claimed. Already implemented; now
owner-confirmed rather than an agent default.

---

## SEQUENCED LAST — migrate existing users to LITE

> "all the current users migrate them to the lite plan after everything else is
> built out"

**Explicitly gated on everything else shipping first.** Do not run early.

⚠️ **NOT SAFE TO EXECUTE AS STATED — needs one more answer.** This is a
production write against real paying customers, and "all current users" is
ambiguous in a way that changes revenue by a large factor:

- If it means **legacy/FREE-era users → LITE**, that is an upsell and probably
  the intent.
- If it means **every user including the ~139 on MAX** (per the spec's
  production note, unverified by me), it moves paying customers from $349 to
  $99 — a large revenue reduction, and a downgrade in capability they did not
  ask for (MAX can create autocampaigns; LITE gets 0 free).

Before running: confirm the population, dry-run against production READ-ONLY,
report exact counts per current tier, and get explicit sign-off on the list.
Never execute this as a blind `updateMany`.

---

## D11 — Autocampaign purchase mechanics (answers the D4 sub-questions)

> "make users buy campaigns from credits and it's recuring every month"

- Paid in **CREDITS**, not dollars. (The $25 figure is therefore a credit
  amount to be set, or $25-equivalent — confirm the credit number.)
- **Recurring monthly**, not one-time. Each extra autocampaign costs credits
  again every cycle.

> "for paid autocampaign when someone downgrades or cancels, they just wont be
> able to post using that camapign but it still tracks everything"

- On downgrade/cancel/non-payment the campaign goes **read-only**: posting is
  disabled, **all tracking and history are preserved**. Nothing is deleted, no
  data is lost, and re-paying restores posting.
- This is a POSTING gate, not a data gate. Build it as such — the campaign row,
  its posts, its analytics all stay live and visible.

## D12 — LITE is not sold; migration is comped-users-only

> "remove the lite option and only shift legacy users already on pro or max to that"

- **LITE is removed as a purchasable option.** Not on the pricing page, not in
  self-serve checkout. It becomes a legacy//internal tier only.
- Consequence: the missing `STRIPE_LITE_PRICE_MONTHLY` / `_YEARLY` are no longer
  blockers, because LITE is never bought.

**MIGRATION SCOPE — decided against real production counts (read-only query,
2026-08-03):**

| plan | Stripe sub? | count | action |
|---|---|---|---|
| MAX | none | **88** | → LITE |
| PRO | none | **1** | → LITE |
| MAX | has sub | 56 | **STAY on MAX** |
| PRO | has sub | 1 | **STAY on PRO** |

Total production users: 160 (144 MAX, 11 FREE, 3 ADMIN, 2 PRO).

**Move only the 89 accounts with NO Stripe subscription** — comped, granted or
grandfathered. **Revenue impact: $0.**

The owner was shown the alternative (migrating all 146, including the 57 paying
customers) and its cost — roughly **−$14,000/month / −$168,000/year** at list
prices, plus a capability downgrade from 3 free autocampaigns to 0 — and chose
the comped-only scope. Recorded so nobody "completes" the migration later by
sweeping in the paying accounts.

Still true: run it as a dry-run first, print the exact id list, and get sign-off
before writing. Never a blind `updateMany`.
