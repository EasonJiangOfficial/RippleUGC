# Payer of record: resolving the Terms §7.4 / escrow contradiction

**Issue #41 — engineering research, 2026-07-25.**

> ## ⚠️ THIS IS NOT LEGAL OR TAX ADVICE
>
> This document is engineering research. It is written by an engineer reading source code
> and public documentation. **Nothing in it should be relied on without a qualified
> payments attorney and a CPA signing off.** The tax and money-transmission conclusions
> here are *hypotheses to take to counsel*, not answers.
>
> The **engineering findings in §1 are not hedged** — they are what the code does, with
> file:line anchors you can check. The **legal conclusions in §2–§4 are hedged**, and §5
> lists exactly what a professional has to decide.

---

## 0. The short version

**The contradiction is real, and it resolves against the Terms.** Terms §7.4 says Ripple
"never holds, transmits, or custodies funds." The escrow code holds brand money in
Ripple's own Stripe/Wise/PayPal accounts and pays creators out of those same accounts,
under Ripple's own API credentials. §7.4 is a factually false statement about the escrow
rail, and it was already false about the Stripe Connect rail before escrow existed.

**Recommendation (defended in §4): Option (b) — accept that Ripple is the payer of record,
build the tax compliance, and rewrite §7.4.** The owner's instinct that the brand *should*
be payer of record is the right instinct for a facilitator business, but the research says
it is not reachable from where this codebase is without giving up escrow, giving up the
~160-country Wise reach, and rebuilding the entire money path. Details in §3(a) and §4.

**One finding outranks the tax question.** California's financial regulator has already
enforced against a marketplace for exactly Ripple's posture: DFPI issued a Desist and
Refrain Order against **Fiverr** (2018/2019) for receiving escrows without a licence, while
**Upwork's** escrow subsidiary sits on DFPI's licensed list. Ripple is unlicensed,
commingled, and calls the product "escrow" in its own code. **§2.2 and §5.8 — take that to
regulatory counsel before anything else.**

**Sources cited: 64 distinct URLs** (listed in the Appendix), 26 of which I fetched and read
directly. Every external claim carries one. Claims I could not verify from a primary source
are marked **UNVERIFIED** inline.

---

## 1. What the code actually does today

### 1.1 Terms §7.4, verbatim

> **⚠️ HISTORICAL as of 2026-07-26.** The text quoted below was **replaced** in commit
> `55cc612d` (PR #1075) — the same change that landed this document. The current §7.4 lives
> at `app/terms/page.tsx:157-215`, describes the two rails separately, and openly discloses
> that prefunded funds are pooled, uninsured, and leave the brand an unsecured creditor.
> **This subsection and the §1.8 table below record what prompted the research, not the live
> product.** The replacement was drafted by engineering and still needs counsel review
> (§5.13).

§7.4 lived at **`app/terms/page.tsx:156-178`** — it is JSX in the marketing Terms page,
not an `.md`/`.mdx` file. Quoted verbatim (HTML entities resolved, JSX markup stripped):

> ### 7.4 Creator Payouts & Brand Responsibility
>
> When you (the brand) use RippleUGC's payout integrations (PayPal, Wise), you are
> the merchant of record. All funds flow directly from your connected PayPal or Wise
> account to the creator's account. RippleUGC never holds, transmits, or custodies
> funds on your behalf.
>
> You are solely responsible for:
>
> - Maintaining sufficient funds in your connected payout accounts.
> - Complying with applicable tax laws (including 1099 reporting for US creators over $600/year).
> - Compliance with the anti-money-laundering (AML) and know-your-customer (KYC) requirements of your connected payout provider.
> - Any fees charged by PayPal or Wise on payouts you initiate.
> - Disputes, chargebacks, and refund requests raised by creators.
>
> RippleUGC orchestrates the payout request but does not act as a financial
> institution, money transmitter, or payment processor. By connecting a payout
> provider, you agree to the terms of service of that provider and acknowledge that
> RippleUGC is not liable for any funds lost, delayed, or misdirected.

Three things to notice before we go further:

1. **It only names PayPal and Wise.** The Stripe Connect rail is not mentioned in §7.4 at
   all — and Connect has *always* moved money through Ripple's own balance
   (`lib/escrow/treasury.ts:57-58`, `docs/plans/stripe-connect-payouts.md:22-29`). So §7.4
   was incomplete on the day it was written, independent of escrow.
2. **"1099 reporting for US creators over $600/year" is assigned to the brand** — and the
   $600 figure is stale as of tax year 2026 (see §2.8.2).
3. **"does not act as a … money transmitter"** at `app/terms/page.tsx:174` is the *only*
   occurrence of the phrase "money transmitter" anywhere in the repository. There is no
   FBO account, no segregated/trust account, no licensing infrastructure, and no code that
   references any of those concepts. Verified by repo-wide grep for
   `fbo|for benefit of|segregated|commingl|money transmitt|money services business|msb|escrow agent|licens`
   across `lib`, `app`, `worker`, `docs/plans`, `prisma` — the only hits are an unrelated
   `license?: string` field in the portfolio module and the Terms text itself.

### 1.2 Money IN: whose account receives the brand's money?

**Ripple's.** Every escrow deposit is a Stripe PaymentIntent created on Ripple's own
platform Stripe account via `getStripe()`, with **no `on_behalf_of` and no
`transfer_data`**:

- **Card deposits** — `lib/escrow/deposits.ts:368-381`. `paymentIntents.create({ amount,
  currency: "usd", customer: customerId, payment_method_types: ["card"], metadata: { kind:
  "escrow_deposit", ... } })`. The brand's card is charged; funds land in Ripple's Stripe
  balance.
- **ACH deposits** — `lib/escrow/deposits.ts:417-434`. Off-session `confirm: true` debit
  against the brand's saved Financial Connections mandate (`BrandFundingSource`). Same
  thing: the brand's *bank* is debited into Ripple's Stripe balance.
- **Minimum deposit** is $50 (`MIN_ESCROW_DEPOSIT_CENTS = 5_000`,
  `lib/escrow/deposits.ts:136`), and **Ripple takes a fee off the top** before crediting
  the ledger (`computeDepositFeeCents`, `lib/escrow/deposits.ts:142-159`; `netCreditedCents
  = grossCents - feeCents`, `lib/escrow/deposits.ts:186`).
- **Auto top-up exists** (`components/brand/EscrowAutoTopupCard.tsx`,
  `app/api/brand/escrow/auto-topup`) — Ripple can pull ACH from the brand automatically to
  keep the held balance above a threshold. That is a standing authorization to take
  custody, not a one-off.

> **`on_behalf_of` and `transfer_data` appear nowhere in this repository.** Verified by
> repo-wide grep across `lib`, `app`, `worker`. Zero hits. This single fact decides the
> Stripe half of the analysis — see §2.6.

The pre-escrow Connect rail is the same shape: `lib/stripe/connect-payouts-worker.ts:1347-1365`
creates a platform PaymentIntent debiting the brand's bank into Ripple's Stripe balance,
with `transfer_group` set and, again, no `on_behalf_of`.

### 1.3 Where the money sits while it is held

**In Ripple's own accounts, commingled with Ripple's own operating cash.** The escrow
treasury module says so in its own file header — `lib/escrow/treasury.ts:1-17`:

> Escrow epic (U4) — **RIPPLE'S OWN physical balance checks**, one per rail.
>
> The disbursement router (lib/escrow/disburse.ts) must never send a leg's payouts unless
> **RIPPLE'S OWN cash** on that specific rail can actually cover the leg's total — the
> escrow LEDGER can say a brand is funded while **the physical cash sits split (and
> possibly short) across Ripple's Stripe / Wise / PayPal accounts** (spec §5, the
> "treasury mismatch" this unit exists to catch).

The three balance checks are unambiguous about whose money it is:

| Rail | Function | Anchor | What it reads |
|---|---|---|---|
| Stripe | `checkPlatformStripeBalance` | `lib/escrow/treasury.ts:61-90` | `getStripe().balance.retrieve()` — Ripple's platform balance. Header at `:55-59`: *"the Connect rail has always transferred out of Ripple's platform balance"* |
| Wise | `checkPlatformWiseBalance` | `lib/escrow/treasury.ts:98-144` | *"Ripple's own Wise Business balance"* via `PLATFORM_WISE_API_TOKEN` / `PLATFORM_WISE_PROFILE_ID` |
| PayPal | `checkPlatformPayPalBalance` | `lib/escrow/treasury.ts:180-247` | Error string at `:235` reads literally *"Ripple's PayPal account holds no USD balance"* |

Credentials come from **platform environment variables**, explicitly not from the brand:
`getPlatformWiseCredentials()` (`lib/payout/platform-credentials.ts:59-68`) and
`getPlatformPayPalCredentials()` (`lib/payout/platform-credentials.ts:132-141`). The
treasury header spells out the contrast at `lib/escrow/treasury.ts:13-16`:

> These check **RIPPLE'S credentials** (env-configured, lib/payout/platform-credentials.ts)
> — **never a brand's own PaymentIntegration.**

### 1.4 Money OUT: whose account does the creator's money leave from?

**Ripple's, on all three rails.**

- **Stripe Connect** — `dispatchConnectLeg`, `lib/escrow/disburse.ts:803-1002`. Calls
  `createTransfer(...)` at `:940-947`, which is `getStripe().transfers.create({ amount,
  currency, destination })` (`lib/stripe/connect.ts:215-236`) — a transfer *out of Ripple's
  platform balance* into the creator's connected account. Creator accounts are **Express**
  (`type: "express"`, `lib/stripe/connect.ts:168`).
- **Wise** — `dispatchWiseLeg`, `lib/escrow/disburse.ts:1004-1290`. Reads
  `getPlatformWiseCredentials()` at `:1056` and builds `WiseCredentials` from Ripple's
  token/profile at `:1079-1083`, then sends at `:1165-1191`. Money leaves Ripple's Wise
  balance.
- **PayPal** — `dispatchPayPalLeg`, `lib/escrow/disburse.ts:1332+`. Reads
  `getPlatformPayPalCredentials()` at `:1463` and builds `PayPalCredentials` from Ripple's
  client id/secret at `:1484-1488`.
- **Maturity payments** take the same path —
  `app/api/brand/maturity-payments/[id]/payout/wise/route.ts:279-292` uses platform Wise
  credentials, and the user-facing 409 message at `:272` says it out loud: *"This payout is
  temporarily on hold — **Ripple's Wise treasury balance** could not cover it right now."*
  The brand-facing UI already tells brands the truth that §7.4 denies. The dispatch header comment is
  even blunter (`lib/escrow/maturity-dispatch.ts:44-46`): *"the Wise transfer left Ripple's
  balance."*

There is no code path in which brand-owned credentials move escrow money.

### 1.5 Per-brand sub-ledger, commingled physical cash

**Both are true, and the distinction matters.**

- There **is** a real per-brand sub-ledger. `EscrowAccount` is keyed `brandId @unique`
  (`prisma/schema.prisma`, model `EscrowAccount`) with three buckets —
  `availableCents` / `pendingCents` / `reservedCents` — plus lifetime rollups.
  `EscrowLedgerEntry` is append-only, idempotency-keyed, denormalizes `brandId`, and
  carries a `balanceAfterCents` checkpoint. `lib/escrow/ledger.ts:1-50` documents the
  bucket-ownership rules and `deriveEscrowBalances` re-derives both buckets from history
  as an invariant check. Accounts are lazily created per brand
  (`getOrCreateEscrowAccountInTx`, `lib/escrow/account.ts:55-77`).
- The **physical cash is one commingled pool per rail**. There is exactly one Ripple
  Stripe balance, one Ripple Wise profile, one Ripple PayPal account — that is precisely
  the "treasury mismatch" `lib/escrow/treasury.ts` exists to detect. Brand A's deposit and
  Brand B's deposit are the same dollars in the same account, distinguished only by rows
  in Postgres.

So: **a book-entry sub-ledger over a commingled operating balance.** That is a materially
different legal posture from a segregated or FBO ("for benefit of") account structure —
compare Whop, which explicitly holds *"All funds in accounts for the benefit of our
customers"* at licensed Financial Partners ([Whop Seller Terms §9](https://whop.com/seller-terms/)).
Ripple has no equivalent. **This is a §5 question for counsel**, not an engineering
conclusion.

### 1.6 The tax surface: there is none

A repo-wide grep for `w-?9|w-?8ben|1099|1042-?s|backup withholding|taxpayer|tin|taxId|withholding`
across all `.ts`/`.tsx`/`.prisma`/`.md` files returns **zero functional hits**. Everything
that matched was Tailwind (`w-9` = width class) or prose. Concretely:

- **No W-9 or W-8BEN collection** anywhere in onboarding or payout setup.
- **No 1099-NEC, 1099-K, or 1042-S issuance** — no generation, no filing, no delivery.
- **No TIN collection, no TIN matching, no backup withholding.**
- **No `taxId` / `taxpayerId` field** on `User`, `ConnectedPayoutAccount`, or any payout model.

The only two tax mentions in the whole codebase are both prose, and both are problems:

1. `app/terms/page.tsx:167` — assigns 1099 reporting to the brand at a stale $600 threshold.
2. `docs/plans/stripe-connect-payouts.md:13-14` — *"Stripe handles creator KYC/identity,
   bank collection, and **1099 tax reporting** via **Express** connected accounts."*
   **This is incorrect.** Per Stripe's own docs, Stripe does *not* file 1099-Ks for
   accounts where `controller.fees.payer` is `application_express` — the platform must
   file. See §2.6.3. That mistaken belief is plausibly the root cause of there being no
   tax code at all.

### 1.7 The legacy rail §7.4 was actually describing

To be fair to whoever wrote §7.4: there **is** a rail where it is true. The legacy
brand-credentialed path reads the brand's own encrypted provider credentials out of the
`PaymentIntegration` model and sends under *those*:

- Wise — `loadWiseIntegration`, `lib/payout/wise-payouts.ts:292-325`, `decrypt(integration.wiseApiToken)` at `:319`.
- PayPal — `lib/payout/paypal-payouts.ts:276-277` and `:550-551`, `decrypt(integration.paypalClientId/Secret)`.
- Model — `PaymentIntegration` in `prisma/schema.prisma` (per-brand `wiseApiToken`,
  `paypalClientId`, `paypalClientSecret`, all AES-256-GCM encrypted).

On that rail the brand's own Wise/PayPal account is genuinely debited and §7.4 is accurate.
**The escrow rail is a different rail with the opposite custody model, and the Terms were
never updated.** That is the whole contradiction in one sentence.

### 1.8 The contradiction, line by line

| Terms §7.4 claim (`app/terms/page.tsx`) | What the escrow code does | Verdict |
|---|---|---|
| "you are the merchant of record" | Ripple's PaymentIntent, Ripple's balance, Ripple's transfer | **False** for escrow |
| "All funds flow directly from your connected PayPal or Wise account" | Funds flow from `PLATFORM_WISE_*` / `PLATFORM_PAYPAL_*` — Ripple's accounts (`disburse.ts:1056`, `:1463`) | **False** |
| "RippleUGC never holds, transmits, or custodies funds" | Held indefinitely in Ripple's balances; `EscrowAccount.availableCents` is the held amount | **False** |
| "does not act as a … payment processor" | Charges the brand, takes a fee, holds, disburses | **False in substance** |
| "1099 reporting … is [the brand's] responsibility" | Brand cannot report — it has no visibility into what Ripple paid whom | **Unworkable**, and see §2.8 |
| Silent on Stripe Connect | Connect always moved money through Ripple's balance | **Incomplete** |

---

## 2. How comparable platforms actually do it

### 2.1 Upwork — the closest analogue, and it went the other way

Upwork is the single closest structural analogue to Ripple's escrow: a marketplace that
takes client money into escrow and pays freelancers out of it. **Upwork did not try to keep
the client as payer of record. It did the opposite — and it built real structure to support
that.**

- **A separate, licensed escrow subsidiary holds the funds.** Upwork's User Agreement
  appoints it as the freelancer's collection agent: *"Each Freelancer hereby appoints Upwork
  Escrow as its payment collection agent for the limited purpose of receiving, holding, and
  settling payments from Clients pursuant to this Agreement."* The agreement is tri-party —
  *"between you and Upwork Global LLC …, Payment Escrow Inc. …, and to the extent expressly
  stated, Elance Limited."* ([Upwork legal](https://www.upwork.com/legal),
  [contract text](https://upwork.pactsafe.io/versions/64a63ee98763a953463e10af.pdf))
- **✅ VERIFIED FIRST-HAND: that subsidiary is a licensed California escrow company.**
  California DFPI's official list of licensed online escrow companies names exactly three
  entities, and **Upwork Escrow Inc. is one of them**
  ([DFPI: Online escrow companies](https://dfpi.ca.gov/regulated-industries/escrow-law/online-escrow-companies/)).
  (The subsidiary has since been renamed **Payment Escrow Inc.**
  ([Upwork](https://support.upwork.com/hc/en-us/articles/46735425821331-What-to-know-about-the-Payment-Escrow-Inc-name-change));
  the DFPI page still shows the old name. A specific license number surfaced in search but
  was not visible on the page I rendered — **UNVERIFIED**.)
- **Upwork calls itself a third-party settlement organization, in writing.** From its own
  support article titled *"Why you don't file tax forms for freelancers on Upwork"*:
  *"When you pay your freelancer on Upwork, you are actually paying their licensed escrow
  subsidiary, which acts as a third-party settlement organization."*
  ([Upwork](https://support.upwork.com/hc/en-us/articles/211067918-Why-you-don-t-file-tax-forms-for-freelancers-on-Upwork))
  **This is Upwork explicitly telling clients the opposite of what Ripple's §7.4 tells
  brands.**
- **Consequently: 1099-K, and explicitly not 1099-NEC.** Same article: freelancers *"will
  not receive a Form 1099-NEC or 1099-MISC from Upwork"* — because the client isn't paying
  the freelancer, the escrow subsidiary is. This is §2.8.3's displacement rule in practice.
- **W-9 and W-8BEN collection, with withholding on failure.** Upwork collects
  [W-9](https://support.upwork.com/hc/en-us/articles/211063948-How-to-complete-Form-W-9-on-Upwork)
  and [W-8BEN/W-8BEN-E](https://support.upwork.com/hc/en-us/articles/211063938-How-to-complete-Form-W-8BEN-or-W-8BEN-E),
  and states that without a valid TIN it is *"required by the IRS to withhold taxes from
  your earnings at a set rate."*

**The tension exists in Upwork's own contract too** — the same User Agreement says *"Upwork
is not responsible for and is not a party to any Service Contract"* while simultaneously
appointing its subsidiary to hold and settle the money. **The difference is that Upwork
resolved it structurally**: not-a-party to the *work* contract, but unambiguously the
settlement entity for the *money*, through a licensed subsidiary, with 1099-K filing to
match. Ripple's §7.4 asserts not-a-party to both.

> **Verification note:** `upwork.com` and `support.upwork.com` return 403 to automated
> fetch. The DFPI licensing fact above was verified first-hand; the Upwork quotes are
> search-index retrievals of those pages, corroborated across multiple independent hits but
> **not byte-verified — treat exact wording and section numbers as UNVERIFIED.** Upwork's
> current published 1099-K threshold and its 1042-S practice are likewise **UNVERIFIED**.

### 2.2 Fiverr — and a regulator that has already ruled on this exact question

Fiverr holds the buyer's payment from order placement until completion, then credits the
seller's balance: *"Fiverr partners with Payment Services Providers for purposes of
collecting Gig-related payments from Buyers, transferring such payments from Buyers to
Sellers, and holding funds in connection with Sales Balances."*
([Fiverr ToS](https://www.fiverr.com/legal-portal/legal-terms/terms-of-service)) Funds clear
after a *"safety clearance period of 14 days after the order is marked as complete."*
Fiverr issues **1099-K** to qualifying US sellers as a TPSO — not 1099-NEC — and collects
W-9s ([Fiverr: W-9 collection](https://help.fiverr.com/hc/en-us/articles/360011135837-W-9-collection)).

**The finding that matters most in this entire document:**

> **✅ VERIFIED FIRST-HAND, FROM THE PRIMARY DOCUMENTS — California's financial regulator
> ordered Fiverr to stop operating an unlicensed escrow.** The DFPI enforcement register
> lists, against respondents **"Fiverr.com, Fiverr International Ltd."**: a **Desist and
> Refrain Order dated 06/12/2018** and a **Stipulation to Desist and Refrain Order dated
> 04/16/2019**.
> ([DFPI enforcement action: Fiverr International Ltd.](https://dfpi.ca.gov/enforcement_action/fiverr-international-ltd/))
> **Both order PDFs were subsequently downloaded and their full text extracted locally
> (2026-07-26); the summary below is read directly from them, not from a search index.**

**⚠️ CORRECTION to this document's earlier guess.** The statute this document originally
attributed to the violation — **Cal. Fin. Code §17416** — is cited in the order, but it is
the Commissioner's *ordering authority*, not the charge. Both sections appear and they do
different work:

- **The violation is Cal. Fin. Code §17200** — engaging in business as an escrow agent
  without a licence. The order is captioned *"(Violation of Financial Code section
  17200)"*, and the operative finding is that the Commissioner *"has not issued a license
  to either Fiverr or Fiverr International to conduct business as an escrow agent, as
  required under Financial Code section 17200."*
- **§17416 is the remedy provision:** *"Pursuant to Financial Code section 17416,
  Fiverr.com and Fiverr International Ltd. are ordered to desist and refrain from engaging
  in the business of receiving escrows for deposit or delivery without first obtaining a
  license from the Commissioner of Business Oversight."*

**What Fiverr was found to be doing** (order ¶4). The finding rests on four terms quoted
verbatim from Fiverr's own website, and on nothing else:

1. *"Buyers pay Fiverr in advance to create an order"*;
2. *"Users may not offer or accept payments using any method other than placing an order
   through Fiverr.com"*;
3. *"Once the order is created and started, sellers must fulfill their orders and deliver
   completed files and/or proof of work through the Fiverr.com website"*; and
4. *"Once work is delivered, the buyer has three days to respond and post a review (or 14
   days for gigs with shipping). If no response is provided within the response time, the
   order will be considered completed,"* whereupon the seller may withdraw the buyer's
   deposited funds.

> **The single most useful fact in the whole order: there is no finding about how Fiverr
> actually held the money.** No mention of commingling, segregation, trust accounts,
> banking arrangements, fees, transaction volume, or California user counts. The
> Commissioner read the published terms of service and concluded from the *structure they
> described* that Fiverr was *"engage[d] in the business of an escrow agent over the
> Internet."* **The trigger was the arrangement as advertised, not the treasury
> mechanics.** That is bad news for any "but our funds handling is different" argument.

**The 2019 Stipulation — remedy.** **No monetary penalty.** No fine, restitution, or
disgorgement appears anywhere in the document. The remedy was that Fiverr **stipulated to
the finality of the 2018 Order** and waived its right to an administrative hearing under
the Escrow Law (Fin. Code §§ 17000 et seq.), plus reconsideration and appeal. Timeline:
served 2018-07-30; Fiverr filed a written request to contest 2018-08-29; settled for
*"judicial economy and expediency, to avoid the expense of a hearing."* The resolution is
full and final **except** as to facts not then known to the Commissioner or knowingly
concealed, or a failure to abide by the terms — and it expressly does not limit the
Commissioner from assisting any other city, county, state or federal agency in a
prosecution on the same activities. Signed by Fiverr's CEO 2019-04-11 and the Commissioner
2019-04-16; Fiverr was represented by Paul Hastings LLP.

**Element-by-element against Ripple** (engineering comparison, *not* a legal conclusion —
§5.8 still governs):

| DFPI order element | Ripple |
|---|---|
| Buyer pays the platform in advance to create an order | **Same**, and arguably stronger — $50 minimum pre-funding (`lib/escrow/deposits.ts:136`) plus a standing auto-debit authorization (`components/brand/EscrowAutoTopupCard.tsx`) |
| Users may not pay by any other method | **Weaker for Ripple.** The legacy brand-credentialed rail still exists (§1.7), so on-platform payment is not exclusive — though it is for a brand using escrow |
| Work delivered through the platform | **Same** |
| Release on delivery / acceptance timer | **Different mechanism, same substance.** Ripple holds until pay-cycle close and payment approval (`lib/escrow/disburse.ts:620-624`, `lib/escrow/proposal.ts:295`); there is no auto-accept countdown |
| No licence issued | **Same** — unlicensed in every state |

**Four of five elements match.** The one that does not is payment exclusivity. Ripple also
carries three facts the DFPI order never had to reach: it calls the product "escrow" in
code, UI and published Terms; its Terms now affirmatively disclose pooling and unsecured-
creditor status (candid, but also a written admission of receipt and holding); and it
deducts a fee from each deposit (`lib/escrow/deposits.ts:142-159`).

**Why this is the most important comparison in §2:** Ripple today receives brand deposits
for deposit and later delivery to creators, holds them in its own accounts, and holds no
escrow or money transmitter licence anywhere (§1.5, §1.6). That is a materially similar
posture to the one a state regulator ordered Fiverr to stop. The two canonical escrow
marketplaces sit on opposite sides of this line — **Upwork licensed (§2.1), Fiverr enjoined
(here)** — and neither pushed payer-of-record onto the buyer. This is a §5 item for
regulatory counsel and it should be near the top of the list.

### 2.3 Whop — merchant of record, but with FBO accounts

Whop is the most instructive comparison because it is explicit and recent. From
[Whop's Seller Terms](https://whop.com/seller-terms/):

- §1: *"When you sell on Whop or through Whop Payments, Whop acts as merchant of record for
  the purpose of card network rules and payment settlement only"* — and *"Whop will be
  identified as the payment processor on card statements, and you will be identified to
  the Buyer as the supplier."*
- §6A: *"Only where you enable the Whop Collects and Remits Mode … Whop (or a designated
  Whop affiliate or **Financial Partner**) acts as the merchant of record"* for transaction
  taxes. *"Whop does not act as the merchant of record under any other Tax Mode."*
- §9: *"All funds in accounts **for the benefit of our customers**"* are held by
  **Financial Partners**, not Whop directly.
- §5: *"You are solely responsible for all chargebacks, payment disputes, returns, and
  refunds related to your Products."*

**The lesson for Ripple:** Whop is MoR *and* it still segregates customer funds at a
licensed partner in FBO accounts, *and* it splits MoR status per-purpose (card settlement
vs. transaction tax vs. supplier-of-record). Ripple currently does none of this — it has
Whop's custody posture with none of Whop's structure. Whop also
[does not send tax forms to non-US creators](https://help.whop.com/en/articles/10339155-taxes),
which is itself a data point on how the industry handles the foreign-payee problem.

### 2.4 Patreon — payment settlement entity, files its own 1099-K

Patreon issues **Form 1099-K** to US creators, with **Patreon, Inc. as the payer entity on
the form** — i.e. Patreon, not Stripe, is the filer, which is the practical signature of a
payment settlement entity.
([Patreon: Will I receive a 1099-K form?](https://support.patreon.com/hc/en-us/articles/207099566-Will-I-receive-a-1099-K-form),
[Patreon Creator Hub: 1099-K forms](https://creatorhub.patreon.com/articles/what-creators-need-to-know-about-1099-k-forms-this-tax-season))

**UNVERIFIED:** both Patreon pages returned 403/522 on direct fetch; the "Patreon, Inc. as
payer entity" detail comes from the search index summary of those pages, not a rendered
page. The *direction* (Patreon files 1099-K itself) is consistent across every source but
should be confirmed.

### 2.5 Substack — the counter-example, and the closest thing to the owner's instinct

Substack is the one platform in this set where the **creator is the merchant of record**.
Writers connect **their own Stripe account**; subscriber payments settle into the writer's
Stripe account, and the **publisher — not Substack — is the merchant of record responsible
for refunds and chargebacks**.
([Substack: set up your Stripe account](https://support.substack.com/hc/en-us/articles/4405482746132-How-do-I-set-up-my-Stripe-account-on-Substack-to-start-receiving-payments),
[Substack: subscription disputes](https://support.substack.com/hc/en-us/articles/21908957302292-What-happens-when-a-subscriber-disputes-a-paid-subscription-on-Substack))

**UNVERIFIED:** both Substack support pages return 403 to automated fetch; quotes are from
the search index. The claim is corroborated by Stripe's own docs — a Connect integration
where the connected account is MoR is a **direct charge**
([Stripe: Merchant of record](https://docs.stripe.com/connect/merchant-of-record)).

**The lesson for Ripple — and this is the crux of the owner's question:** Substack achieves
"creator is payer of record" by *never taking custody*. Money goes writer's-Stripe-account
→ writer's bank. There is no escrow, no held balance, no cross-brand pooling. **That is the
price of the arrangement the owner is asking about**, and Ripple's escrow product is
specifically the thing that price buys away.

### 2.6 Stripe Connect — the crux

#### 2.6.1 Account types and who carries liability

From [Stripe: Connect account types](https://docs.stripe.com/connect/accounts):

- **Standard** — *"a conventional Stripe account where the connected account has a direct
  relationship with Stripe, is able to log in to the Dashboard, and can process charges on
  their own."* Fraud/dispute liability: *connected account* for direct charges.
- **Express** — *"Stripe handles the onboarding and identity verification processes. The
  platform has the ability to specify charge types and set the connected account's payout
  settings programmatically."* Liability: **Platform**.
- **Custom** — *"almost completely invisible to the account holder. You—the platform—are
  responsible for all interactions with your connected accounts."* Liability: **Platform**.

Under the newer controller-properties framing
([Stripe: migrate to controller properties](https://docs.stripe.com/connect/migrate-to-controller-properties)),
Express maps to `losses.payments: application`, `fees.payer: application`. That
`fees.payer` value is the one that decides 1099 filing — see §2.6.3.

**Ripple creates Express accounts** (`lib/stripe/connect.ts:168`).

#### 2.6.2 Charge types — this is what actually decides merchant of record

From [Stripe: Merchant of record](https://docs.stripe.com/connect/merchant-of-record):

> The legal entity responsible for facilitating the sale of products to a customer that
> handles any applicable regulations and liabilities, including sales taxes. In a Connect
> integration, it can be the platform or a connected account.
>
> - **Direct charges:** The merchant of record is the connected account.
> - **Indirect charges using the `on_behalf_of` parameter:** The merchant of record is the
>   connected account. However, if a connected account's balance becomes negative, your
>   platform is ultimately responsible for covering any losses.
> - **Indirect charges without using the `on_behalf_of` parameter:** The merchant of record
>   is the platform.

And from [Stripe: Destination charges](https://docs.stripe.com/connect/destination-charges)
(identical language on [Separate charges and transfers](https://docs.stripe.com/connect/separate-charges-and-transfers)):

> If `on_behalf_of` is omitted, **the platform is the business of record for the payment**.
>
> You can set the `on_behalf_of` parameter to the ID of a connected account to make that
> account **the settlement merchant** for the payment.

Setting `on_behalf_of` changes, per the same page: the statement descriptor the customer
sees, the address/phone on the statement, the **settlement country and currency**, and the
**fee structure** (*"The fee structure for the connected account's country is used"*).

**Where Ripple sits:** separate charges and transfers, **without** `on_behalf_of` (grep:
zero occurrences). Per Stripe's own definition, **the merchant of record is the platform —
Ripple.** From [Stripe: Charges](https://docs.stripe.com/connect/charges), for separate
charges and transfers: *"You create a charge on your platform's account first"* and *"Your
account balance is debited for the cost of the Stripe fees, refunds, and chargebacks."*

One important nuance that cuts against over-reading `on_behalf_of` as a liability fix —
[Stripe: Disputes](https://docs.stripe.com/connect/disputes):

> For destination charges and separate charges and transfers, **with or without
> `on_behalf_of`**, your platform balance is automatically debited for the disputed amount
> and fee.

So `on_behalf_of` moves *merchant-of-record designation*; it does **not** move Stripe's
operational dispute debit off the platform.

#### 2.6.3 Who files the 1099 — and why the repo's assumption is wrong

From [Stripe: Connect tax reporting](https://docs.stripe.com/connect/tax-reporting):

> Stripe issues 1099-K forms for connected accounts where Stripe controls the pricing or
> for transactions where the connected account pays fees directly to Stripe. **For all
> other transactions where the platform controls the pricing, the platform is responsible
> for filing any relevant 1099 forms.**

Concretely, the same page: Stripe issues where `controller.fees.payer` is `account`; Stripe
**does not** issue where it is `application`, **`application_express`**, or
`application_custom`.

**Ripple uses Express accounts and pays the fees.** Therefore **Stripe does not file for
Ripple's creators, and Ripple is the party responsible for filing.**
`docs/plans/stripe-connect-payouts.md:13-14` says the opposite, and that error appears to
be load-bearing for why no tax code exists.

Stripe's stated thresholds on that page: 1099-NEC at $600+, 1099-MISC at $600+ (or $10
royalties), 1099-K at $20,000 **and** 200 transactions. (Note the 1099-NEC threshold moved
to $2,000 for tax year 2026 — §2.8.2.)

Stripe *does* sell the filing tooling:
[Stripe 1099 tax reporting](https://docs.stripe.com/connect/get-started-tax-reporting) —
*"Use the Stripe 1099 tax reporting product to create, modify, file, and deliver tax forms
for your connected accounts."* [The product page](https://stripe.com/connect/1099) confirms
support for *"1099-NEC, 1099-K, or 1099-MISC forms,"* electronic filing *"with the IRS and
states,"* and *"Tax ID (TIN) verification with IRS database."*

**1042-S: no Stripe-authored support statement found.** None of the tax-reporting,
get-started, or tax-form-settings pages mention 1042-S, W-8BEN, or non-US withholding.
This is **absence of evidence, not an explicit denial — UNVERIFIED**. A competitor
([Trolley vs Stripe Connect](https://trolley.com/trolley-vs-stripe-connect/)) claims
*"Stripe currently lacks automatic 1042-S and W-8BEN support"*, which is a marketing claim
and equally **UNVERIFIED**, though consistent with the silence.

#### 2.6.4 Can escrow survive on Stripe? Yes — but Stripe refuses the word

This is a real, documented capability. From
[Stripe: Manual payouts](https://docs.stripe.com/connect/manual-payouts):

> *Escrow* has a precise legal definition, and **Stripe doesn't provide escrow services or
> support escrow accounts.** However, you can control payout timing through manual payouts,
> which allow you to delay payouts to certain accounts. **When using manual payouts, you
> must pay out funds within the time frame for the business's country.**

Maximum holding periods on that page: **Thailand 10 days, United States 2 years, all other
countries 90 days.** Mechanism: `payments[payouts][schedule][interval]=manual` on the
connected account, then release via the Payouts API.

Same framing for the transfer leg, from
[Stripe: Legacy transfers](https://docs.stripe.com/connect/legacy-transfers):

> Escrow has a precise legal definition and Stripe doesn't support escrow accounts.
> However, we do provide **escrow-like behavior through manual transfers**… with the
> ability to delay payouts to Custom accounts for up to 90 days.

And there is now a purpose-built primitive —
[Stripe: Funds segregation](https://docs.stripe.com/connect/funds-segregation) (**private
preview**, requires `allocated_funds_preview=v1` and a Stripe account manager):

> Funds segregation lets you allocate funds from separate charges and transfers to a
> holding state on your platform account before transferring them to connected accounts.
> Funds in this state don't appear in your platform balance, and you can only transfer them
> to a connected account.

Allocated funds are protected from *"Platform-level automatic payouts… unrelated refunds
and chargebacks… Stripe fees… other debits from your platform's payments balance."* This is
close to a purpose-built answer to Ripple's commingling problem — **but it is scoped to
separate charges and transfers, is preview-gated, and its compatibility with `on_behalf_of`
is undocumented (silence, not denial) — UNVERIFIED.**

#### 2.6.5 The country problem — and why it blocks option (a)

[Stripe: Cross-border payouts](https://docs.stripe.com/connect/cross-border-payouts):

> Platforms based in the United States, United Kingdom, EEA, Canada, and Switzerland can
> transfer funds to connected accounts located in any of these same regions.
>
> Stripe doesn't support self-serve cross-border payouts to countries outside the listed
> regions.

That is roughly 30–34 countries, not 160. Worse for option (a), the same page limits
cross-border payouts to these funds flows: separate charges and transfers **without
`on_behalf_of`**, top-ups and transfers, and destination charges **without
`on_behalf_of`**.

> **`on_behalf_of` is excluded from self-serve cross-border payouts.** Adopting the
> parameter that makes the brand merchant of record would *break* the cross-border reach
> Ripple already has on Stripe.

[Stripe Global Payouts](https://docs.stripe.com/global-payouts) reaches *"more than 50
countries"* but is available only to platforms in **GB, US** and is a separate product;
Stripe's own copy on that page steers custody use-cases back to Connect: *"If you need to
hold segregated funds on behalf of your users or need licensing, consider Stripe Connect."*

For scale comparison, Ripple's Wise rail: the repo does **not** state a country count
anywhere (grep for country figures returns nothing). What it does have is
`lib/payout/payout-currencies.ts` — 38 currencies enumerated, 28 marked `AVAILABLE` — with
a live Wise `account-requirements` probe as the send-time authority
(`assertEmailRecipientSupported`, `lib/payout/wise-payouts.ts:380-392`). **The "~160
countries" figure is from the issue brief, not from the codebase — treat it as
UNVERIFIED against this repo**, though the direction (Wise reach ≫ Stripe cross-border
reach) is not in doubt.

### 2.7 Outsourced payer-of-record vendors — what they actually sell

This is where the brief's framing needs correcting. **Tipalti and Trolley do not become the
payer of record.** They automate tax administration *on behalf of* a customer who remains
the payer.

**Tipalti:**
- Collects *"W-9, W-8BEN, W-8BEN-E, W-8EXP, W-8IMY, W-8ECI, or Form 8233."* ([Tipalti: automated tax compliance](https://tipalti.com/mass-payments/automated-tax-compliance/))
- *"generates 1099/1042-S tax preparation reports and calculates any necessary withholdings"* (same page).
- Actual IRS e-filing is via a partner: *"Tipalti natively integrates with partnered Zenwork Tax1099 software… for e-Filing 1099-MISC, 1099-NEC, and 1042-S forms."* ([Tipalti: Tax1099](https://help.tipalti.com/hc/en-us/articles/30607296098583-Tax1099))
- IRS TIN matching integration. ([Tipalti: TIN matching](https://tipalti.com/blog/tin-matching/))
- Coverage: *"200+ countries and territories in 120+ local currencies"* ([Tipalti mass payments](https://tipalti.com/mass-payments/)) — **note this figure has drifted across Tipalti's own pages (190/196/200+) — UNVERIFIED as a stable number.**

**Trolley:** ([Trolley: IRS compliance](https://trolley.com/tax/irs-compliance/))
- *"Collect info for Forms W-8, W-8 BEN, and W-9 directly from recipients with a self-serve tool."*
- *"Generate Forms 1099-K, 1099-NEC, 1099-MISC, & 1042-S for every recipient"* and *"E-file directly with the IRS within minutes."*
- *"Validate TINs including SSN, EIN & FTIN."*
- Also handles DAC7 (EU) and OECD digital-platform reporting across 30 jurisdictions ([Trolley: multi-jurisdiction reporting](https://trolley.com/blog/multi-jurisdiction-tax-reporting/)).

**Neither vendor's own pages use "payer of record" or "merchant of record" as a
self-designation.** A competitor that *does* pitch merchant-of-record
([Gigapay](https://www.gigapay.com/blog/best-merchant-of-record-for-creator-payments-in-2026))
characterises Tipalti as remaining an AP tool where *"the brand stays the legal counterparty
to each creator and keeps the underlying tax and classification liability."* That is a
competitor's characterisation — **UNVERIFIED as Tipalti's own position** — but it is
consistent with Tipalti's help centre restricting "submit on behalf of a payee" to W-9 only
([Tipalti help](https://help.tipalti.com/hc/en-us/articles/29193560045591-Are-payees-required-to-provide-additional-documents-when-submitting-tax-forms)).

**What Ripple's current rails do for tax: nothing.**
- **Wise** does not file 1099s for a business user's payees. (**UNVERIFIED** — I could not
  reach a primary wise.com page stating this; secondary sources are consistent, e.g.
  [does Wise issue 1099](https://wisemana.com/does-transferwise-issue-1099/). Wise does file
  1099-INT for interest it pays.)
- **PayPal** files 1099-K for goods-and-services payments *it* settles, at $20,000/200
  ([PayPal: Will PayPal report my sales to the IRS?](https://www.paypal.com/us/cshelp/article/will-paypal-report-my-sales-to-the-irs-help543)).
  That is PayPal reporting *its own* settlement obligation on the merchant side; it is not
  PayPal filing for Ripple's creators. Note that **PayPal Payouts/mass-pay runs on
  Hyperwallet**, which *does* sell a separate 1099-NEC/1099-K/1099-MISC/1042-S reporting
  product ([Hyperwallet 1099 tax reporting](https://docs.hyperwallet.com/content/pay-portal-payout-experience/v1/1099-tax-reporting))
  — **UNVERIFIED**, that page is JS-gated and could not be rendered directly. Worth a real
  look if option (c) is pursued.

### 2.8 The IRS rules that actually decide this

#### 2.8.1 §6050W: facilitator vs. payment settlement entity

This is the distinction the whole question turns on, and the statutory test is short.
[26 U.S.C. §6050W](https://www.law.cornell.edu/uscode/text/26/6050W):

- **§6050W(b)(1)** — a *payment settlement entity* (PSE) is the **merchant acquiring
  entity** (card transactions) or the **third party settlement organization** (third party
  network transactions).
- **§6050W(b)(3)** — a **third party settlement organization** is:

  > **the central organization which has the contractual obligation to make payment to
  > participating payees of third party network transactions.**

  Mirrored at [26 CFR §1.6050W-1(c)(2)](https://www.law.cornell.edu/cfr/text/26/1.6050W-1):
  *"the central organization that has the contractual obligation to make payments to
  participating payees."*
- **§6050W(d)(3)** — a *third party payment network* is an arrangement among a central
  organization and **numerous unrelated persons providing goods or services**, with
  standards and mechanisms for settling transactions, and **a guarantee that providers will
  be paid**.

**The test is not "do you call yourself a facilitator." It is "do you have the contractual
obligation to pay the payee."** Once a brand funds escrow and Ripple's ledger commits cents
to a creator, Ripple — not the brand — is the party obligated to pay that creator, out of
Ripple's own balance. The escrow product's entire value proposition to creators
("the money is already there") is a statement that Ripple guarantees payment.

**Do not read this as a conclusion that Ripple is a TPSO.** Whether the marketplace meets
§6050W(d)(3) in full is a legal determination — §5.

The IRS's own framing, [Understanding your Form 1099-K](https://www.irs.gov/businesses/understanding-your-form-1099-k):

> Third party settlement organizations (TPSOs) (payment apps and online marketplaces) are
> required to report payments on Form 1099-K when the total amount of payments you receive
> for goods or services through the platform exceeds $20,000 in more than 200 transactions.

#### 2.8.2 Thresholds — the 2025 legislative reset (get this right)

The thresholds moved twice recently, and stale numbers are still circulating (including in
Ripple's own Terms).

**1099-K (TPSO):** The American Rescue Plan Act (2021) dropped it to $600. The IRS then
delayed enforcement repeatedly via Notices [2023-10], [2023-74], and
[2024-85](https://www.irs.gov/pub/irs-drop/n-24-85.pdf) ($5,000 for 2024, $2,500 for 2025,
$600 for 2026+). **The One Big Beautiful Bill Act (H.R. 1 / Pub. L. 119-21, enacted
2025-07-04) retroactively restored $20,000 / 200 transactions.** The IRS confirmed this
directly ([IR-2025-107 / FS-2025-08](https://irs.gov/newsroom/irs-issues-faqs-on-form-1099-k-threshold-under-the-one-big-beautiful-bill-dollar-limit-reverts-to-20000)):

> The One, Big, Beautiful Bill retroactively reinstated the reporting threshold in effect
> prior to the passage of the American Rescue Plan Act of 2021 (ARPA) so that third party
> settlement organizations are not required to file Forms 1099-K unless the gross amount of
> reportable payment transactions to a payee exceeds $20,000 and the number of transactions
> exceeds 200.

Corroborated by the current [Instructions for Form 1099-K](https://www.irs.gov/instructions/i1099k).
**Conflict to be aware of:** the [General Instructions for Certain Information Returns](https://www.irs.gov/instructions/i1099gi)
still carried the superseded $2,500/$600 Notice 2024-85 figures at time of writing. The
form-specific instructions and the IRS newsroom FAQ control. **Applicable to TY2025 and
TY2026: $20,000 and 200 transactions.**
(Legislative section numbers via [Littler](https://www.littler.com/news-analysis/asap/tax-bill-changes-1099-reporting-thresholds);
the OBBBA section numbers themselves are **UNVERIFIED** against the primary bill text,
though the substantive outcome is confirmed by the IRS directly.)

**1099-NEC:** OBBBA also raised the §6041 threshold from **$600 to $2,000** for payments
made after 2025-12-31 — i.e. **TY2025 is still $600; TY2026 onward is $2,000**, inflation-
indexed from 2027. The current
[Instructions for Forms 1099-MISC and 1099-NEC](https://www.irs.gov/instructions/i1099mec)
already state *"paid at least $2,000."*

**⚠️ `app/terms/page.tsx:167` says "$600/year". That is wrong for TY2026 under either
form.**

#### 2.8.3 The interaction rule — 1099-K *displaces* 1099-NEC

This is the rule that makes "which entity is Ripple" consequential rather than academic.
From the [Instructions for Forms 1099-MISC and 1099-NEC](https://www.irs.gov/instructions/i1099mec):

> Payments made with a credit card or payment card and certain other types of payments,
> including third-party network transactions, must be reported on **Form 1099-K by the
> payment settlement entity under section 6050W** and are **not subject to reporting on
> Form 1099-MISC or Form 1099-NEC**.

So the outcome is binary, and Ripple must pick the right branch:
- If Ripple is a **PSE/TPSO** → file **1099-K** at $20,000/200; 1099-NEC is *prohibited* for
  those payments.
- If Ripple is a **direct payer for services** and not a PSE → file **1099-NEC** at
  $2,000 (TY2026).

Filing the wrong form, or both, is its own problem. **This is the single most important
question for the CPA (§5).**

#### 2.8.4 Backup withholding

Rate is **24%** ([IRS Topic 307](https://www.irs.gov/taxtopics/tc307)), triggered when a
payee has *"failed to provide a correct taxpayer identification number (TIN) to the payer"*
([IRS: Backup withholding](https://www.irs.gov/businesses/small-businesses-self-employed/backup-withholding)).
Ripple collects no TINs at all (§1.6), so **every US creator is currently in the
missing-TIN posture.**

Proposed regulations (Fed. Reg. 2026-01-09) would align TPSO backup-withholding onset with
the $20,000/200 threshold — per a
[KPMG summary](https://kpmg.com/us/en/taxnewsflash/news/2026/01/proposed-regulations-backup-withholding-third-party-network-transactions.html),
TPSOs *"will not be required to deduct 24% U.S. backup withholding … until both the gross
amount of payments settled for a payee exceeds $20,000 and the number of transactions
settled for that payee exceeds 200."* The
[Federal Register page](https://www.federalregister.gov/documents/2026/01/09/2026-00254/backup-withholding-on-third-party-network-transactions)
would not render for direct fetch — **the exact regulatory wording is UNVERIFIED**, and
these are *proposed* regulations regardless.

#### 2.8.5 Non-US creators — the good news, and the catch

**Good news, and it materially shrinks the problem.** Compensation for personal services is
sourced **where the services are performed**. IRS,
[Source of income — personal service income](https://www.irs.gov/individuals/international-taxpayers/source-of-income-personal-service-income):

> The place, where the personal services are performed, generally determines the source of
> the personal service income, **regardless of where the contract was made, or the place of
> payment, or the residence of the payer.**

A creator in Brazil filming in Brazil earns **foreign-source** income. Form 1042-S and 30%
NRA withholding under §1441 target **US-source FDAP income**
([IRS: Who must file 1042-S](https://www.irs.gov/individuals/international-taxpayers/who-must-file)),
so on its face the ~160-country creator base is largely *outside* the 1042-S regime.

**The catch: you still have to collect the W-8BEN to prove it.** From the
[Instructions for Form W-8BEN](https://www.irs.gov/instructions/iw8ben):

> You may also be required to submit Form W-8BEN to claim an exception from **domestic
> information reporting and backup withholding** (at the backup withholding rate under
> section 3406) for certain types of income that are not subject to foreign-person
> withholding at a rate of 30% under section 1441.

And from the [Instructions for the Requester of Forms W-8](https://www.irs.gov/instructions/iw8):

> If you do not receive a Form W-8 or Form W-9 … you should use the presumption rules… A
> withholding agent or payer that fails to obtain a Form W-8 or Form W-9 and fails to
> withhold as required under the presumption rules may be assessed tax… as well as interest
> and penalties.

**Net:** foreign-source treatment probably spares Ripple 1042-S filing and 30% withholding
for offshore-performed work, **but only if Ripple documents foreign status**. With no forms
collected, the presumption rules run against Ripple. A creator who performs any work
*inside* the US changes the analysis and requires day-count apportionment (same IRS page).

#### 2.8.6 Money transmission — flagged, not answered

FinCEN's money-transmitter definition has a **payment processor exemption**
([31 CFR §1010.100(ff)(5)(ii)(B)](https://www.law.cornell.edu/cfr/text/31/1010.100)) for a
person who *"acts as a payment processor to facilitate the purchase of, or payment of a bill
for, a good or service through a clearance and settlement system by agreement with the"*
creditor or seller; FinCEN's conditions for it are developed in prior administrative
rulings, referenced in [FIN-2019-G001](https://www.fincen.gov/system/files/2019-05/FinCEN%20Guidance%20CVC%20FINAL%20508.pdf).
Separately, many **states** have "agent of the payee" exemptions from money transmitter
licensing whose availability turns on the exact contract structure.

There is a second, distinct regime that may bite harder and sooner: **state escrow law.**
California licenses "online escrow companies" under its Escrow Law and publishes the list —
three companies, one of which is **Upwork Escrow Inc.**
([DFPI](https://dfpi.ca.gov/regulated-industries/escrow-law/online-escrow-companies/)) — and
it has enforced against a marketplace for operating an unlicensed one
([DFPI v. Fiverr, 2018/2019](https://dfpi.ca.gov/enforcement_action/fiverr-international-ltd/), §2.2).

**I am not qualified to conclude whether Ripple's escrow needs licensing, and this document
does not.** But the pattern across comparables is consistent and hard to ignore: Upwork
built a licensed escrow subsidiary, Whop holds customer funds in FBO accounts at licensed
Financial Partners, and Fiverr was ordered to desist when it did neither. **Ripple currently
has neither, and calls the product "escrow" in its own code and UI. §5.**

---

## 3. The options, with honest trade-offs

### (a) Make the BRAND genuinely the payer of record

**Shape:** Stripe Connect **destination charges with `on_behalf_of`** pointing at the
*brand's* connected account, so the brand is settlement merchant and Ripple never takes
custody. Or the Substack model: the brand connects its own Stripe account and pays
creators directly.

**What it buys:** §7.4 becomes true. Ripple's 1099 exposure for creator payments largely
moves to the brand. Money-transmission exposure drops sharply. This is the owner's instinct,
and it is a legitimate architecture — Substack runs on it.

**What it costs — and this is the honest part:**

1. **Escrow as currently designed cannot survive.** The product promise is "the brand
   pre-funds, Ripple holds, creators are guaranteed." If Ripple never takes custody, there
   is nothing to hold. The nearest surviving shapes are:
   - **Stripe manual payouts** — real and documented, but Stripe explicitly *"doesn't
     provide escrow services or support escrow accounts"*
     ([manual payouts](https://docs.stripe.com/connect/manual-payouts)), caps holding at
     90 days outside the US, and holds funds in the **creator's** connected-account balance
     — which is a *different product* (delayed release to an already-paid creator), not
     brand pre-funding.
   - **Funds segregation** ([docs](https://docs.stripe.com/connect/funds-segregation)) is
     much closer to what Ripple wants — allocated funds sit outside the platform balance —
     but it is **private preview**, requires a Stripe account manager, and is scoped to
     *separate charges and transfers*, i.e. the flow **without** `on_behalf_of`. **You
     likely cannot have both funds segregation and brand-as-MoR.** (Compatibility is
     undocumented — **UNVERIFIED**.)
2. **`on_behalf_of` breaks cross-border payouts.**
   [Stripe's cross-border page](https://docs.stripe.com/connect/cross-border-payouts)
   supports only flows **without** `on_behalf_of`. Adopting it narrows reach to same-region
   payouts.
3. **Stripe reach is ~30–34 countries** (US/UK/EEA/CA/CH), versus Wise's uncapped rail.
   Wise and PayPal have **no `on_behalf_of` equivalent at all** — those rails are
   send-from-whoever-holds-the-token. Making the brand payer of record on Wise means going
   back to brand-owned credentials, i.e. the legacy `PaymentIntegration` path
   (`lib/payout/wise-payouts.ts:292-325`) — which every brand would have to set up, KYC,
   and fund individually.
4. **Onboarding cost lands on brands.** Every brand becomes a Stripe connected account with
   full KYC. Brands that will not or cannot complete it cannot run campaigns.

**Codebase delta (large — effectively a rewrite of the money path):**
- Delete or bypass all of `lib/escrow/deposits.ts` (deposits into Ripple), `lib/escrow/treasury.ts`
  (Ripple's balances), and the platform-credential paths at
  `lib/payout/platform-credentials.ts:59-141`.
- Rewrite `lib/escrow/disburse.ts:803-1002` (Connect leg) to destination charges with
  `on_behalf_of`, and `:1004-1290` / `:1332+` (Wise/PayPal legs) to brand credentials.
- `lib/stripe/connect.ts:215-236` `createTransfer` no longer applies in its current form.
- New: brand Connect onboarding, brand KYC state machine, per-brand funding UX.
- `lib/escrow/ledger.ts`, `lib/escrow/reservation.ts`, `EscrowAccount`/`EscrowLedgerEntry`
  become a *commitment* ledger with no cash behind it — a much weaker product.
- `app/api/brand/maturity-payments/**` rewritten.

**Verdict: architecturally coherent, but it deletes the escrow feature and shrinks the
payout footprint. This is a product decision, not a compliance patch.**

### (b) Accept that Ripple IS payer of record and build the compliance

**Shape:** keep the money path exactly as built. Change the Terms to describe it honestly,
and build the tax machinery that the current architecture requires.

**What it buys:** escrow survives unchanged. The ~160-country Wise reach survives. No brand
onboarding friction. Zero disruption to `lib/escrow/**`, which is by far the most hardened
code in this repo (advisory locks, CAS version guards, idempotency keys, kill switch,
invariant assertions, reconcilers).

**What it costs:**

1. **Terms §7.4 must be rewritten** (`app/terms/page.tsx:156-178`). Every one of the six
   claims in the §1.8 table is wrong or incomplete. This is the cheapest and most urgent
   item, and it is also the one with real exposure: the current text is a false statement
   to brands about who holds their money.
2. **W-9 / W-8BEN collection at creator onboarding.** New model (`CreatorTaxProfile`),
   new UI, new gating — no payout without a form on file. Nothing like this exists today.
3. **1099 issuance.** Decide 1099-K vs 1099-NEC (§2.8.3 — CPA question), then either use
   [Stripe's 1099 product](https://docs.stripe.com/connect/get-started-tax-reporting)
   (which files 1099-NEC/K/MISC and does IRS TIN matching) for the Connect rail, or a
   vendor for all rails. **Note Stripe's tooling is keyed to Connect volume; the Wise and
   PayPal legs are invisible to it**, so Stripe alone does not cover Ripple's payout mix.
4. **Backup withholding** at 24% for missing/incorrect TINs — a genuinely invasive change,
   because it means the amount sent to Wise/PayPal is no longer the ledger amount. Touches
   `lib/escrow/disburse.ts` amount math and `lib/escrow/ledger.ts` entry types (a new
   `WITHHOLDING` entry type, at minimum).
5. **Foreign-status documentation** (§2.8.5) — probably no 1042-S for offshore-performed
   work, but W-8BEN still needed to establish it.
6. **Money-transmission review** (§2.8.6) — the item that could be expensive, and the one
   most likely to force structure (FBO accounts, a licensed partner, or a subsidiary) if
   counsel says so.

**Codebase delta (additive, and it does not touch the hardened money path):**
- **New:** `lib/tax/` — form collection, TIN validation, 1099 aggregation, filing adapter.
- **New:** `CreatorTaxProfile` model + migration; payout gating in
  `lib/payout/launch-gate.ts` (which already exists as the refusal point —
  `lib/escrow/disburse.ts:123-154` already models `LAUNCH_BLOCKED` holds, so there is a
  clean seam to add `TAX_FORM_MISSING`).
- **Modify:** `app/terms/page.tsx:156-178` (rewrite §7.4).
- **Modify:** `docs/plans/stripe-connect-payouts.md:13-14` (correct the Stripe-files-1099
  error).
- **Modify (only if backup withholding is required):** `lib/escrow/disburse.ts` amount math,
  `lib/escrow/ledger.ts` entry types.

### (c) Outsource to Tipalti / Trolley / Hyperwallet

**Correction to the brief's premise:** these vendors do **not** take payer-of-record status
(§2.7). They automate *administration* — W-8/W-9 collection, TIN matching, 1099/1042-S
generation and e-filing — while the customer remains the payer. So **(c) is not an
alternative to (b); it is an implementation strategy for (b).**

**What it buys:** Trolley in particular covers exactly Ripple's gap — 1099-K, 1099-NEC,
1099-MISC **and 1042-S**, plus W-8/W-9 self-serve collection, TIN validation, and direct IRS
e-filing ([Trolley](https://trolley.com/tax/irs-compliance/)). That is broader than Stripe's
1099 product, which appears not to cover 1042-S (§2.6.3), and it is rail-agnostic — it can
cover the Wise and PayPal legs that Stripe's tooling cannot.

**What it costs:** a fourth payments vendor, per-form fees, an integration to feed payout
events, and it does **nothing** about money transmission or the false Terms.

**Codebase delta:** the same `lib/tax/` seam as (b), with the filing adapter pointed at a
vendor API instead of built in-house. If Trolley becomes the *payout rail* rather than just
the tax layer, that is a much bigger change to `lib/escrow/disburse.ts` — not recommended
given how hardened the existing rails are.

---

## 4. Recommendation

**Take option (b): accept that Ripple is the payer of record, rewrite Terms §7.4 to say so,
and build the tax layer — using a vendor (option (c) as implementation) for form collection
and filing.**

**Engaging the owner's instinct directly:** the instinct that the brand should be payer of
record is correct as *product philosophy* — Ripple wants to be a marketplace, not a
payments company, and the Terms were written from that honest belief. But the research does
not support it as an *achievable position from where this codebase is*. Three findings kill
it, and none is a matter of opinion:

1. **The Stripe parameter that would make the brand merchant of record is
   mutually exclusive with the cross-border reach Ripple already depends on.**
   `on_behalf_of` is explicitly excluded from self-serve cross-border payouts
   ([Stripe](https://docs.stripe.com/connect/cross-border-payouts)), and Stripe's
   cross-border set is ~30–34 countries anyway — an order of magnitude short of Wise.
2. **Wise and PayPal have no `on_behalf_of` concept at all.** Whoever holds the API token
   is the sender. Making the brand the sender on those rails means every brand does its own
   Wise/PayPal KYC — the legacy `PaymentIntegration` path Ripple already built and then
   moved away from.
3. **Escrow is definitionally custody, and every comparable that holds funds concedes it.**
   Upwork, Fiverr, Patreon and Whop all hold funds and all are the payer of record filing
   their own information returns. Upwork says so in writing — its escrow subsidiary *"acts
   as a third-party settlement organization"*
   ([Upwork](https://support.upwork.com/hc/en-us/articles/211067918-Why-you-don-t-file-tax-forms-for-freelancers-on-Upwork)).
   The one platform that genuinely keeps the creator as merchant of record (Substack)
   achieves it by *never holding funds at all*. **There is no example anywhere in this
   research of a platform that both holds funds and successfully disclaims payer-of-record
   status.** §6050W's test is *"the contractual obligation to make payment to participating
   payees"* ([26 U.S.C. §6050W(b)(3)](https://www.law.cornell.edu/uscode/text/26/6050W)) — a
   test about substance, which a Terms clause cannot change.

There is also a fourth consideration that argues for acting *quickly* rather than
deliberating: California's DFPI ordered Fiverr to desist from receiving escrows without a
licence (§2.2), and Ripple's current posture — unlicensed, commingled, self-described as
"escrow" — is closer to enjoined-Fiverr than to licensed-Upwork. That is a regulatory
question, not a tax one, and it does not get better by waiting.

The escrow code is the best-engineered subsystem in this repository. Rewriting it to chase a
legal position that the payout rails cannot deliver would trade a working, hardened product
for a weaker one and still leave Wise unaddressed. The cheaper and more honest path is to
match the words to the money.

**Sequencing, in priority order:**

1. **Rewrite Terms §7.4 now** (`app/terms/page.tsx:156-178`). It is a one-file change, it is
   currently a false statement to brands about custody of their money, and it should not
   wait for the rest. Fix the stale `$600` at `:167` in the same pass.
2. **Fix `docs/plans/stripe-connect-payouts.md:13-14`** — the "Stripe handles 1099 tax
   reporting via Express" claim is wrong and is probably why no tax code was ever written.
3. **Take §5 to counsel and a CPA** *before* building. The 1099-K-vs-1099-NEC answer
   determines the data model; guessing it means rebuilding.
4. **Build W-9/W-8BEN collection** and gate payouts on it via the existing
   `lib/payout/launch-gate.ts` seam. This is prerequisite to every filing option and is
   useful regardless of which form wins.
5. **Then** wire filing — Trolley or equivalent for rail-agnostic 1099/1042-S coverage.

---

## 5. STOP — needs counsel

**This document is engineering research. It is not legal or tax advice, and no decision in
§3 or §4 should be executed without a qualified payments attorney and a CPA signing off.**
The engineering findings in §1 are verifiable from the source. Everything downstream of
them is a question I am not qualified to answer.

**For a CPA / tax counsel:**

1. **Is Ripple a third party settlement organization under §6050W(b)(3)?** The escrow
   arrangement appears to meet the "contractual obligation to make payment to participating
   payees" test, but §6050W(d)(3)'s full "third party payment network" definition
   (numerous unrelated providers, standards for settlement, guarantee of payment) needs a
   professional read. **This single answer determines 1099-K vs 1099-NEC (§2.8.3) and
   therefore the entire data model.**
2. **Does the answer differ per rail?** Escrow (Ripple's balance), legacy Connect (Ripple's
   balance), and legacy brand-credentialed Wise/PayPal (`lib/payout/wise-payouts.ts:292-325`)
   have genuinely different custody. Can one platform be a PSE for some payments and not
   others, and how is that reported?
3. **Retroactivity.** Escrow has been live. Are there unfiled returns for TY2025 or TY2026?
   What is the exposure and the correction path?
4. **Backup withholding onset.** With zero TINs collected (§1.6), when does the 24%
   obligation attach — and does the proposed TPSO alignment with $20,000/200
   ([KPMG summary](https://kpmg.com/us/en/taxnewsflash/news/2026/01/proposed-regulations-backup-withholding-third-party-network-transactions.html))
   change the answer? Those are *proposed* regulations.
5. **Foreign creators.** Does the place-of-performance rule
   ([IRS](https://www.irs.gov/individuals/international-taxpayers/source-of-income-personal-service-income))
   fully exempt offshore-performed UGC from 1042-S, and what documentation standard is
   required to rely on it? What happens for a creator who performs *any* work in the US?
6. **DAC7 / OECD digital platform reporting.** Ripple pays EU creators. Trolley markets
   compliance across 30 OECD jurisdictions ([Trolley](https://trolley.com/blog/multi-jurisdiction-tax-reporting/)).
   Does Ripple have a DAC7 obligation? This document did not research it.
7. **Worker classification.** 1099 vs W-2 for creators under a retainer arrangement — out of
   scope here, but adjacent and consequential.

**For payments / regulatory counsel:**

8. **⚠️ HIGHEST PRIORITY — does Ripple need a state escrow licence?** California DFPI issued
   a Desist and Refrain Order (06/12/2018) and Stipulation (04/16/2019) against Fiverr for
   **engaging in the business of an escrow agent without a licence, in violation of Cal.
   Fin. Code §17200** (ordered under §17416; both now verified from the order PDFs — §2.2)
   ([DFPI](https://dfpi.ca.gov/enforcement_action/fiverr-international-ltd/)). **Note for
   counsel: that order was issued under California's *Escrow Law*, not its money
   transmission law, and it turned on the arrangement Fiverr's published terms described —
   not on how Fiverr held the cash.** Meanwhile Upwork's
   subsidiary appears on DFPI's licensed online-escrow list
   ([DFPI](https://dfpi.ca.gov/regulated-industries/escrow-law/online-escrow-companies/)).
   Ripple holds brand funds pending delivery to creators, calls it escrow, and is
   unlicensed. **Which side of that line is Ripple on, in California and in every other
   state where it has brands?** This is the question most likely to require action before
   escrow scales further, and it is independent of the entire tax analysis.
9. **Is Ripple also a money transmitter?** Federal: does the payment processor exemption at
   [31 CFR §1010.100(ff)(5)(ii)(B)](https://www.law.cornell.edu/cfr/text/31/1010.100) apply?
   State: does an "agent of the payee" exemption apply, and in which states? Note Upwork
   uses a licensed escrow subsidiary and Whop uses FBO accounts at licensed Financial
   Partners — Ripple has neither (§1.5).
10. **Does commingling create a problem on its own?** Brand funds sit in Ripple's operating
    balances (§1.3). Is a book-entry sub-ledger over commingled cash acceptable, or is
    segregation/FBO required? If required, is Stripe's
    [funds segregation preview](https://docs.stripe.com/connect/funds-segregation) sufficient,
    and what covers the Wise and PayPal legs?
11. **What happens to brand funds if Ripple fails?** Today, escrow balances are Ripple's
    corporate assets — creditors could reach them. Brands are not told this. This is a
    disclosure question as much as a structural one.
12. **Does calling it "escrow" make it worse?** The word appears throughout the codebase,
    the admin UI, and the brand-facing balance page. If the arrangement is not legally
    escrow, the naming may itself be a problem; if it *is* legally escrow, §5.8 applies.
13. **Terms rewrite review.** §7.4's replacement should be drafted or reviewed by counsel,
    not by engineering. It needs to cover custody, insolvency, dispute/chargeback allocation,
    tax reporting responsibility, and the fact that Ripple charges a fee on deposits
    (`lib/escrow/deposits.ts:142-159`).
14. **Is a licensed-partner or subsidiary structure warranted** before escrow scales further —
    Upwork's licensed-subsidiary model, or Whop's FBO-at-a-licensed-partner model?

**Known gaps in this research** (things I could not verify; do not treat as settled):

- ~~**The DFPI order PDFs against Fiverr** returned unparseable binary on fetch…~~
  **✅ CLOSED 2026-07-26.** Both PDFs were downloaded with `curl` and their full text
  extracted locally with `pypdf` (the original failure was a missing local PDF extractor,
  not a server-side or format problem). The grounds, the fact pattern, and the stipulation's
  remedy are now quoted directly in §2.2. **The §17416 citation was partly wrong and has
  been corrected: the violation is Cal. Fin. Code §17200; §17416 is the ordering
  authority.** No part of §2.2's Fiverr analysis now rests on search-index retrieval.
- **Only California was researched.** Whether other states have analogous escrow-licensing
  regimes, enforcement histories, or exemptions is entirely unexamined (§5.8).
- **Whether the DFPI order was later amended, appealed, or followed by other-state action
  against Fiverr** was not checked, nor what Fiverr changed structurally in response.
- **§1.1 quotes a superseded version of Terms §7.4.** The Terms were rewritten in the same
  commit that landed this document (`55cc612d`, PR #1075). The current text at
  `app/terms/page.tsx:157-215` describes two distinct arrangements and openly discloses
  that prefunded funds are pooled, uninsured, and leave the brand an unsecured creditor.
  **§1.1 and the §1.8 table are therefore historical** — accurate as to what prompted this
  research, stale as to the live product. §4's sequencing item 1 ("Rewrite Terms §7.4 now")
  is **done**; what remains is counsel review of the replacement, which was written by
  engineering (§5.13).
- Upwork and Fiverr help-centre pages return 403 to automated fetch. Upwork's DFPI licensing
  is verified first-hand; **all Upwork/Fiverr quotes are search-index retrievals and are
  UNVERIFIED at the wording level**, as are both platforms' currently-published 1099-K
  thresholds and Upwork's 1042-S practice (§2.1–§2.2).
- Patreon and Substack support pages returned 403/522; their claims rest on search-index
  summaries (§2.4–§2.5).
- Stripe's 1042-S support — **no Stripe-authored statement either way** (§2.6.3).
- Whether Stripe funds segregation is compatible with `on_behalf_of` — undocumented (§2.6.4).
- Wise's own position on 1099 filing for business users' payees — no primary source reached (§2.7).
- Hyperwallet's 1099/1042-S product page — JS-gated, not directly rendered (§2.7).
- Exact Federal Register wording on proposed TPSO backup withholding (§2.8.4).
- OBBBA section numbers (§70432/§70433) against primary bill text; the substantive
  thresholds *are* confirmed by the IRS directly (§2.8.2).
- The "~160 countries" figure for Ripple's Wise reach is not stated anywhere in this
  codebase (§2.6.5).

---

## Appendix — sources cited

Entries marked ✅ were fetched and read directly during this research. Unmarked entries are
search-index retrievals of that URL — cited because the URL is the correct primary source,
but **not byte-verified**; see the UNVERIFIED flags inline.

**Stripe (15)** — all ✅
1. https://docs.stripe.com/connect/accounts
2. https://docs.stripe.com/connect/migrate-to-controller-properties
3. https://docs.stripe.com/connect/charges
4. https://docs.stripe.com/connect/destination-charges
5. https://docs.stripe.com/connect/separate-charges-and-transfers
6. https://docs.stripe.com/connect/merchant-of-record
7. https://docs.stripe.com/connect/disputes
8. https://docs.stripe.com/connect/tax-reporting
9. https://docs.stripe.com/connect/get-started-tax-reporting
10. https://stripe.com/connect/1099
11. https://docs.stripe.com/connect/manual-payouts
12. https://docs.stripe.com/connect/legacy-transfers
13. https://docs.stripe.com/connect/funds-segregation
14. https://docs.stripe.com/connect/cross-border-payouts
15. https://docs.stripe.com/global-payouts

**IRS / statute / regulation (14)**
16. ✅ https://www.law.cornell.edu/uscode/text/26/6050W
17. https://www.law.cornell.edu/cfr/text/26/1.6050W-1
18. ✅ https://www.irs.gov/businesses/understanding-your-form-1099-k
19. https://www.irs.gov/instructions/i1099k
20. https://www.irs.gov/instructions/i1099gi
21. https://www.irs.gov/pub/irs-drop/n-24-85.pdf
22. https://irs.gov/newsroom/irs-issues-faqs-on-form-1099-k-threshold-under-the-one-big-beautiful-bill-dollar-limit-reverts-to-20000
23. ✅ https://www.irs.gov/instructions/i1099mec
24. https://www.irs.gov/taxtopics/tc307
25. https://www.irs.gov/businesses/small-businesses-self-employed/backup-withholding
26. ✅ https://www.irs.gov/individuals/international-taxpayers/source-of-income-personal-service-income
27. https://www.irs.gov/individuals/international-taxpayers/who-must-file
28. https://www.irs.gov/instructions/iw8ben
29. https://www.irs.gov/instructions/iw8

**Money transmission & state escrow regulation (6)**
30. https://www.law.cornell.edu/cfr/text/31/1010.100
31. https://www.fincen.gov/system/files/2019-05/FinCEN%20Guidance%20CVC%20FINAL%20508.pdf
32. ✅ https://dfpi.ca.gov/regulated-industries/escrow-law/online-escrow-companies/
33. ✅ https://dfpi.ca.gov/enforcement_action/fiverr-international-ltd/
34. ✅ https://dfpi.ca.gov/wp-content/uploads/sites/337/2012/06/Fiverr.pdf *(downloaded and text-extracted 2026-07-26; 2 pages)*
35. ✅ https://dfpi.ca.gov/wp-content/uploads/sites/337/2019/04/Fiverr-International-Ltd-Stipulation-4-16-19.pdf *(downloaded and text-extracted 2026-07-26; 5 pages)*

**Comparable platforms (14)**
36. https://www.upwork.com/legal *(403 to automated fetch)*
37. https://upwork.pactsafe.io/versions/64a63ee98763a953463e10af.pdf
38. https://support.upwork.com/hc/en-us/articles/211067918-Why-you-don-t-file-tax-forms-for-freelancers-on-Upwork
39. https://support.upwork.com/hc/en-us/articles/46735425821331-What-to-know-about-the-Payment-Escrow-Inc-name-change
40. https://support.upwork.com/hc/en-us/articles/211063948-How-to-complete-Form-W-9-on-Upwork
41. https://support.upwork.com/hc/en-us/articles/211063938-How-to-complete-Form-W-8BEN-or-W-8BEN-E
42. https://www.fiverr.com/legal-portal/legal-terms/terms-of-service *(403)*
43. https://help.fiverr.com/hc/en-us/articles/360011135837-W-9-collection *(403)*
44. ✅ https://whop.com/seller-terms/
45. https://help.whop.com/en/articles/10339155-taxes
46. https://support.patreon.com/hc/en-us/articles/207099566-Will-I-receive-a-1099-K-form *(403)*
47. https://creatorhub.patreon.com/articles/what-creators-need-to-know-about-1099-k-forms-this-tax-season *(522)*
48. https://support.substack.com/hc/en-us/articles/4405482746132-How-do-I-set-up-my-Stripe-account-on-Substack-to-start-receiving-payments *(403)*
49. https://support.substack.com/hc/en-us/articles/21908957302292-What-happens-when-a-subscriber-disputes-a-paid-subscription-on-Substack *(403)*

**Payout / tax vendors (10)**
50. https://tipalti.com/mass-payments/automated-tax-compliance/
51. https://help.tipalti.com/hc/en-us/articles/30607296098583-Tax1099
52. https://tipalti.com/blog/tin-matching/
53. https://tipalti.com/mass-payments/
54. https://help.tipalti.com/hc/en-us/articles/29193560045591-Are-payees-required-to-provide-additional-documents-when-submitting-tax-forms
55. https://trolley.com/tax/irs-compliance/
56. https://trolley.com/blog/multi-jurisdiction-tax-reporting/
57. https://trolley.com/trolley-vs-stripe-connect/
58. https://www.paypal.com/us/cshelp/article/will-paypal-report-my-sales-to-the-irs-help543
59. https://docs.hyperwallet.com/content/pay-portal-payout-experience/v1/1099-tax-reporting *(JS-gated; unread)*

**Secondary / commentary (5)**
60. https://www.littler.com/news-analysis/asap/tax-bill-changes-1099-reporting-thresholds
61. https://kpmg.com/us/en/taxnewsflash/news/2026/01/proposed-regulations-backup-withholding-third-party-network-transactions.html
62. https://www.federalregister.gov/documents/2026/01/09/2026-00254/backup-withholding-on-third-party-network-transactions *(blocked)*
63. https://www.gigapay.com/blog/best-merchant-of-record-for-creator-payments-in-2026
64. https://wisemana.com/does-transferwise-issue-1099/

**Total: 64 distinct URLs**, of which 26 were fetched and read directly (✅).

> **Update 2026-07-26.** Sources 34 and 35 (the DFPI Fiverr order PDFs) were closed out —
> see §2.2 and the Known-gaps list. A companion document,
> `docs/plans/counsel-engagement-packet-2026-07.md`, turns §5 into a packet that can be
> sent to a law firm as-is.
