/**
 * Shared constants for the anonymous public review link.
 *
 * Kept in their own module (no prisma / no next imports) so client components,
 * server routes, and tests all read the SAME literals without dragging the
 * server runtime into the browser bundle.
 */

/**
 * The public token is 32 lowercase hex chars — `crypto.randomBytes(16)`, i.e.
 * 128 bits of CSPRNG entropy. This matches the `Portfolio.publicId` precedent
 * byte for byte (see prisma/schema.prisma and
 * `app/api/portfolio/live/[publicId]/route.ts`).
 *
 * The shape is validated BEFORE any database read so a malformed token costs a
 * regex, not a query — which is also what keeps the endpoint from becoming a
 * timing oracle between "wrong shape" and "well-formed but unknown".
 */
export const REVIEW_TOKEN_RE = /^[0-9a-f]{32}$/;

/** Bytes of CSPRNG entropy behind a token (16 bytes -> 32 hex chars). */
export const REVIEW_TOKEN_BYTES = 16;

/**
 * How long a freshly minted (or rotated) link stays valid: 7 days.
 *
 * A share link that never expires is a permanent hole — it outlives the
 * campaign, the reviewer's employment, and the email thread it was pasted
 * into. Expiry is the backstop for the leak we cannot otherwise detect,
 * because the surface is anonymous: nobody will ever report "my link was
 * forwarded". Regenerating is one click and mints a NEW token, so the old
 * URL dies rather than being extended.
 *
 * EXPIRY FAILS CLOSED — it does nothing to the post. An expired link simply
 * stops working; the post stays exactly where it was, awaiting a real
 * decision. This deliberately does NOT adopt the timeout-action semantics of
 * the (currently dead, read-nowhere) `CampaignMessaging.approvalTimeoutAction`
 * column, whose default is AUTO_APPROVE: auto-approving on expiry would
 * publish a creator's video to a live connected account with NO human decision
 * at all — strictly worse than the anonymous decision this feature is already
 * carefully bounding. Silence is never consent here.
 */
export const REVIEW_LINK_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Actor sentinel written to `ScheduledPost.reviewDecidedVia` (and to
 * `ApprovalRecord.decidedBy`, which is a plain nullable String, not a user FK).
 *
 * Follows the established `PlatformPost.markedIrrelevantBy: "BRAND"` shape —
 * a literal actor string, not an id. There is no user id to record here by
 * design: the owner accepted that an anonymous link cannot answer "WHO
 * approved this?". What it MUST always answer is "did this arrive via the
 * public link or from a logged-in brand member?", and this is that answer.
 */
export const REVIEW_DECIDED_VIA_PUBLIC_LINK = "PUBLIC_LINK";

/** Display name recorded alongside a link decision (creator emails render it). */
export const REVIEW_LINK_ACTOR_NAME = "Review link";

/**
 * Name of the soft-bind cookie set on first view of a link.
 *
 * SOFT by design: it holds a random per-visitor id, is scoped to the review
 * path, and is used ONLY to make double-submits idempotent and to render "you
 * already approved this" on the visitor's own device. It is NOT an authz
 * control — a visitor with cookies blocked must still be able to approve
 * (the owner's "anyone with the link can act" requirement), so every code
 * path degrades to the token alone when the cookie is missing.
 */
export const REVIEW_VISITOR_COOKIE = "rugc_review_visitor";

/** Cookie lifetime — matches the link TTL so it can never outlive the link. */
export const REVIEW_VISITOR_COOKIE_MAX_AGE_SEC = REVIEW_LINK_TTL_MS / 1000;

/**
 * Why a link is not usable. The public GET returns exactly one of these, and
 * the page renders a DIFFERENT screen for each — a person holding a dead link
 * must be able to tell "this expired" from "the brand turned it off" from "you
 * typed it wrong", or they will keep retrying the wrong fix.
 *
 * Note these are only ever returned for a token that RESOLVED to a row. An
 * unknown token returns a flat 404 and never reaches this enum (see
 * `resolveReviewLink`) — telling an anonymous caller "that token is well-formed
 * but revoked" versus "no such token" would confirm the token existed.
 */
export const REVIEW_LINK_STATE = {
  OK: "OK",
  EXPIRED: "EXPIRED",
  REVOKED: "REVOKED",
  NOT_ENABLED: "NOT_ENABLED",
  /**
   * There is no FINISHED video to review yet — the post is out at an editor, or
   * a delivered cut is sitting unaccepted, so the only footage attached is the
   * creator's raw clips.
   *
   * It is a SEPARATE state from NOT_ENABLED, and merging them would be a lie in
   * the direction that matters. NOT_ENABLED's copy tells the reviewer the link
   * "has been switched off" — nobody switched anything off here, and a reviewer
   * told that would go and ask the creator to turn a setting back on that was
   * never turned off. The honest sentence is "the final cut isn't ready yet,
   * this same link will work once it is", which is exactly true: the gate is
   * re-evaluated per request, so the link revives by itself.
   */
  NOT_READY: "NOT_READY",
} as const;

export type ReviewLinkState =
  (typeof REVIEW_LINK_STATE)[keyof typeof REVIEW_LINK_STATE];

/**
 * Rate limits for the anonymous surface, keyed on client IP (`getClientIp`,
 * which trusts only `x-real-ip` — a forgeable `x-forwarded-for` would defeat
 * the whole control).
 *
 * The WRITE limit is deliberately tight: an unauthenticated endpoint that
 * transitions a post to SCHEDULED and publishes to a live account is an abuse
 * vector, and a real human reviewer clicks approve once. The READ limit is
 * looser (the page re-fetches after acting) but still bounded so the GET can't
 * be used to sweep for live tokens.
 */
export const REVIEW_READ_RATE_LIMIT = { maxRequests: 60, windowSec: 60 };
export const REVIEW_WRITE_RATE_LIMIT = { maxRequests: 10, windowSec: 60 };
