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
 * `User.partnerCallBookedAt`, documented as self-attested in the schema, and
 * every sentence rendered from it says the creator reported it and that staff
 * confirm on the call. `PARTNER_CALL_SELF_ATTESTED_NOTE` is that sentence, and
 * it lives here so the UI cannot ship the marker without the caveat.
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
 * The caveat that must accompany any rendering of a `booked` state. Exported
 * (and asserted in tests) so the self-attested marker can never be presented
 * as a verified fact.
 */
export const PARTNER_CALL_SELF_ATTESTED_NOTE =
  "You told us you booked this. We confirm it on the call itself, not here.";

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
  /** A booking URL is configured for this deployment. */
  readonly bookingUrlConfigured: boolean;
  /** The self-attested marker is set. */
  readonly selfAttestedBooked: boolean;
  /**
   * ⚠️ RE-SCOPED 2026-08-14 (was `accountCount`, GLOBAL over every account the
   * creator has ever connected). Live connected accounts bound to a BOOSTED
   * campaign SPECIFICALLY. Non-zero means the thing the call exists to
   * arrange — the partner attaching an account to a boosted campaign — has
   * ALREADY happened AT LEAST ONCE. See {@link resolvePartnerCallState} for
   * why the global count was wrong and dangerous once self-serve OAuth
   * opened up for NORMAL campaigns.
   */
  readonly boostedCampaignAccountCount: number;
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
 * ⚠️⚠️ `boostedCampaignAccountCount > 0` satisfies the gate — CORRECTED
 * 2026-08-14, same day as the re-key. The FIRST version of this re-key kept
 * the OLD signal's SHAPE (a global, campaign-agnostic `accountCount`) and
 * only changed what gated on it. That was a real bug, caught before ship:
 * once self-serve OAuth opened up for NORMAL campaigns (the deliberate
 * loosening this re-key makes), almost every returning creator has SOME
 * connected account somewhere — and a global count would satisfy THIS gate
 * off the strength of accounts that have nothing to do with the boosted
 * campaign in question. Concretely: a creator self-connects an Instagram to
 * a NORMAL campaign (no call, correctly), then later boosts a SECOND,
 * unrelated campaign — a global count would silently mark the call
 * "already done" via `satisfiedBy: "accounts-already-attached"`, and the
 * creator would never be prompted to book it. The owner was explicit that
 * this must NOT happen for a legacy creator picking which campaign to keep
 * boosted: *"Obviously the one they choose they'll need to reset up the
 * account connections on the call."* A global count makes that impossible to
 * enforce even at the nudge level.
 *
 * So the signal is SCOPED: only accounts already bound to one of THIS
 * creator's BOOSTED campaigns count as evidence the call already happened.
 * `boostedCampaignAccountCount` is `> 0` in exactly two cases: an admin has
 * already attached an account via {@link
 * import("@/lib/connected-account/admin-connect").adminConnectAccountToCampaign}
 * (the ordinary path), or a boosted campaign inherited an account from
 * before boosting existed. Either way, it is evidence about a BOOSTED
 * campaign specifically, never about an unrelated NORMAL one.
 *
 * ⚠️ STILL AN AGGREGATE, NOT A TRUE PER-CAMPAIGN CHECK — and it cannot be one
 * at this layer, for the same structural reason the module header gives for
 * `hasBoostedCampaign`: the roadmap step and NAV_RULES gate a SURFACE, not
 * one specific campaign. A creator with TWO boosted campaigns, one already
 * set up and one brand new, will still read as "satisfied" here on the
 * strength of the first. That residual gap is bounded and low-stakes — this
 * signal only ever produces a NUDGE (the roadmap card, and whether the
 * accounts modal opens); it grants NO power over the connect action, which
 * enforces per-campaign correctly and unconditionally regardless of anything
 * in this file: `adminConnectAccountToCampaign` never reads
 * `partnerCallBookedAt` or any account count, and a creator's own OAuth bind
 * to a specific BOOSTED campaign is refused by `isAdminControlledConnect`
 * (lib/connected-account/admin-connect-policy.ts) no matter what this gate
 * says. The gap the OLD global count opened — a creator sailing past the
 * nudge on the strength of accounts that could not possibly help the NEW
 * boosted campaign — is what this fix closes; a creator with two DIFFERENT
 * boosted campaigns confusing the nudge for one with the other is a much
 * smaller, pre-existing shape of the same aggregate-vs-per-campaign
 * limitation `hasBoostedCampaign` already has.
 */
export function resolvePartnerCallState(signals: PartnerCallSignals): PartnerCallState {
  const required = signals.hasBoostedCampaign && signals.bookingUrlConfigured;
  if (!required) {
    return { required: false, satisfied: true, satisfiedBy: null };
  }
  if (signals.boostedCampaignAccountCount > 0) {
    return { required: true, satisfied: true, satisfiedBy: "accounts-already-attached" };
  }
  if (signals.selfAttestedBooked) {
    return { required: true, satisfied: true, satisfiedBy: "self-attested" };
  }
  return { required: true, satisfied: false, satisfiedBy: null };
}
