/**
 * lib/creator/partner-call.ts — THE PARTNER ONBOARDING CALL, AS A DOMAIN RULE.
 *
 * ═══ WHY A CALL IS A PREREQUISITE AND NOT A MARKETING STEP ═════════════════
 * Owner, verbatim (2026-08-08):
 *   "for using v2 auto posting and auto-warming are done through a partner …
 *    They need to hop on a call with the client, the account holder, to
 *    basically log into their accounts whenever a person makes a new campaign
 *    and attach their accounts. Force them to book a meeting."
 *
 * That is coherent because of `lib/plan/publish-routing.ts`: on V2 a PRO/MAX
 * scheduled post does NOT auto-publish, it routes `EXTERNAL_HANDOFF` to a
 * staff-operated Sheet where a HUMAN posts it. A human cannot post to a
 * creator's Instagram without being logged into it, and nobody logs into
 * somebody's social account off the back of a form. Hence the call.
 *
 * ═══ 2026-08-14 — RE-KEYED FROM PLAN TIER TO CAMPAIGN BOOSTED ══════════════
 * Owner, verbatim: *"Maybe boosted campaigns, you can just connect. You have
 * to hop on a call and then for the unboosted ones it's one where you can
 * just connect it with the Oauth"* — confirmed explicitly ("yes 1 and 2 are
 * right").
 *
 * BEFORE this date the gate fired on `planNeedsPartnerCall(plan)`, i.e. on
 * whether the creator's PLAN was PRO/MAX — any campaign, boosted or not. A
 * PRO/MAX creator with zero boosted campaigns was still forced through the
 * call to connect ANY account, on ANY campaign.
 *
 * AFTER, the gate reads {@link PartnerCallSignals.hasBoostedCampaign} — a
 * fact about the creator's CAMPAIGNS, not their plan:
 *   · has a live BOOSTED campaign  → must book the call; the account-attach
 *     route already refuses their own OAuth bind on that campaign
 *     (`isAdminControlledConnect`, lib/connected-account/admin-connect-policy.ts)
 *     — the admin attaches an EXISTING account instead (see admin-connect.ts).
 *   · no boosted campaign, any plan → self-serve OAuth, no call, ever.
 *
 * THIS IS A LOOSENING AND IT IS DELIBERATE. A PRO/MAX creator with zero
 * boosted campaigns used to be blocked behind the call and, after this
 * change, is not. Two reasons this is safe rather than reckless:
 *   1. It is exactly what the owner asked for — plan tier was always a proxy
 *      for "will a human ever touch this creator's accounts", and "has a
 *      boosted campaign" is the same question asked directly instead of
 *      through the proxy.
 *   2. It cannot retroactively unlock anyone who was actually relying on the
 *      OLD gate to keep the partner in the loop: every one of production's
 *      195 campaigns is NORMAL (`fulfilment` shipped `@default(NORMAL)`, no
 *      backfill — lib/plan/boosted-campaigns.ts), so `hasBoostedCampaign` is
 *      `false` for the entire existing population on deploy day. The
 *      loosening only ever applies going forward, to a creator who has not
 *      yet boosted anything.
 *
 * `planNeedsPartnerCall` is KEPT below, `@deprecated`, as the tombstone for
 * the OLD rule — its guard test inverts cleanly (same shape as
 * `requiresDriveForPlan` in onboarding-roadmap-shared.ts) rather than being
 * deleted, so a regression back to plan-tier gating shows up as a readable
 * diff. Nothing in the live gate calls it any more.
 *
 * ⚠️ "Boosted" is read from the ONE existing definition,
 * `BOOSTED_CAMPAIGN_WHERE` (lib/plan/boosted-campaigns.ts) — the same
 * predicate the recurring $25/month charge counts over and
 * `campaignConnectMode` gates the admin-attach on. This module stays PURE
 * (no prisma), so the boosted-campaign FACT is computed by the caller
 * (`lib/creator/onboarding-roadmap.ts`, `app/api/creator/partner-call/route.ts`)
 * exactly the way `accountCount` already was, and handed in as a plain
 * boolean.
 *
 * ═══ "BOOKED" IS SELF-ATTESTED, AND SAYS SO ════════════════════════════════
 * The owner's link is a GOOGLE APPOINTMENT SCHEDULE. Google exposes no booking
 * webhook for those at all (Calendly at least has one), so "did they book?" is
 * not merely uninstrumented here — it is UNOBSERVABLE from the link. Two
 * honest options existed:
 *
 *   (a) the creator TELLS us they booked, and staff confirm by the call
 *       actually happening;
 *   (b) a staff-only flag, set by hand after the call.
 *
 * This module implements (a), deliberately. (b) cannot lie, but it makes a
 * paying creator's progress wait on a human clearing a queue — the exact
 * support incident an onboarding gate must not create. (a) can lie, so the
 * ONLY defence is that it never pretends otherwise: the marker is named
 * `Campaign.partnerCallBookedAt`, documented as self-attested in the schema,
 * and every sentence rendered from it says the creator reported it and that
 * staff confirm on the call. `PARTNER_CALL_SELF_ATTESTED_NOTE` is that
 * sentence, and it lives here so the UI cannot ship the marker without the
 * caveat.
 *
 * ⚠️ THE MARKER IS PER-CAMPAIGN AS OF 2026-08-15, and staff now have a QUEUE
 * (the admin "Partner calls" tab) showing who is waiting, for which campaign,
 * and since when. That is (b)'s visibility WITHOUT (b)'s blocking property:
 * nobody's progress waits on the queue being cleared, but a booking nobody
 * honours is no longer invisible either — which is the honest answer to "(a)
 * can lie".
 *
 * It is deliberately NOT set by merely opening the booking link. An inferred
 * click ("they must have booked, they clicked") is a lie the product tells
 * ITSELF; an explicit "I've booked my call" is a statement the creator makes.
 * Same data, honest provenance.
 *
 * ═══ CONFIG: NO URL ⇒ NO GATE ══════════════════════════════════════════════
 * The booking URL is `SiteSettings.partnerCallBookingUrl` (see
 * {@link PARTNER_CALL_BOOKING_URL_SETTING}), read through the one resolver
 * `getPartnerCallBookingUrl()`. When it is unset the gate is not "blocked
 * pending config" — it is ABSENT. A forced step with no destination is a
 * locked-out user, and an admin can blank this field at any time.
 *
 * The column is SEEDED with the owner's link rather than shipping null, so the
 * gate is live on deploy instead of being a backend nobody can reach.
 *
 * PURE: no prisma, no next/*, no fetch. Safe in a client component and in the
 * Railway worker.
 */
import { isExternalHandoffPlan } from "@/lib/plan/publish-routing";
import type { PlanTier } from "@/lib/plan-tiers";

/**
 * Which admin setting holds the booking URL.
 *
 * A SIBLING of `brandCalendlyUrl`, not a reuse of it. The existing field is
 * admin-editable and URL-validated and is currently read by nobody outside the
 * admin panel, so hijacking it was technically possible — and it is still the
 * wrong move on two counts:
 *
 *   1. AUDIENCE. `brandCalendlyUrl` is a BRAND sales/demo booking, grouped in
 *      the admin UI under "Brand billing defaults". This is an OPERATIONS call
 *      with a paying creator. One field for both means the owner cannot change
 *      one without moving the other, and the day they point the brand link at
 *      a sales funnel, every PRO/MAX creator gets sent to it.
 *   2. THE NAME WOULD LIE. The owner's link is a GOOGLE APPOINTMENT SCHEDULE,
 *      not Calendly. Storing it in a column called `brandCalendlyUrl` makes
 *      both halves of the name false.
 *
 * The usual objection to a sibling column — "it ships empty, so the feature is
 * 0% reachable on day one" — is answered by SEEDING it: the schema default and
 * the migration both write the owner-supplied link, so it works on deploy and
 * is still editable without one.
 */
export const PARTNER_CALL_BOOKING_URL_SETTING = "partnerCallBookingUrl" as const;

/** Where the partner-call card is mounted (beside the Discord card). */
export const PARTNER_CALL_SURFACE_PATH = "/settings";

/** The read/attest/undo endpoint. Server-owned so a client cannot drift. */
export const PARTNER_CALL_API_PATH = "/api/creator/partner-call";

/** Roadmap step title. Exported so the roadmap and the card cannot disagree. */
export const PARTNER_CALL_STEP_TITLE = "Book your partner call";

/**
 * Empty-accounts copy for a BOOSTED campaign (or a creator whose campaigns
 * are all boosted). Admin/partner attaches handles after the call — telling
 * that creator to "Connect an account" is a lie. One string, every surface.
 */
export const BOOSTED_EMPTY_ACCOUNTS_COPY =
  "A Ripple partner attaches your handles after the call. You don't connect them here.";

/**
 * The caveat that must accompany any rendering of a `booked` state.
 *
 * ⚠️ RE-POINTED 2026-08-26. It used to read "You told us you booked this",
 * because the creator ticked their own booking off. Owner, verbatim: *"on the
 * creator side you cant mark the call as booked from creator side, the admin
 * partner can only do that"*. The marker is now a PARTNER statement, so the
 * note says whose statement it is. The export name is unchanged on purpose:
 * every surface that renders a booked state reads this one string, and that
 * is the property worth keeping.
 */
export const PARTNER_CALL_SELF_ATTESTED_NOTE =
  "A Ripple partner marked this after the call. You cannot tick it off here.";

/**
 * What the creator is told INSTEAD of an "I've booked my call" button. One
 * string, every surface (the boost panel, the create wizard, Settings), so the
 * three cannot drift into three different explanations of the same rule.
 */
/**
 * ⛳ THE PENDING BOOST, IN ONE SENTENCE (owner 2026-08-27).
 *
 * The creator picked Boosted and the charge is waiting on a PARTNER, not on
 * them. This is the NEUTRAL note that replaced the red "Couldn't boost" error
 * and the "Finish without boosting" downgrade on the wizard's finish step —
 * owner, verbatim: *"the red text shouldnt show up at all and the finish
 * wihtout boosting shouldnt show up"*, *"it should continue as boosted"*.
 *
 * One string so the wizard's review step, the join wizard's review step and
 * the UGC Deal page's accounts section cannot drift into three explanations of
 * one rule. It states what is TRUE — the deal is boosted-pending, a partner
 * does the next bit — and never apologises for a refusal the creator cannot
 * act on.
 */
export const PENDING_BOOST_NOTE =
  "This UGC Deal is set up as Boosted. A Ripple partner runs the call, connects your accounts on it, and boosting starts from then.";

export const PARTNER_CALL_PARTNER_MARKS_COPY =
  "Open the calendar and book your slot. A Ripple partner marks the call as done once you have spoken, so there is nothing to tick off here.";

/**
 * @deprecated SUPERSEDED 2026-08-14. This was the WHOLE gate before the
 * re-key: "needs the call" used to mean "plan hands off to a human"
 * (`isExternalHandoffPlan`), regardless of whether the creator had boosted
 * anything. `resolvePartnerCallState` no longer calls this — it reads
 * {@link PartnerCallSignals.hasBoostedCampaign} instead. Kept as the
 * tombstone for the old rule (its guard test inverts rather than deletes),
 * and because it is still a true fact worth having a name for: a plan that
 * cannot reach the premium rail at all can never HAVE a boosted campaign
 * either (`boostedCampaignEntitlement`, lib/plan/boosted-campaigns.ts), so
 * this remains the honest answer to "could this plan ever be gated", just not
 * to "is this creator gated right now".
 */
export function planNeedsPartnerCall(plan: PlanTier): boolean {
  return isExternalHandoffPlan(plan);
}

export interface PartnerCallSignals {
  /**
   * Does this creator have a live BOOSTED campaign? (`BOOSTED_CAMPAIGN_WHERE`,
   * lib/plan/boosted-campaigns.ts — the SAME predicate the recurring charge
   * and the admin-attach gate both use.) Replaces `plan` as of 2026-08-14: see
   * the module header for why plan tier was the wrong key.
   */
  readonly hasBoostedCampaign: boolean;
  /**
   * Is this account on the free trial right now? Optional so existing callers
   * (onboarding roadmap, boost debit) keep the 2026-08-14 loosening: no boost
   * ⇒ gate skipped. When true, Settings still OFFERS the booking card so a
   * new signup can book the call the landing page promises. Does NOT replace
   * the pre-debit partner-call gate on boost.
   */
  readonly isTrialing?: boolean;
  /** A booking URL is configured for this deployment. */
  readonly bookingUrlConfigured: boolean;
  /**
   * ⚠️⚠️⚠️ RE-KEYED 2026-08-15 FROM THE USER TO THE CAMPAIGN. Was
   * `selfAttestedBooked: boolean` — "`User.partnerCallBookedAt` is set", i.e.
   * ONE booking per creator, for life.
   *
   * Owner, verbatim: *"Also require a booked meeting for each new boosted
   * campaigns set up, book a call each time to connect accounts on boosted
   * campaigns"*.
   *
   * The user-level boolean was the LAST aggregate in this file that a campaign
   * other than the one needing the call could satisfy — a third instance of
   * the same root cause the two 2026-08-14 passes chased out of `accountCount`
   * and `boostedCampaignAccountCount` (see `resolvePartnerCallState`'s
   * docblock), and the worst of the three, because it did not even need a
   * second campaign to be currently set up: one attestation, once, covered
   * every boosted campaign the creator would ever create. Campaign B, boosted
   * a month later with nothing attached and never discussed with the partner,
   * inherited campaign A's booking silently.
   *
   * This counts live BOOSTED campaigns still AWAITING a call: no live
   * connected account AND no per-campaign attestation
   * (`Campaign.partnerCallBookedAt`). Satisfied only at exactly 0.
   *
   * ⚠️ FAILS CLOSED TO A NON-ZERO SENTINEL, exactly like
   * `boostedCampaignsMissingAccountCount` below and for the identical reason:
   * `0` is the value that GRANTS the escape hatch, so it is the one value a
   * database error must never silently produce. Every caller uses
   * `.catch(() => 1)`.
   *
   * ⚠️ NECESSARILY ≤ `boostedCampaignsMissingAccountCount`: it is that same
   * query plus `partnerCallBookedAt: null`. A campaign that already has a live
   * account can never be counted here without being counted there too, which
   * is why the account escape hatch is checked FIRST in the resolver.
   */
  readonly boostedCampaignsAwaitingCallCount: number;
  /**
   * ⚠️⚠️ RE-DESIGNED 2026-08-14 (second pass, same day — an independent review
   * caught what the FIRST correction missed). Was `boostedCampaignAccountCount`
   * — a flat count of accounts bound to ANY of the creator's boosted campaigns.
   * That was STILL WRONG: a creator with boosted campaign A (already has an
   * account) and boosted campaign B (brand new, nothing attached) would read
   * `boostedCampaignAccountCount > 0` (true, thanks to A) and be marked
   * satisfied — even though B, the campaign this gate exists to protect,
   * has never had the partner touch it. Campaign B's requirement was being
   * satisfied by campaign A's state.
   *
   * The count is now the OPPOSITE question: how many of this creator's live
   * BOOSTED campaigns have ZERO live connected accounts? Satisfied only when
   * this is exactly 0 — i.e. EVERY boosted campaign already has an account,
   * so there is nothing left for the call to arrange. One under-set-up
   * boosted campaign (A ready, B not) now correctly keeps `required` +
   * unsatisfied, no matter how many OTHER campaigns are already done.
   *
   * ⚠️ FAILS CLOSED THE OPPOSITE WAY FROM `hasBoostedCampaign`: on a database
   * error the caller defaults this to a NON-ZERO sentinel (see
   * lib/creator/onboarding-roadmap.ts), because zero here GRANTS an escape
   * hatch — the safe default on "we can't prove every campaign is set up" is
   * to assume one is NOT, never to assume all of them are.
   */
  readonly boostedCampaignsMissingAccountCount: number;
}

export interface PartnerCallState {
  /**
   * True when this creator should be asked to book. False means the step is
   * SKIPPED entirely (wrong plan, or no URL configured) — never "blocked".
   */
  readonly required: boolean;
  /** True when the gate is satisfied, by attestation or by already having accounts. */
  readonly satisfied: boolean;
  /** Why it is satisfied, for copy and for tests. */
  readonly satisfiedBy: "self-attested" | "accounts-already-attached" | null;
}

/**
 * The whole rule, in one place.
 *
 * ⚠️⚠️⚠️ THE ESCAPE HATCH IS "EVERY BOOSTED CAMPAIGN IS SET UP", NOT "SOME
 * BOOSTED CAMPAIGN IS". CORRECTED 2026-08-14, SECOND PASS (an independent
 * review caught what the first correction — scoping the count to boosted
 * campaigns at all — still missed). `boostedCampaignsMissingAccountCount ===
 * 0` satisfies the gate. Two bugs, same day, same root cause (an aggregate
 * signal answering "ANY campaign of mine" when the question is "THIS
 * campaign"):
 *
 *   BUG 1 (original code): `accountCount` was GLOBAL — any account, any
 *   campaign, including NORMAL ones. Fixed by scoping to boosted campaigns.
 *   BUG 2 (the scoped fix, still wrong): `boostedCampaignAccountCount` was
 *   "does ANY of my boosted campaigns have AN account" — so a creator with
 *   boosted campaign A (set up) and NEW boosted campaign B (nothing
 *   attached) read as satisfied on the strength of A, even though B — the
 *   very campaign the gate exists to protect right now — has never had the
 *   partner touch it. Owner, verbatim, is exactly the case this must refuse:
 *   *"Obviously the one they choose they'll need to reset up the account
 *   connections on the call."*
 *
 * The fix: count boosted campaigns MISSING an account, not accounts present.
 * `hasBoostedCampaign` decides the gate EXISTS; this count decides whether it
 * is DONE — and it can only read "done" when NOTHING is missing.
 *
 *   BUG 3 (2026-08-15, THE ONE THIS PASS CLOSES): the BOOKING itself was still
 *   an "ANY campaign of mine" fact. `selfAttestedBooked` read
 *   `User.partnerCallBookedAt` — ONE attestation per creator, for life — so
 *   the two fixes above only ever bit a creator who had NEVER attested. Book
 *   once, and every boosted campaign forever after was satisfied by that
 *   single booking, including campaigns created months later that the partner
 *   had never heard of. Owner, verbatim: *"Also require a booked meeting for
 *   each new boosted campaigns set up, book a call each time to connect
 *   accounts on boosted campaigns"*. The marker moved to
 *   `Campaign.partnerCallBookedAt` and this signal became
 *   `boostedCampaignsAwaitingCallCount`. `User.partnerCallBookedAt` is a
 *   tombstone; NOTHING in this file reads it any more.
 *
 * All three bugs are one bug, found three times: a signal answering "ANY
 * campaign of mine" when the question is "THIS campaign". Every input to this
 * resolver is now a per-campaign count taken at its WORST case.
 *
 * ⚠️ STILL AN AGGREGATE AT THIS LAYER, and it still cannot be anything else
 * here, for the same structural reason the module header gives for
 * `hasBoostedCampaign`: the roadmap step and NAV_RULES gate a SURFACE, not one
 * specific campaign ID. What changed across the three passes is what the
 * aggregate is taken OVER and in which DIRECTION it fails. It is now the WORST
 * case across all of a creator's boosted campaigns (any one unbooked and
 * unattached ⇒ not satisfied) instead of the BEST case (any one done ⇒
 * satisfied), and each campaign's contribution is now derived from that
 * campaign's OWN booking rather than from a creator-wide flag — so the
 * aggregate can no longer be cleared by a campaign, or a booking, that has
 * nothing to do with the one actually needing the call.
 * This signal only ever produces a NUDGE (the roadmap card, and whether the
 * accounts modal opens); it grants NO power over the connect action, which
 * enforces per-campaign correctly and unconditionally regardless of anything
 * in this file: `adminConnectAccountToCampaign` never reads
 * `partnerCallBookedAt` or any account count, and a creator's own OAuth bind
 * to a specific BOOSTED campaign is refused by `isAdminControlledConnect`
 * (lib/connected-account/admin-connect-policy.ts) no matter what this gate
 * says.
 *
 * ⚠️ `hasBoostedCampaign` FAILS CLOSED TO `false` ON A DATABASE ERROR
 * (`.catch(() => 0)` in every caller) — DELIBERATELY THE OPPOSITE DIRECTION
 * from `boostedCampaignsMissingAccountCount`'s error fallback, and both are
 * correct for what they each guard:
 *   · `hasBoostedCampaign` failing to `false` means "skip the whole gate,
 *     self-serve as if nothing were boosted". This is safe because it is
 *     LITERALLY TRUE whenever the failure is the `Campaign.fulfilment`
 *     column not existing: no row can carry `fulfilment = BOOSTED` in a
 *     database where that column does not exist, so "no boosted campaign" is
 *     not a guess in that case, it is the fact. And even for an arbitrary,
 *     unrelated database error, this signal is a UX NUDGE ONLY — it never
 *     reaches the actual enforcement. `isAdminControlledConnect` /
 *     `campaignConnectMode` (lib/connected-account/admin-connect-policy.ts,
 *     admin-connect.ts) independently re-read `Campaign.fulfilment` at the
 *     moment of the CONNECT ACTION and fail closed to CREATOR_CONNECTED on
 *     their OWN error — so a false-negative here never lets a self-serve
 *     OAuth bind land on a campaign that is actually boosted; it can only,
 *     in the worst case, fail to show the "book a call" card for one request.
 *   · `boostedCampaignsMissingAccountCount` failing to a NON-ZERO sentinel
 *     (never `0`) means "assume something is still missing, keep the gate
 *     up". `0` is the value that GRANTS the escape hatch, so it is the one
 *     value a failure must never produce — the same "the NEW power fails
 *     closed by being denied" shape used throughout
 *     lib/connected-account/admin-connect.ts.
 */
export function resolvePartnerCallState(signals: PartnerCallSignals): PartnerCallState {
  const offerCall =
    signals.hasBoostedCampaign || signals.isTrialing === true;
  const required = offerCall && signals.bookingUrlConfigured;
  if (!required) {
    return { required: false, satisfied: true, satisfiedBy: null };
  }
  // Trial with no boosted campaign: show the book path. Do not treat
  // "zero boosted campaigns missing accounts" as the escape hatch — that
  // count is vacuously 0 when nothing is boosted.
  if (!signals.hasBoostedCampaign) {
    return { required: true, satisfied: false, satisfiedBy: null };
  }
  if (signals.boostedCampaignsMissingAccountCount === 0) {
    return { required: true, satisfied: true, satisfiedBy: "accounts-already-attached" };
  }
  if (signals.boostedCampaignsAwaitingCallCount === 0) {
    return { required: true, satisfied: true, satisfiedBy: "self-attested" };
  }
  return { required: true, satisfied: false, satisfiedBy: null };
}
