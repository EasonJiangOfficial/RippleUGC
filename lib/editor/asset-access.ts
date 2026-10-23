/**
 * lib/editor/asset-access.ts — WHO MAY DOWNLOAD ONE REQUEST'S INGREDIENTS.
 *
 * Owner, 2026-08-03: *"on the editor side when they take the job they should be
 * able to download all the assets."*
 *
 * ═══ A PRESIGNED URL IS A BEARER TOKEN. THAT IS THE WHOLE PROBLEM. ═════════
 * Everything else in this feature is guarded by a session: no session, no
 * response. A presigned GET is not. Once minted it is a capability that works
 * for ANYONE who has the string, from any IP, with no cookie, until it expires
 * — so the decision to mint one is the ONLY enforcement point that exists, and
 * it happens BEFORE any of the protection can be applied.
 *
 * This module is that decision, and it is PURE — no Prisma, no S3, no next/*,
 * no session — so every allow and every deny can be enumerated in a unit test
 * instead of being argued about in a route handler. The route's job is reduced
 * to: read the row, read the session, call this, obey it.
 *
 * ═══ THE RULE ══════════════════════════════════════════════════════════════
 * Three principals, and nobody else:
 *
 *   CREATOR      — it is their own footage. Always.
 *   CLAIM HOLDER — the editor named in `editorUserId`, and ONLY while the
 *                  request is CLAIMED or DELIVERED.
 *   STAFF        — an admin, who already has legitimate access to everything.
 *
 * ⚠️ THE STATUS TERM IS NOT DECORATION — IT IS THE EXPIRY GUARD. Q14 returns an
 * abandoned request to the pool and, if it goes stale again, CANCELS it. The
 * `EditRequest_claim_coherent` CHECK deliberately permits a CANCELLED row to
 * RETAIN its `editorUserId` (a delivery-timeout cancellation records who
 * abandoned it). So `editorUserId === viewer` ALONE would keep handing the
 * creator's raw footage to an editor whose claim timed out days ago. Requiring
 * CLAIMED-or-DELIVERED is what makes "claim released ⇒ access ends" true:
 *   - returned to the pool → status AVAILABLE and editorUserId null → denied twice;
 *   - cancelled after timeout → status CANCELLED, editorUserId retained → denied
 *     by the status term, which is the ONLY term that catches it.
 *
 * ═══ WHY SCOPE IS NOT RE-CHECKED HERE ══════════════════════════════════════
 * Deliberate, and it makes the guard STRICTER rather than looser. An
 * out-of-org editor cannot be the claim holder in the first place — the claim
 * CAS in `claimEditRequest` is scope-bounded, so `editorUserId` can only ever
 * name someone who was in scope at claim time. Holding the claim is therefore
 * strictly narrower than being in scope, and re-checking scope could only ever
 * DENY someone who already holds a claim (an editor whose org changed
 * mid-job), never admit anyone extra. The one principal a scope check would add
 * is "any other editor in the same org", which is exactly who must NOT get the
 * files.
 *
 * ═══ EVERY DENIAL IS A 404 ═════════════════════════════════════════════════
 * Not 403. A 403 confirms the id exists, which lets an editor enumerate other
 * orgs' request ids by probing — the same reason `claimEditRequest` 404s an
 * out-of-scope request rather than refusing it. `reason` is for OUR logs; the
 * route sends one flat message.
 */

/** Which principal is being served. Recorded so a route can log it. */
export type EditRequestAssetViewerRole = "CREATOR" | "CLAIM_HOLDER" | "STAFF";

export type EditRequestAssetAccessDecision =
  | { allowed: true; as: EditRequestAssetViewerRole }
  | {
      allowed: false;
      /** ALWAYS 404 — see the docblock. Typed as a literal so a future
       *  "helpful" 403 is a compile error, not a review catch. */
      status: 404;
      reason:
        | "NOT_FOUND"
        | "NOT_THE_CLAIM_HOLDER"
        | "CLAIM_NOT_ACTIVE"
        | "NOT_PERMITTED";
    };

/**
 * The statuses during which the claim holder may read the ingredients.
 *
 * DELIVERED is included on purpose: the editor did the work and may be asked to
 * re-cut it, and revoking their access the instant they upload would make a
 * revision request impossible. CANCELLED is DELIBERATELY ABSENT — that is the
 * timed-out/abandoned case, and it is precisely the one that must lose access.
 * AVAILABLE is absent because a request in the pool has no holder at all.
 */
export const CLAIM_ACTIVE_STATUSES: ReadonlyArray<string> = Object.freeze([
  "CLAIMED",
  "DELIVERED",
]);

export interface EditRequestAssetAccessInput {
  /** The session user. */
  viewerUserId: string;
  /** `null` when no such request exists — kept explicit so "missing" and
   *  "not yours" produce the SAME answer without the caller having to
   *  remember to make them match. */
  request: {
    /** `null` once the creator deleted their account. The CREATOR arm below
     *  compares it against an already-non-blank viewer id, so `null === viewer`
     *  is false and a detached request simply grants nobody the creator role —
     *  no bypass, and the editor/staff arms are unaffected. */
    creatorUserId: string | null;
    editorUserId: string | null;
    status: string;
  } | null;
  /** Resolved by the caller from the session. Admins already reach everything. */
  isStaff: boolean;
}

/**
 * THE decision. Order is the contract:
 *
 *   1. NO ROW → NOT_FOUND. Nothing downstream can leak what does not exist.
 *   2. CREATOR → allowed. Checked before the editor terms because a creator who
 *      is somehow also the editor of their own request is still the creator.
 *   3. STAFF → allowed.
 *   4. CLAIM HOLDER → allowed only while the claim is ACTIVE.
 *   5. Everything else → denied.
 *
 * Note what is NOT here: no "any editor", no "any editor in scope", no "the
 * previous holder", no "an editor with a pending claim request". Each of those
 * was a way for one creator's raw footage to reach someone who is not working
 * on it.
 */
export function decideEditRequestAssetAccess(
  input: EditRequestAssetAccessInput,
): EditRequestAssetAccessDecision {
  const { request } = input;
  if (!request) return { allowed: false, status: 404, reason: "NOT_FOUND" };

  const viewer = (input.viewerUserId ?? "").trim();
  // An empty viewer id must never match an empty column. Both `editorUserId`
  // and a malformed session could be blank-ish, and `"" === ""` would be an
  // authentication bypass rather than a match.
  if (!viewer) return { allowed: false, status: 404, reason: "NOT_PERMITTED" };

  if (request.creatorUserId === viewer) return { allowed: true, as: "CREATOR" };
  if (input.isStaff) return { allowed: true, as: "STAFF" };

  if (request.editorUserId && request.editorUserId === viewer) {
    // The holder — but only while they actually hold it.
    if (!CLAIM_ACTIVE_STATUSES.includes(request.status)) {
      return { allowed: false, status: 404, reason: "CLAIM_NOT_ACTIVE" };
    }
    return { allowed: true, as: "CLAIM_HOLDER" };
  }

  // An editor who never claimed it, an editor whose claim was released to
  // another editor, or anyone else at all.
  return { allowed: false, status: 404, reason: "NOT_THE_CLAIM_HOLDER" };
}

/**
 * ═══ HOW LONG A MINTED LINK LIVES ══════════════════════════════════════════
 * FIVE MINUTES. Short, and short on purpose.
 *
 * The trade-off is one-directional: the link only has to survive long enough
 * for the browser to START each transfer, because an S3 presigned GET is
 * validated at request time and an in-flight download is NOT interrupted when
 * the URL expires. So a large file downloading for twenty minutes is fine — the
 * five minutes bounds how long a LEAKED link (a shoulder-surfed screen, a
 * pasted-into-Slack URL, a browser history entry on a shared machine) remains a
 * working key to another person's raw footage.
 *
 * `createSignedDownloadUrl`'s own default is 3600s, which is right for the
 * publish worker fetching its own object and wrong for handing a capability to
 * a human. Passed explicitly at every call site here rather than left to that
 * default.
 */
export const EDIT_REQUEST_ASSET_URL_TTL_SECONDS = 300;
