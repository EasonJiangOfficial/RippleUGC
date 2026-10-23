import { expect, it } from "vitest";
import { SWELLO_REFUSAL_COPY, SWELLO_REFUSAL_FALLBACK, swelloRefusalCopy } from "../refusal-copy";

// Every reason a Boosted-posting refusal can carry today (B12). Adding a
// reason without copy fails here instead of reaching a creator as a code.
const REASONS = {
  SwelloEditRefusal: ["NOT_FOUND", "BOOSTED_BEYOND_TRIAL", "PLAN_INELIGIBLE", "INVALID_SCHEDULE", "NOT_SWELLO", "INVALID_GROUP", "GROUP_NOT_CONFIRMED", "TARGET_CHANGED", "TERMINAL", "CANCELLATION_REQUESTED", "MUTATION_PENDING", "MISSING_SCHEDULE_PROOF", "LOCKED", "INVALID_INTENT", "SCOPE_CHANGED", "UNAVAILABLE", "RESCHEDULE_REQUIRED", "BOOSTED_OUTSIDE_POSTING_WINDOW", "BOOSTED_POSTS_TOO_CLOSE", "BOOSTED_TOO_FAR_OUT"],
  SwelloCancellationRefusal: ["NOT_FOUND", "NOT_SWELLO", "GROUP_NOT_CONFIRMED", "INVALID_GROUP", "FUNDING_CHANGED", "TARGET_CHANGED", "MUTATION_PENDING", "HAS_FOOTAGE", "EDITOR_ACTIVE"],
  SwelloAuthorizationRefusal: ["DISABLED", "INVALID_INPUT", "LEAD_TIME", "SOURCE_CHANGED", "TRANSPORT_OWNED", "PRIOR_OPERATION", "MEDIA_EXPIRED", "CREDIT_REFUSED", "FUNDING_CHANGED"],
  SwelloAuthorizedClaimRefusal: ["DISABLED", "INVALID_AUTHORIZATION", "SOURCE_CHANGED", "FUNDING_CHANGED", "MEDIA_EXPIRED", "LEAD_TIME", "CANCELLATION_REQUESTED"],
  SwelloScheduleRefusal: ["INVALID_INPUT", "SCOPE_CHANGED", "POST_NOT_READY", "PLAN_INELIGIBLE", "BOOSTED_BEYOND_TRIAL", "VIDEO_NOT_READY", "TARGET_NOT_READY", "UNSUPPORTED_FACEBOOK", "UNSUPPORTED_SETTINGS"],
  SwelloJournalRefusal: ["INVALID_INPUT", "SCOPE_CHANGED", "PAYLOAD_CHANGED", "OPERATION_PENDING", "STALE_ATTEMPT", "RECEIPT_MISMATCH"],
  SwelloConfirmationRefusal: ["NOT_FOUND", "DISABLED", "STALE_CONFIRMATION"],
  dispatchSkipped: ["DISABLED_OR_UNCONFIGURED", "NOT_FOUND", "UNSUPPORTED_INTENT", "INVALID_BINDING", "LEAD_TIME", "NOT_CLAIMED", "SCOPE_CHANGED", "NOT_AUTHORIZED"],
  cancelPendingBlocked: ["NOT_FOUND", "NOT_PENDING", "OPERATIONS_EXIST", "EDITOR_ACTIVE", "STATE_CHANGED", "HAS_FOOTAGE"],
  storedRefusalCodes: ["NOT_RECEIVED", "CONFIRMATION_EXPIRED", "CANCELLED_BEFORE_SEND", "SIBLING_REFUSED", "NOT_LIVE", "SUPERSEDED", "NOT_SENT", "CANCELLED", "NEEDS_CONFIRMATION", "UNAUTHORIZED", "REMOTE_NOT_FOUND", "RATE_LIMITED", "TEMPORARILY_UNAVAILABLE", "LOCKED", "MEDIA_EXPIRED", "LEAD_TIME", "SNAPCHAT_NOT_LANDED"],
  swello400: ["no_accounts", "too_many_accounts", "unknown_account", "account_unschedulable", "missing_caption", "invalid_scheduled_for", "scheduled_in_past", "scheduled_too_soon", "scheduled_too_far", "video_unreachable", "video_not_a_file", "video_too_large", "trial_reel_not_eligible", "trial_reel_daily_cap"],
  swelloFailureReason: ["media_rejected", "account_unavailable", "platform_rejected", "stale", "device_error"],
  swelloWarnings: ["posts_too_close", "outside_posting_window", "drive_url", "facebook_not_linked", "duplicate_video"],
};

it.each(Object.entries(REASONS).flatMap(([source, codes]) => codes.map(code => [source, code])))("%s %s has its own human sentence", (_source, code) => {
  const copy = swelloRefusalCopy(code);
  expect(copy).not.toBe(SWELLO_REFUSAL_FALLBACK);
  expect(copy).toMatch(/^[A-Z].*[.!]$/);
});

it("no sentence leaks a machine code", () => {
  for (const copy of Object.values(SWELLO_REFUSAL_COPY)) {
    expect(copy).not.toMatch(/\b[A-Z]{2,}_[A-Z_]{2,}\b/);
    expect(copy).not.toMatch(/\b[a-z]+_[a-z_]+\b/);
  }
});

it("GROUP_NOT_CONFIRMED and INVALID_GROUP read as plain retry copy (the raw toasts the owner saw)", () => {
  expect(swelloRefusalCopy("GROUP_NOT_CONFIRMED")).toBe("The posting partner has not confirmed this post yet. Try again in a few minutes.");
  expect(swelloRefusalCopy("INVALID_GROUP")).not.toContain("INVALID_GROUP");
});

it("lookup is case-insensitive, strips the parked-retry prefix, and never returns a code for unknown input", () => {
  expect(swelloRefusalCopy("video_unreachable")).toBe(swelloRefusalCopy("VIDEO_UNREACHABLE"));
  expect(swelloRefusalCopy("RETRY:RATE_LIMITED")).toBe(swelloRefusalCopy("RATE_LIMITED"));
  for (const unknown of ["SOMETHING_NEW", "", null, undefined, "__proto__", "constructor"]) expect(swelloRefusalCopy(unknown)).toBe(SWELLO_REFUSAL_FALLBACK);
});

// Defect B (owner, 2026-10-16): the 429/503 sentence promises a resend, and
// the 2-minute tick now performs it (recover-intents.ts retryParkedSwelloEdits
// for a Change Time, retryParkedSwelloSchedules for a schedule). It never
// promises a vague "tries again" that nothing backs.
it("the busy and unavailable sentences say Ripple sends it again", () => {
  for (const code of ["RATE_LIMITED", "TEMPORARILY_UNAVAILABLE", "RETRY:RATE_LIMITED"]) {
    expect(swelloRefusalCopy(code)).toMatch(/Ripple sends it again in a few minutes\.$/);
    expect(swelloRefusalCopy(code)).not.toMatch(/tries again/i);
  }
});

// SPEC copy (owner-approved, 2026-10-18): exact strings for the two trial reel refusals.
it("trial reel refusals read the SPEC sentences, in either letter case", () => {
  expect(swelloRefusalCopy("trial_reel_not_eligible")).toBe("Instagram hasn't turned on trial reels for this account yet, so this one wasn't posted. Your other platforms still post, and the credits for it are back.");
  expect(swelloRefusalCopy("TRIAL_REEL_DAILY_CAP")).toBe("This Instagram account already has 10 trial reels today (US Eastern), Instagram's daily limit. This one wasn't posted; your other platforms still post, and the credits for it are back.");
});
