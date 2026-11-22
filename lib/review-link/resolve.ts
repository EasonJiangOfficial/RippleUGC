/**
 * Token -> post resolution for the anonymous review surface.
 *
 * All three public endpoints (GET, approve, feedback) resolve through THIS
 * function, so the token shape check, the revocation check, the expiry check
 * and the two-party gate cannot diverge between read and write. A guard that
 * exists on the GET but not on the POST is the bug this module exists to make
 * impossible.
 *
 * NO-IDOR CONTRACT: the token is the ONLY key. This module's query is
 * `where: { reviewPublicId: token }` and nothing else — there is no code path
 * anywhere in the public surface that accepts a post id, campaign id, or user
 * id from the caller. A caller who swaps in a post id has changed nothing,
 * because no public route reads one.
 *
 * NOT AN EXISTENCE ORACLE: the only input is a 128-bit CSPRNG token. An
 * unknown token and a malformed token return the SAME flat `NOT_FOUND` with no
 * distinguishing body, and the shape check runs before the query so neither
 * costs a different amount of work. Since post ids are never accepted, the
 * endpoint cannot be asked "does post X exist?" at all.
 */
import { prisma } from "@/lib/prisma";
import { isShutDown } from "@/lib/shutdown";
import { publicReviewLinkAllowed, rawFootageOnly } from "./gate";
import { PUBLIC_REVIEW_SELECT, type PublicReviewRow } from "./public-view";
import {
  REVIEW_LINK_STATE,
  REVIEW_TOKEN_RE,
  type ReviewLinkState,
} from "./constants";

export type ResolvedReviewLink =
  /**
   * No such link. Returned for a malformed token AND for a well-formed token
   * with no row — indistinguishable on purpose.
   */
  | { readonly kind: "NOT_FOUND" }
  /**
   * The token resolved to a real row, but the link is not usable. Safe to
   * distinguish EXPIRED / REVOKED / NOT_ENABLED because reaching this branch
   * at all requires possessing a 128-bit token: possession is the proof that
   * the holder was legitimately given this link, so telling them WHY it stopped
   * working leaks nothing they did not already have. It is also the difference
   * between a person retrying forever and a person asking for a fresh link.
   */
  | {
      readonly kind: "UNAVAILABLE";
      /**
       * Narrowed to EXCLUDE "OK" — an unavailable link can never carry the
       * usable state. The type system enforces the split so a future branch
       * cannot return `{kind:"UNAVAILABLE", state:"OK"}` and have the page
       * render an actionable screen for a revoked link.
       */
      readonly state: Exclude<ReviewLinkState, "OK">;
    }
  /** Usable link. */
  | { readonly kind: "OK"; readonly row: PublicReviewRow };

/**
 * Resolve a raw token from the URL.
 *
 * @param now injectable clock so expiry is testable without faking timers.
 */
export async function resolveReviewLink(
  token: string,
  now: Date = new Date(),
): Promise<ResolvedReviewLink> {
  // Shape check BEFORE any query: a malformed token costs a regex, never a
  // database round-trip. Also bounds the input — an arbitrary-length string
  // never reaches Prisma.
  if (!REVIEW_TOKEN_RE.test(token)) return { kind: "NOT_FOUND" };
  // Shutdown mode (lib/shutdown.ts): a review link acts on an account, so it
  // stops working like a turned-off link.
  if (await isShutDown()) return { kind: "UNAVAILABLE", state: REVIEW_LINK_STATE.NOT_ENABLED };

  const row = await prisma.scheduledPost.findUnique({
    where: { reviewPublicId: token },
    select: PUBLIC_REVIEW_SELECT,
  });

  if (!row) return { kind: "NOT_FOUND" };

  // REVOCATION FIRST. A revoked link is a deliberate kill by the brand, and
  // that verdict outranks a passive expiry: if a link is both revoked and
  // expired, the honest message is "the brand turned this off", not "it aged
  // out". Checking revocation first also means revocation is effective
  // immediately regardless of the expiry window.
  if (row.reviewLinkRevokedAt != null) {
    return { kind: "UNAVAILABLE", state: REVIEW_LINK_STATE.REVOKED };
  }

  // Expiry. A null expiry is treated as UNUSABLE rather than "never expires" —
  // fail closed, so a row that somehow acquired a token without an expiry
  // (partial write, manual DB edit, future code path that forgets to set it)
  // is dead rather than immortal.
  if (row.reviewLinkExpiresAt == null || row.reviewLinkExpiresAt <= now) {
    return { kind: "UNAVAILABLE", state: REVIEW_LINK_STATE.EXPIRED };
  }

  // The gate is re-evaluated on EVERY request, not just at mint time. That is
  // what keeps the two kill switches — and the approval rule — REAL: flipping `User.reviewLinksDisabled`
  // or a post's `autoFeedbackOverride` to false kills every already-minted link
  // instantly, without hunting down and revoking each one. At ~41 new links a
  // day, per-post revocation alone would not be a usable response to a leak.
  //
  // It is also what stops a live token outliving its video. `videoId` can be
  // set back to null AFTER minting (a VA revision detach in
  // `lib/va/brand-decision.ts`, a slot-fill rollback in `worker/index.ts`), and
  // re-checking here is the only thing standing between that and a public URL
  // that resolves to a row with nothing to watch.
  const eligibility = {
    videoId: row.videoId,
    autoFeedbackOverride: row.autoFeedbackOverride,
    ownerLinksDisabled: row.user?.reviewLinksDisabled ?? false,
    creativePhase: row.creativePhase,
    editClaimDueAt: row.editClaimDueAt, editDeliveryDueAt: row.editDeliveryDueAt,
    editedVideoId: row.editedVideoId,
    plannedEditRequests: row.plannedEditRequests,
    batchEditRequest: row.batchEditRequest,
    // Approval owns the link (owner 2026-10-23): approval off answers the
    // same NOT_ENABLED "switched off" screen as a kill switch, per request.
    creatorRequireApproval: row.creatorRequireApproval ?? null,
    campaign: row.campaign,
  };

  // NOT_READY is checked BEFORE the general gate purely so the reviewer gets
  // the true reason. Both branches refuse identically; splitting them only
  // decides which sentence the page renders, and "the final cut isn't ready"
  // must never be reported as "the link was switched off".
  //
  // THE ORDER IS ALSO THE RAW-CLIPS GUARANTEE. Nothing below this line can be
  // reached while `videoId` holds raw footage, so `toPublicReviewView` — which
  // serialises `row.video` — is unreachable for an unfinished post.
  if (rawFootageOnly(eligibility)) {
    return { kind: "UNAVAILABLE", state: REVIEW_LINK_STATE.NOT_READY };
  }

  if (!publicReviewLinkAllowed(eligibility)) {
    return { kind: "UNAVAILABLE", state: REVIEW_LINK_STATE.NOT_ENABLED };
  }

  return { kind: "OK", row };
}
