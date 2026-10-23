/**
 * ONE map from every Boosted-posting reason code to a plain sentence for the
 * creator (B12). Raw codes ("GROUP_NOT_CONFIRMED", "INVALID_GROUP") never reach
 * a toast, notice or notification; the route answers `swelloRefusalCopy(code)`
 * and keeps `code` only as a machine field.
 *
 * Covers: SwelloEditRefusal, SwelloCancellationRefusal, SwelloAuthorizationRefusal,
 * SwelloAuthorizedClaimRefusal, SwelloScheduleRefusal, SwelloJournalRefusal,
 * SwelloConfirmationRefusal, dispatcher SKIPPED reasons, cancel-pending BLOCKED
 * reasons, boosted slot codes, and the operation `refusalCode`s this protocol
 * stores: Swello's documented 400/401/404/409/423/429/503 codes (upper-cased),
 * its post `failure_reason`s, its warning codes, and our own settlements.
 * Lookup is case-insensitive, so Swello's lower_snake codes resolve too.
 */
import { BOOSTED_DEAL_UNCOVERED_MESSAGE, BOOSTED_DEAL_UNPAID_MESSAGE } from "@/lib/plan/boosted-campaigns";

const RESCHEDULE = "Pick a new time to send it again.";
const REFRESH = "Refresh the post and try again.";
const SUPPORT = "If it keeps happening, message support in your private Discord channel.";

export const SWELLO_REFUSAL_COPY = {
  // ── Edit / reschedule / cancel of a post already at Swello ──────────────
  NOT_FOUND: `We could not find this post. ${REFRESH}`,
  NOT_SWELLO: `This post is not with the posting partner. ${REFRESH}`,
  GROUP_NOT_CONFIRMED: "The posting partner has not confirmed this post yet. Try again in a few minutes.",
  INVALID_GROUP: `This post's schedule with the posting partner is out of sync. ${REFRESH} ${SUPPORT}`,
  INVALID_INTENT: `This change could not be matched to the post. ${REFRESH}`,
  TARGET_CHANGED: `This post's accounts changed. ${REFRESH}`,
  TERMINAL: "This post already went out or failed, so it can no longer be changed.",
  CANCELLATION_REQUESTED: "This post is being cancelled, so it can no longer be changed.",
  // An edit with no answer from Swello yet settles within 2 minutes of its
  // attempt (remote-edit.ts SWELLO_EDIT_SETTLE_MS); an edit refusal names its
  // real wait (swelloWaitCopy). A cancel waits only for an edit on the wire.
  MUTATION_PENDING: "Your last change is still reaching the posting partner. Try again in about a minute.",
  MISSING_SCHEDULE_PROOF: `The posting partner has not told us this post's time yet. Try again in a few minutes. ${SUPPORT}`,
  INVALID_SCHEDULE: "Boosted posts need at least 3 hours of lead time and can be scheduled up to 120 days ahead.",
  BOOSTED_BEYOND_TRIAL: "This time is after your free trial ends. Upgrade to schedule it, or pick an earlier time.",
  // The plan no longer covers Boosted posting on this deal (owner, 2026-10-19).
  // One sentence for every door, with both ways out.
  PLAN_INELIGIBLE: BOOSTED_DEAL_UNCOVERED_MESSAGE,
  BOOSTED_DEAL_UNCOVERED: BOOSTED_DEAL_UNCOVERED_MESSAGE,
  // The plan includes it; only the monthly charge has not gone through.
  BOOSTED_DEAL_UNPAID: BOOSTED_DEAL_UNPAID_MESSAGE,
  LOCKED: "This post is about to go out, so the posting partner has locked it. It can no longer be changed.",
  SCOPE_CHANGED: `This post's Boosted account changed. ${REFRESH}`,
  UNAVAILABLE: `This change could not be finished right now. ${REFRESH}`,
  RESCHEDULE_REFUSED: `This post could not be sent again. ${REFRESH} ${SUPPORT}`,
  FUNDING_CHANGED: `This post's credits changed since it was scheduled. ${REFRESH} ${SUPPORT}`,
  HAS_FOOTAGE: "This row has footage now, so it was left alone.",
  EDITOR_ACTIVE: "An editor is working on this post. Wait for the edit to finish, then try again.",
  // ── Authorization / claim / snapshot (sending a post to Swello) ──────────
  DISABLED: "Sending to the posting partner is switched off right now. Your post is saved.",
  DISABLED_OR_UNCONFIGURED: "Sending to the posting partner is switched off right now. Your post is saved.",
  INVALID_INPUT: `Something in this post cannot be sent (for example an empty caption). Check the caption and video. ${SUPPORT}`,
  LEAD_TIME: "Boosted posts need at least 3 hours of lead time. Pick a later time.",
  SOURCE_CHANGED: `This post changed while it was being sent. ${REFRESH}`,
  TRANSPORT_OWNED: `This post is handled by another publishing route. ${REFRESH}`,
  PRIOR_OPERATION: `This post already has a schedule with the posting partner. ${REFRESH}`,
  MEDIA_EXPIRED: `The video link expired before the post could be sent. ${RESCHEDULE}`,
  CREDIT_REFUSED: "You do not have enough credits to schedule this Boosted post. Add credits, then try again.",
  INVALID_AUTHORIZATION: `This post's schedule could not be verified. ${REFRESH} ${SUPPORT}`,
  POST_NOT_READY: "This post is not ready to schedule yet. Check its time and status.",
  VIDEO_NOT_READY: "This post's video is not ready yet. Add or finish the video, then try again.",
  TARGET_NOT_READY: "One of this post's accounts is not ready for Boosted posting yet.",
  UNSUPPORTED_FACEBOOK: "Boosted posting cannot post to Facebook directly. Use the Instagram Facebook cross-post instead.",
  UNSUPPORTED_SETTINGS: "Some settings on this post are not supported by Boosted posting. Remove them, then try again.",
  PAYLOAD_CHANGED: `This post changed while it was being sent. ${REFRESH}`,
  OPERATION_PENDING: "An earlier send of this post is still being confirmed. Try again in a few minutes.",
  STALE_ATTEMPT: `This post changed while it was being sent. ${REFRESH}`,
  RECEIPT_MISMATCH: `The posting partner's reply did not match this post. ${SUPPORT}`,
  STALE_CONFIRMATION: `This confirmation is out of date. ${REFRESH}`,
  UNSUPPORTED_INTENT: `This post's schedule could not be read. ${SUPPORT}`,
  INVALID_BINDING: `This post's schedule could not be verified. ${SUPPORT}`,
  NOT_CLAIMED: "This post is already being sent.",
  NOT_AUTHORIZED: `This post's schedule could not be verified. ${REFRESH}`,
  NOT_PENDING: `This post is no longer waiting to be sent. ${REFRESH}`,
  OPERATIONS_EXIST: `This post already reached the posting partner. ${REFRESH}`,
  STATE_CHANGED: `This post changed. ${REFRESH}`,
  // ── Boosted slot rules ──────────────────────────────────────────────────
  BOOSTED_OUTSIDE_POSTING_WINDOW: "Boosted posts go out between 8 AM and 2 AM Eastern. Pick a time in that window.",
  BOOSTED_POSTS_TOO_CLOSE: "Boosted posts on one account need 6 hours between them. Pick a later time.",
  BOOSTED_TOO_FAR_OUT: "Boosted posts can be scheduled up to 120 days ahead. Pick an earlier time.",
  // ── Swello's documented errors (POST/PATCH /v1/schedule) ────────────────
  NO_ACCOUNTS: `The posting partner did not get an account for this post. ${SUPPORT}`,
  TOO_MANY_ACCOUNTS: "The posting partner takes at most 10 accounts per post. Remove some accounts, then try again.",
  UNKNOWN_ACCOUNT: `The posting partner does not know this Boosted account. ${SUPPORT}`,
  ACCOUNT_UNSCHEDULABLE: `The posting partner cannot post to this account right now. ${SUPPORT}`,
  MISSING_CAPTION: "This post has no caption. Add one, then pick a new time.",
  INVALID_SCHEDULED_FOR: `The posting partner did not accept this time. ${RESCHEDULE}`,
  SCHEDULED_IN_PAST: `This time is already in the past. ${RESCHEDULE}`,
  SCHEDULED_TOO_SOON: "The posting partner needs at least 2 hours of lead time. Pick a later time.",
  SCHEDULED_TOO_FAR: "The posting partner takes posts up to 120 days ahead. Pick an earlier time.",
  VIDEO_UNREACHABLE: `The posting partner could not download the video. ${RESCHEDULE} ${SUPPORT}`,
  VIDEO_NOT_A_FILE: "The posting partner needs a direct video file. Upload the video again, then pick a new time.",
  VIDEO_TOO_LARGE: "This video is larger than 512 MB. Upload a smaller file, then pick a new time.",
  UNAUTHORIZED: `Ripple could not sign in to the posting partner. Nothing was posted. ${RESCHEDULE} ${SUPPORT}`,
  REMOTE_NOT_FOUND: `The posting partner could not find this post. ${RESCHEDULE}`,
  NEEDS_CONFIRMATION: "The posting partner needs you to confirm this post. Open the post to review and confirm it.",
  // Both are parked and sent again by the 2-minute recovery tick: a schedule
  // by retryParkedSwelloSchedules, a Change Time by retryParkedSwelloEdits
  // (which tells the creator once if it cannot be sent before the lock).
  RATE_LIMITED: "The posting partner is busy right now. Ripple sends it again in a few minutes.",
  TEMPORARILY_UNAVAILABLE: "The posting partner is briefly unavailable. Ripple sends it again in a few minutes.",
  BAD_REQUEST: `The posting partner did not accept this post. ${RESCHEDULE} ${SUPPORT}`,
  // Trial reels (any 4xx with the code; also Ripple's own check before any debit).
  TRIAL_REEL_NOT_ELIGIBLE: "Instagram hasn't turned on trial reels for this account yet, so this one wasn't posted. Your other platforms still post, and the credits for it are back.",
  TRIAL_REEL_DAILY_CAP: "This Instagram account already has 10 trial reels today (US Eastern), Instagram's daily limit. This one wasn't posted; your other platforms still post, and the credits for it are back.",
  // ── Our own settlements ─────────────────────────────────────────────────
  NOT_RECEIVED: `The posting partner never received this post. It was not sent again. ${RESCHEDULE}`,
  CONFIRMATION_EXPIRED: `This post was not confirmed in time, so it was taken off the schedule. ${RESCHEDULE}`,
  CANCELLED_BEFORE_SEND: "This post was cancelled before it was sent.",
  SIBLING_REFUSED: `Another account on this post was refused, so this account was not sent either. ${RESCHEDULE}`,
  RESCHEDULE_REQUIRED: `Nothing is scheduled with the posting partner for this post. ${RESCHEDULE}`,
  NOT_LIVE: "This account never reached the posting partner.",
  SUPERSEDED: "A newer change to this post replaced this one, so it no longer applies.",
  NOT_SENT: "This change was never sent to the posting partner.",
  // ── Swello post failure_reason (GET /v1/posts) ──────────────────────────
  MEDIA_REJECTED: "The platform rejected this video. Check the video, then schedule it again.",
  ACCOUNT_UNAVAILABLE: `This account was not available when the post was due. ${SUPPORT}`,
  PLATFORM_REJECTED: "The platform rejected this post. Check the caption and video, then schedule it again.",
  STALE: "This post was not sent in time. Schedule it again.",
  DEVICE_ERROR: `The posting partner had a device problem with this post. Schedule it again. ${SUPPORT}`,
  CANCELLED: "The posting partner cancelled this post.",
  // Ours: a Snapchat post still not out a full stale window after its time
  // (lib/swello/snapchat-not-landed.ts). Owner 2026-10-19: "if the post doesnt
  // land on snaphcat refund the credits to the person".
  SNAPCHAT_NOT_LANDED: "Snapchat didn't post this one. The credits for it are back.",
  // ── Swello warnings (409 needs_confirmation) ────────────────────────────
  POSTS_TOO_CLOSE: "This post is within 6 hours of another post on the same account.",
  OUTSIDE_POSTING_WINDOW: "This time is outside 8 AM to 2 AM Eastern.",
  DRIVE_URL: "The video link is a Drive link.",
  FACEBOOK_NOT_LINKED: "The Instagram account has no linked Facebook Page, so the Facebook cross-post will be skipped.",
  DUPLICATE_VIDEO: "This video was already posted to this account.",
} as const satisfies Record<string, string>;

export type SwelloRefusalCode = keyof typeof SWELLO_REFUSAL_COPY;

/** MUTATION_PENDING with its real wait (owner, 2026-10-17: the old "a few
 * minutes" was seconds, or never). */
export function swelloWaitCopy(waitMs: number): string {
  return waitMs > 60_000 ? "Your last change is still reaching the posting partner. Try again in about 2 minutes." : SWELLO_REFUSAL_COPY.MUTATION_PENDING;
}
export const SWELLO_REFUSAL_FALLBACK = `This could not be finished right now. ${REFRESH} ${SUPPORT}`;

/** Human copy for any reason code. Unknown codes get the fallback, never the code. */
export function swelloRefusalCopy(code: string | null | undefined): string {
  if (!code) return SWELLO_REFUSAL_FALLBACK;
  const key = code.replace(/^RETRY:/i, "").toUpperCase();
  return Object.prototype.hasOwnProperty.call(SWELLO_REFUSAL_COPY, key) ? SWELLO_REFUSAL_COPY[key as SwelloRefusalCode] : SWELLO_REFUSAL_FALLBACK;
}

/** A refused trial reel whose credits did NOT come back, because the target was
 * never charged (refused at authorization, D5, priced 0) or no share refund is
 * on the ledger: the same sentence without the credits claim.
 * ⚠️ DELIBERATE SPEC DEVIATION (for the owner): the SPEC's exact strings end
 * "...and the credits for it are back." That clause is kept wherever a refund
 * is on the ledger; it is dropped only here, where nothing was charged or the
 * refund is blocked, because the claim would be false. */
const TRIAL_REEL_NO_CREDITS_COPY: Record<string, string> = {
  TRIAL_REEL_NOT_ELIGIBLE: "Instagram hasn't turned on trial reels for this account yet, so this one wasn't posted. Your other platforms still post.",
  TRIAL_REEL_DAILY_CAP: "This Instagram account already has 10 trial reels today (US Eastern), Instagram's daily limit. This one wasn't posted; your other platforms still post.",
  SNAPCHAT_NOT_LANDED: "Snapchat didn't post this one. Message support in your private Discord channel to get its credits back.",
};
/** swelloRefusalCopy, minus any "credits are back" claim for a trial reel. */
export function swelloRefusalCopyNoCredits(code: string | null | undefined): string {
  return TRIAL_REEL_NO_CREDITS_COPY[code?.toUpperCase() ?? ""] ?? swelloRefusalCopy(code);
}
