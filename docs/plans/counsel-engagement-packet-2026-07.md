# RippleUGC — Counsel Engagement Packet

**Prepared for outside counsel · July 2026**

This packet is written to be read cold by a law firm. It states what our product does,
what we need decided, and what we are asking you to quote for. Sections 2 and 6 are
factual and are anchored to specific lines of our source code so your diligence team can
verify them independently.

---

## 1. Cover note

We are RippleUGC, a seed-stage marketplace that connects consumer brands with
user-generated-content creators. Brands fund campaigns; creators produce content; we pay
the creators.

The problem is how the money moves. When a brand pre-funds a campaign, that money is
transferred to us and sits in our own Stripe, Wise, and PayPal business accounts — pooled
with other brands' funds and with our own operating cash — until we release it to a
creator. We call this "escrow" in our product, our interface, and our terms. We hold no
escrow licence and no money transmitter licence anywhere.

I need to know whether that is legal, and if it is not, what the cheapest correct
structure is. I am also told we may have information-reporting obligations to the IRS that
we are not meeting: we have never collected a W-9 or W-8BEN from any creator and have
never filed a 1099.

We have not scaled this yet, which is why I want an answer now rather than after. I would
rather change the architecture while it is still cheap to change.

Please quote on the scope in Section 5.

*(Word count: 197)*

---

## 2. Statement of facts — how money actually moves through RippleUGC today

The following is a neutral description of current system behaviour, derived by reading our
own source code at commit `3c2774a0`. It contains no legal characterisation. Every factual
claim carries a footnote pointing at the file and line that establishes it.

### 2.1 Two different payment arrangements exist

Our terms describe, and our code implements, two distinct and non-equivalent arrangements:[^1]

- **(a) Direct rail.** The brand connects its *own* PayPal or Wise account. We decrypt the
  brand's stored credentials and initiate a payout under them. Money moves from the
  brand's account to the creator's account. We do not touch it.[^2]
- **(b) Prefunded balance ("escrow").** The brand transfers money to us in advance. We
  hold it and later pay the creator out of our own accounts. This is the arrangement this
  engagement is about.

Everything below describes arrangement (b) unless stated otherwise.

### 2.2 Money in: brand deposits

A brand funds its balance by card or by ACH bank debit. In both cases we create a Stripe
PaymentIntent on **our own** Stripe platform account. The brand's card or bank is charged
and the money lands in our Stripe balance.[^3]

- The minimum deposit is **$50**.[^4]
- **A fee is deducted from the gross amount before we credit the brand's balance.** The
  brand is charged the gross; the ledger is credited gross minus fee.[^5] The stated policy
  is pass-through of the payment processor's own cost: ACH uses a 0.8% fee capped at $5,
  and card uses a hard-coded 2.9% + $0.30.[^6] The card rate is recorded in our source as an
  assumption that was never confirmed against Stripe's actual billing, so we cannot
  represent that the deducted amount exactly equals what Stripe charges us.[^7] The fee is
  posted as its own line on the brand's ledger.[^8]
- Brands can enable **automatic top-up**, a standing authorisation for us to pull ACH from
  the brand's bank whenever their balance falls below a threshold.[^9]

### 2.3 Where the funds sit while held

**In our own operating accounts, pooled.** There is one RippleUGC Stripe balance, one
RippleUGC Wise Business profile, and one RippleUGC PayPal account. All brands' prefunded
money is in those same accounts, together with our own corporate cash.[^10]

The credentials used to hold and move this money are our own, read from platform
environment variables — never the brand's.[^11] Our own source comments describe the
balances being checked as "RIPPLE'S OWN physical balance" and, in a user-facing error
string, as "Ripple's PayPal account".[^12]

We do maintain a **per-brand book ledger**: each brand has an account row with available,
pending, and reserved buckets, and an append-only entry log.[^13] So each brand's
entitlement is tracked precisely in our database. But that is a bookkeeping record over a
single pooled cash position. **There is no segregated account, no trust account, and no
"for benefit of" (FBO) account structure anywhere in the system.**[^14]

Our published terms now disclose this: they state that prefunded funds "are not held in a
segregated or separately insured account," "may be held together with funds belonging to
other brands and to RippleUGC," and that the brand "is an unsecured creditor of RippleUGC
in respect of that balance."[^15]

### 2.4 Money out: the three payout rails

When a payout is released it leaves **our** account, on one of three rails:

| Rail | Mechanism | Whose funds leave |
|---|---|---|
| Stripe Connect | Transfer from our platform balance to the creator's connected account[^16] | Ours |
| Wise | Send under our platform Wise API token and profile[^17] | Ours |
| PayPal | Send under our platform PayPal client credentials[^18] | Ours |

Creator Stripe accounts are created as **Express** accounts, meaning Stripe handles
creator identity verification but we control pricing and pay the Stripe fees.[^19]

Two parameters that would designate the brand rather than us as the settlement merchant on
the Stripe rail — `on_behalf_of` and `transfer_data` — **do not appear anywhere in our
codebase.**[^20]

Release is not automatic on delivery. Funds are reserved when a pay cycle closes and are
disbursed to creators whose payments are in a pending or approved state; some flows route
through an explicit internal approval step before disbursement.[^21] There is no
buyer-acceptance countdown that auto-releases funds.

### 2.5 US and foreign creators

The Stripe Connect rail reaches creators in the US, UK, EEA, Canada, and Switzerland. The
Wise rail is what gives us international reach: our code enumerates 38 payout currencies,
28 of which are marked available, with a live check against Wise at send time deciding
whether a given recipient can actually be paid.[^22] We pay creators outside the United
States routinely.

### 2.6 Tax information: none is collected

**We have never collected a taxpayer identification number from any creator, US or
foreign, and we have never issued an information return.** There is no W-9 or W-8BEN
collection anywhere in onboarding or payout setup, no TIN field on any database model, no
1099 or 1042-S generation, and no backup withholding logic. A search of our entire schema
for any tax-related model or field returns nothing.[^23] The only mention of tax forms in
the whole product is a sentence in our terms saying we *may* require them — a capability
that does not exist in the software.[^24]

### 2.7 Current live status

Two gates control whether real money moves:

- **`PAYMENT_MODE`** — an application-wide environment flag. Unless it is set to the exact
  string `live`, every Wise and PayPal call is directed at the provider's *sandbox*
  endpoint. It is a double gate: sandbox wins unless **both** this flag and a per-account
  live flag agree.[^25] We also refuse to dispatch at all when the app-wide flag and a
  rail's own configured mode disagree.[^26]
- **`escrowEnabled`** — a per-brand database flag that defaults to `false`.[^27]

We are stating the *mechanism* here, not the deployed value. Which brands have been
enabled, and what `PAYMENT_MODE` is set to in production, are database and configuration
facts that cannot be established from source code and are not asserted in this packet.

---

## 3. Questions for payments / regulatory counsel

### Q1 — BLOCKING: Do we need a state escrow licence?

**This is the question that gates everything else, and we would like it answered first and
separately if that is faster.**

We receive brand funds in advance, hold them in our own accounts, and later deliver them
to creators. We call it escrow. We are not licensed in any state.

California's DFPI has already enforced against a marketplace on facts we believe are close
to ours (see Section 6), while a competitor's escrow subsidiary sits on DFPI's licensed
list. **Which side of that line are we on — in California, and in every other state where
we have brands?** If we are on the wrong side, what is the remediation path, and does it
require us to stop taking new deposits while it is executed?

### Q2 — Are we also a money transmitter?

Federally, does the payment-processor exemption at 31 C.F.R. §1010.100(ff)(5)(ii)(B) apply
to us? At state level, does an "agent of the payee" exemption apply, and in which states?
We understand these exemptions can turn on the precise contract structure between us, the
brand, and the creator, and we will provide whatever contract detail you need.

### Q3 — Is pooling the funds a problem in itself?

Brand money sits in our operating balances, tracked only by database rows. Is a book-entry
sub-ledger over pooled cash acceptable, or is segregation or an FBO structure required? If
segregation is required, we need to know whether it must cover all three rails or only
some — our Wise and PayPal legs have no equivalent of the segregation primitives Stripe
offers.

### Q4 — What happens to brand funds if we fail?

Today, prefunded balances are our corporate assets and our creditors could presumably
reach them. Our terms now say so explicitly, describing the brand as an unsecured
creditor. Is that disclosure sufficient, or does the structure itself need to change?

### Q5 — Does calling it "escrow" make our position worse?

The word appears throughout our code, our admin tools, our brand-facing balance page, and
our published terms. If the arrangement is not legally escrow, is the naming itself a
problem? If it *is* legally escrow, Q1 governs.

### Q6 — Please review our terms of service.

We rewrote the payouts section of our terms in July 2026 to describe custody honestly,
after discovering that the previous version stated we never hold or custody funds, which
was false for the prefunded rail. **The current text was drafted by our engineering team,
not by a lawyer, and has never been reviewed.** We would like you to review or redraft it.
It needs to correctly handle custody, insolvency, allocation of disputes and chargebacks,
tax-reporting responsibility, and the fact that we deduct a fee from deposits.

### Q7 — Should we restructure before scaling?

Two models exist among comparable businesses: a licensed escrow subsidiary, and FBO
accounts held at a licensed financial partner. We have neither. Is either warranted now,
and which is cheaper to reach from where we are?

---

## 4. Questions for tax counsel / CPA

### Q8 — Are we a third-party settlement organisation under §6050W(b)(3)?

The statutory test is whether we are "the central organization which has the contractual
obligation to make payment to participating payees." Once a brand funds a balance and our
ledger commits an amount to a creator, we appear to be the party obligated to pay that
creator, out of our own money. But we have not tested our arrangement against the full
"third party payment network" definition in §6050W(d)(3).

**This answer determines whether we file 1099-K or 1099-NEC, and those are mutually
exclusive — so it determines our entire data model. We are holding off building anything
until we have it.**

### Q9 — Does the answer differ per rail?

We have three custody profiles: prefunded balances (our money moves), legacy Stripe
Connect (our money moves), and the direct rail where the brand's own Wise or PayPal
credentials are used (the brand's money moves). Can one company be a payment settlement
entity for some payments and not others, and how is that reported?

### Q10 — What is our retroactive exposure?

The prefunded product has been built and, to the extent it has been enabled, used. Are
there unfiled returns for tax year 2025 or 2026? What is the exposure, and what is the
correction path?

### Q11 — When does backup withholding attach?

We have collected zero TINs, which we understand puts every US creator in a missing-TIN
posture. At what point does the 24% obligation attach? We are aware of proposed
regulations that would align the onset for third-party settlement organisations with the
$20,000 / 200-transaction threshold, but we understand they are only proposed.

### Q12 — Foreign creators.

We pay creators in dozens of countries who perform their work abroad. We understand
personal-services income is sourced where the services are performed, which would make
most of these payments foreign-source and outside the 1042-S regime. Is that right? What
documentation standard do we need to rely on it, given that we currently collect nothing?
And what changes if a creator performs part of the work inside the United States?

### Q13 — Do we have a DAC7 or OECD digital-platform reporting obligation?

We pay creators in the EU. This has not been researched at all on our side.

### Q14 — Worker classification.

Some creators work under retainer arrangements. Is 1099 treatment correct, or is there
W-2 risk? We flag this as adjacent rather than central, but we would rather raise it now.

---

## 5. Scope of engagement we are asking you to quote

We are a seed-stage company and we are looking for scoped, written deliverables rather
than an open-ended relationship. In rough priority order:

1. **A written memo on escrow and money-transmission licensing** covering our arrangement
   as described in Section 2 — California first, then the other states where we have
   brands (list available on request). Should state whether we are currently in violation,
   and if so what remediation looks like and how urgent it is. **This is the blocking
   deliverable; we would take it standalone and ahead of everything else.**
2. **A determination on our §6050W status** — are we a third-party settlement organisation,
   and does the answer differ per payment rail. Written, and specific enough that our
   engineers can build a data model against it.
3. **A redraft or formal review of Section 7.4 of our terms of service** (creator payouts),
   covering custody, insolvency, dispute and chargeback allocation, tax-reporting
   responsibility, and our deposit fee.
4. **A short structural recommendation** — if licensing or segregation is required, which
   route (licensed subsidiary, FBO accounts at a licensed partner, a third-party
   licensed processor) is most proportionate for our stage, with a rough cost and
   timeline for each.

If items 1 and 2 need different practice groups or different firms, please say so — we
would rather split the work than have one firm stretch.

We can provide, under engagement: our full terms of service, our brand and creator
agreements, a complete description of the contractual chain between brand, RippleUGC and
creator, transaction volumes, the states our brands are in, and read access to the
relevant source code.

---

## 6. What we already know

### 6.1 The DFPI action against Fiverr — verified from the primary documents

Our engineering research flagged this as an unread gap. **It is no longer a gap.** We
downloaded both order PDFs from DFPI's own server and extracted their full text. What
follows is read directly from those documents.[^28]

**The 2018 Desist and Refrain Order (June 12, 2018)**

- **The violation charged was California Financial Code § 17200** — engaging in the
  business of an escrow agent without a licence. The order is captioned "(Violation of
  Financial Code section 17200)".
- **§ 17416 is the Commissioner's ordering authority, not the violation.** The operative
  sentence reads: *"Pursuant to Financial Code section 17416, Fiverr.com and Fiverr
  International Ltd. are ordered to desist and refrain from engaging in the business of
  receiving escrows for deposit or delivery without first obtaining a license."*

  **This corrects our internal research**, which had guessed §17416 as the substantive
  citation. Both sections appear; they do different work.

- **What Fiverr was found to be doing.** The finding rests on four terms quoted verbatim
  from Fiverr's own public website, and nothing else:
  1. *"Buyers pay Fiverr in advance to create an order"*;
  2. *"Users may not offer or accept payments using any method other than placing an order
     through Fiverr.com"*;
  3. *"Once the order is created and started, sellers must fulfill their orders and deliver
     completed files and/or proof of work through the Fiverr.com website"*; and
  4. *"Once work is delivered, the buyer has three days to respond and post a review (or 14
     days for gigs with shipping). If no response is provided within the response time, the
     order will be considered completed,"* after which the seller may withdraw the funds
     deposited by the buyer.

  The Commissioner then found simply that no licence had been issued to either respondent.

  **The point we want to draw your attention to: the order contains no finding about how
  Fiverr actually held the money.** There is no mention of commingling, segregation, trust
  accounts, banking arrangements, fees, transaction volume, or the number of California
  users. The Commissioner appears to have read the published terms of service and concluded
  from the *structure they described* that Fiverr was engaged in the business of an escrow
  agent over the internet.

**The 2019 Stipulation (April 16, 2019)**

- **There was no monetary penalty.** No fine, no restitution, and no disgorgement appears
  anywhere in the document.
- The remedy was that **Fiverr stipulated to the finality of the 2018 Order** and waived
  its right to an administrative hearing under the Escrow Law (Fin. Code §§ 17000 et seq.),
  and to any reconsideration or appeal.
- Timeline: served July 30, 2018; Fiverr filed a written request to contest on August 29,
  2018; then settled. Stated purpose was "judicial economy and expediency, to avoid the
  expense of a hearing."
- The settlement is full and final **except** as to facts not then known to the
  Commissioner or knowingly concealed, or a failure by Fiverr to abide by the terms; and it
  expressly does not limit the Commissioner from assisting any other city, county, state or
  federal agency in any prosecution based on the same activities.
- Signed by Fiverr's CEO on April 11, 2019 and by the Commissioner on April 16, 2019.
  Fiverr was represented by Paul Hastings LLP.

### 6.2 How our facts line up against Fiverr's — our own read, for you to check

We are engineers, not lawyers, and this comparison is offered as the reason we are
engaging you, not as a conclusion.

| Element in the DFPI order | RippleUGC |
|---|---|
| Buyer pays the platform in advance to create an order | **Same.** Brands deposit before work; $50 minimum; and we additionally offer a standing auto-debit authorisation.[^29] |
| Users may not pay by any other method | **Weaker for us.** Our direct rail still exists, so on-platform payment is not exclusive.[^30] For a brand using the prefunded balance, though, it is. |
| Work is delivered through the platform | **Same.** Creators deliver content through RippleUGC. |
| Funds released on delivery / acceptance timer | **Different mechanism, same substance.** We hold until a pay cycle closes and payments are approved. There is no auto-accept countdown.[^31] |
| No licence issued by the Commissioner | **Same.** We are unlicensed in every state. |

Four of the five elements appear to us to match. The one that does not — payment
exclusivity — is the one where we would want to know how much weight it carries, because
we could go either way on it as a product decision.

We would also flag three facts that are true of us and were *not* present in the DFPI
order, and we do not know whether they help or hurt:

- We call it "escrow" in our terms, our interface, and our code.
- Our terms now affirmatively disclose that funds are pooled and that the brand is an
  unsecured creditor. That was a deliberate move toward candour, but it is also a written
  statement that we receive and hold the money.
- We deduct a fee from each deposit.[^32] Our intent is pass-through of the processor's
  cost, but the card rate is hard-coded and unverified against actual billing, so we cannot
  currently prove there is no margin in it.[^33]

### 6.3 The contrast: Upwork is licensed

DFPI publishes a list of licensed online escrow companies. It names three entities, and
**Upwork's escrow subsidiary is one of them** — listed as Upwork Escrow Inc., since renamed
Payment Escrow Inc.[^34] Upwork's user agreement appoints that subsidiary as the
freelancer's payment collection agent, and Upwork describes it publicly as acting as a
third-party settlement organisation.

So the two closest analogues to our business sit on opposite sides of this line: **Upwork
licensed, Fiverr enjoined.** We are currently structured like neither — we have Fiverr's
posture without Fiverr's scale, and none of Upwork's structure.

### 6.4 What remains unverified

In the interest of not overstating what we know:

- **DFPI's Fiverr order documents are now fully verified** — both PDFs were downloaded and
  their text extracted in full. Section 6.1 quotes them directly.
- **We have not researched any state other than California.** We do not know whether other
  states have analogous escrow-licensing regimes, enforcement histories, or exemptions.
- **We have not verified whether the DFPI order was ever amended, appealed further, or
  followed by other-state action against Fiverr**, nor what Fiverr did structurally in
  response.
- **Upwork's own published statements** about its escrow subsidiary and its tax treatment
  come from search-index retrieval; those pages block automated fetching. The DFPI
  *licensing* fact in 6.3 was verified directly from DFPI's site. Treat Upwork's exact
  wording as unconfirmed.
- **Nothing in this packet has been reviewed by a lawyer.** That is what we are asking you
  to do.

---

## 7. Firms we are considering

*Compiled from firms' own public practice pages, each of which was retrieved and read
directly. Listed to show what we were looking for, not as a shortlist we have committed
to. If you are reading this packet, you are on it.*

| Firm | Why they fit this matter | Source |
|---|---|---|
| **Aldrich & Bonnefin, PLC** | The most explicit seed-stage language we found: represents "money service businesses that are **start-ups** creating first-view payment solutions, as well as the growing group of licensees operating under traditional money transmitter regimens," covering licensing, compliance, and administrative disputes. | [ablawyers.com](https://ablawyers.com/Practice-Areas/Money-Service-Businesses.html) |
| **Kronenberger Rosenfeld, LLP** | San Francisco boutique with a named Money Transmission & AML practice that guides clients through "the money transmitter application and licensure process, including developing a national strategy to achieve compliance in any or all 50 states" — which is the multi-state question in our Q1. | [kr.law](https://kr.law/practice-areas/money-transmission-aml) |
| **Venable LLP** | Payments practice spans "emerging fintech startups to established global payment processors," covering state money transmission law and the "licensing frameworks needed to operate across jurisdictions." Larger firm, but explicitly startup-inclusive. | [venable.com](https://www.venable.com/services/practices/payment-processing-and-merchant-services) |
| **Hudson Cook, LLP** | Consumer-finance regulatory boutique advising on "state money transmitter and money services business licensing laws"; its stated client base is money transmitters, MSBs, payment processors and third-party service providers rather than large banks. | [hudsoncook.com](https://www.hudsoncook.com/practices/fintech/) |
| **Stinson LLP** | "Regularly advise[s] companies regarding money transmitter and lending licensing requirements and handle[s] the application process on a national scale," and counsels FinTech companies "from startups to Fortune 500 corporations." | [stinson.com](https://www.stinson.com/capabilities-FinTech-Payments-Financial-Products) |

**Two caveats we want to be upfront about, because they may affect who is right for this
work:**

1. **None of these firms advertises IRS §6050W / third-party-settlement-organization
   analysis as a named service.** That work appears to be bundled into a broader fintech
   regulatory or tax engagement rather than marketed on its own. Section 4 of this packet
   may need a tax specialist alongside whoever takes Section 3.
2. **State escrow licensing, as a regime distinct from money transmission, is a narrow
   niche.** In our search, the firms that market "escrow licensing" directly are
   real-estate and title-focused practices with no marketplace or creator-economy work.
   The firms above address escrow exposure as part of money-transmission exemption
   analysis. **If you take this engagement, please tell us explicitly whether your Q1
   answer will cover state Escrow Law regimes in their own right, or only escrow-related
   exemptions under state money transmission acts.** Given the Fiverr order in Section 6
   was issued under California's Escrow Law rather than its money transmission law, this
   distinction matters to us a great deal.

---

## 8. Appendix

### 8.1 Underlying research

The full engineering research behind this packet is at
**`docs/plans/payer-of-record-2026-07.md`** in our repository (issue #41, dated
2026-07-25, approximately 1,100 lines). We can share it under engagement.

**Please read it with the following caveat, which its own header states:** it is
engineering research written by an engineer reading source code and public documentation.
**It is not legal or tax advice and was not written by a lawyer.** Its findings about what
our code does are directly verifiable and we stand behind them. Its legal and tax
reasoning is a set of hypotheses for you to accept, correct, or discard — and its §5 is
the list of questions that became Sections 3 and 4 of this packet.

One known staleness: that document quotes an earlier version of our terms of service
§7.4, which asserted that we never hold or custody funds. That text has since been
replaced; Section 2.3 of this packet describes the current version.

### 8.2 Source anchors

All line references are to commit `3c2774a0` of the RippleUGC repository.

[^1]: `app/terms/page.tsx:157-161` — the published terms describe two arrangements and state they "are not equivalent".
[^2]: `app/terms/page.tsx:163-171`; implementation at `lib/payout/wise-payouts.ts` (`loadWiseIntegration`) and `lib/payout/paypal-payouts.ts`, which decrypt per-brand credentials from the `PaymentIntegration` model.
[^3]: `lib/escrow/deposits.ts:368-381` (card) and `lib/escrow/deposits.ts:417-434` (ACH `us_bank_account`, off-session with `confirm: true`). Both call `getStripe().paymentIntents.create` — our own platform Stripe account.
[^4]: `lib/escrow/deposits.ts:136` — `MIN_ESCROW_DEPOSIT_CENTS = 5_000`.
[^5]: `lib/escrow/deposits.ts:185-186` — `netCreditedCents = grossCents - feeCents`.
[^6]: `lib/escrow/deposits.ts:138-159` — `STRIPE_CARD_FEE_BPS = 290`, `STRIPE_CARD_FEE_FIXED_CENTS = 30`; ACH delegates to the existing 0.8%-capped-$5 formula.
[^7]: `lib/escrow/deposits.ts:63-67` — source comment: the card rate "is used here as a documented ASSUMPTION — flagged in the U2 build report for the owner/verifier to confirm or adjust before launch."
[^8]: `lib/escrow/deposits.ts:33-34` — settlement "posts DEPOSIT (+grossCents) and DEPOSIT_FEE (-feeCents) ledger lines".
[^9]: `components/brand/EscrowAutoTopupCard.tsx` and `app/api/brand/escrow/auto-topup`.
[^10]: `lib/escrow/treasury.ts:1-17` — module header: "RIPPLE'S OWN physical balance checks, one per rail… the physical cash sits split (and possibly short) across Ripple's Stripe / Wise / PayPal accounts."
[^11]: `lib/payout/platform-credentials.ts:59-68` (`PLATFORM_WISE_API_TOKEN`, `PLATFORM_WISE_PROFILE_ID`) and `lib/payout/platform-credentials.ts:132-141` (`PLATFORM_PAYPAL_CLIENT_ID` / `_SECRET`). Header at `lib/escrow/treasury.ts:13-14`: these check "RIPPLE'S credentials… never a brand's own PaymentIntegration."
[^12]: `lib/escrow/treasury.ts:61-90` (Stripe), `:98-144` (Wise), `:180-247` (PayPal); the quoted error string is at `lib/escrow/treasury.ts:235`.
[^13]: `prisma/schema.prisma:6315-6323` — `model EscrowAccount`, keyed `brandId @unique`, with `availableCents` / `pendingCents` / `reservedCents`; append-only entries via `EscrowLedgerEntry`. Lazily created at `lib/escrow/account.ts:55`.
[^14]: Repository-wide search across `lib`, `app`, `worker`, `prisma` for `fbo|for benefit of|segregated|commingl|money transmitt|escrow agent|licens` returns no functional implementation — only prose in the terms page.
[^15]: `app/terms/page.tsx:176-187`.
[^16]: `lib/escrow/disburse.ts:807` (`dispatchConnectLeg`) calling `createTransfer` at `:944`, implemented at `lib/stripe/connect.ts:215-236` as `getStripe().transfers.create({ amount, currency, destination })` — a transfer out of our platform balance.
[^17]: `lib/escrow/disburse.ts:1008` (`dispatchWiseLeg`), reading platform credentials at `:1060`.
[^18]: `lib/escrow/disburse.ts:1336` (`dispatchPayPalLeg`), reading platform credentials at `:1467`.
[^19]: `lib/stripe/connect.ts:168` — `type: "express"`.
[^20]: Repository-wide search across `lib`, `app`, `worker` for `on_behalf_of` and `transfer_data`: zero occurrences.
[^21]: `lib/escrow/disburse.ts:620-624` — payments are claimed atomically from `PENDING`/`APPROVED` to `SENT`; `lib/escrow/proposal.ts:295` records an explicit approver on the proposal path.
[^22]: `lib/payout/payout-currencies.ts:92-138` — 38 enumerated currencies, 28 marked `AVAILABLE`; send-time authority is a live Wise `account-requirements` probe (`lib/payout/wise-payouts.ts`, `assertEmailRecipientSupported`).
[^23]: Search of `prisma/schema.prisma` for `taxprofile|w9|w8|1099|taxId|tin` returns nothing; the same search across `lib`, `app`, `worker` returns only the terms-page prose at footnote 24.
[^24]: `app/terms/page.tsx:203-210`.
[^25]: `lib/payout/wise-client.ts:19-22` and `lib/payout/paypal-client.ts:21-25` — `return live && appIsLive ? LIVE_BASE : SANDBOX_BASE`.
[^26]: `lib/escrow/treasury.ts:276-290` — `checkPlatformCredentialModeCoherence`; dispatch refuses on mismatch (`lib/escrow/disburse.ts:1410`).
[^27]: `prisma/schema.prisma:207` — `escrowEnabled Boolean @default(false)`.
[^28]: Source PDFs: DFPI Desist and Refrain Order, `https://dfpi.ca.gov/wp-content/uploads/sites/337/2012/06/Fiverr.pdf`; Stipulation, `https://dfpi.ca.gov/wp-content/uploads/sites/337/2019/04/Fiverr-International-Ltd-Stipulation-4-16-19.pdf`. Enforcement register entry: `https://dfpi.ca.gov/enforcement_action/fiverr-international-ltd/`.
[^29]: Footnotes 3, 4 and 9 above.
[^30]: Footnote 2 above.
[^31]: Footnote 21 above.
[^32]: Footnotes 5 and 6 above.
[^33]: Footnote 7 above.
[^34]: `https://dfpi.ca.gov/regulated-industries/escrow-law/online-escrow-companies/` — DFPI's published list of licensed online escrow companies.
