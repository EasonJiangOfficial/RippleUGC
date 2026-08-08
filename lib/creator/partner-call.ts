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
 * So the tier rule is NOT re-derived here. `planNeedsPartnerCall` is exactly
 * `isExternalHandoffPlan`, imported. If the routing table ever changes which
 * tiers hand off, this gate follows it automatically instead of drifting into
 * "PRO/MAX" written down a second time. LITE and FREE auto-publish through
 * Post-for-Me and need no partner, so they are never asked; ADMIN keeps a
 * testable path and is never asked either.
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
 * Does this plan need the partner call at all?
 *
 * Aliased to the publish-routing predicate rather than re-listing tiers: the
 * call exists because a HUMAN publishes for these plans, so "needs the call"
 * and "hands off to a human" are the same question asked twice.
 */
export function planNeedsPartnerCall(plan: PlanTier): boolean {
  return isExternalHandoffPlan(plan);
}

export interface PartnerCallSignals {
  /** EFFECTIVE plan (lib/plan.ts), never the raw User.plan column. */
  readonly plan: PlanTier;
  /** A booking URL is configured for this deployment. */
  readonly bookingUrlConfigured: boolean;
  /** The self-attested marker is set. */
  readonly selfAttestedBooked: boolean;
  /**
   * Live connected accounts. Non-zero means the thing the call exists to
   * arrange has ALREADY happened — see {@link resolvePartnerCallState}.
   */
  readonly accountCount: number;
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
 * ⚠️ `accountCount > 0` satisfies the gate. This is the clause that keeps the
 * change ADDITIVE for people who are already using the product. The call's
 * entire purpose is "the partner gets logged into your accounts and attaches
 * them"; a creator who already has live connected accounts has, by definition,
 * already got past whatever this gate is guarding. Without this clause, every
 * existing PRO/MAX creator would wake up to a locked accounts surface on
 * deploy day and a demand to book a meeting to reach something they set up
 * months ago. That is a retroactive lockout, and it is the single most likely
 * way this feature causes an incident.
 */
export function resolvePartnerCallState(signals: PartnerCallSignals): PartnerCallState {
  const required = planNeedsPartnerCall(signals.plan) && signals.bookingUrlConfigured;
  if (!required) {
    return { required: false, satisfied: true, satisfiedBy: null };
  }
  if (signals.accountCount > 0) {
    return { required: true, satisfied: true, satisfiedBy: "accounts-already-attached" };
  }
  if (signals.selfAttestedBooked) {
    return { required: true, satisfied: true, satisfiedBy: "self-attested" };
  }
  return { required: true, satisfied: false, satisfiedBy: null };
}
