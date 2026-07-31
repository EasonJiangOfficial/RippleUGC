/**
 * Minting, rotating, and revoking the public review token.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * SUPERSEDED 2026-07-26 — LAZY MINTING IS NO LONGER THE POLICY.
 *
 * This file used to argue for minting on FIRST SHARE only, on the grounds that
 * "a token that exists is a token that can leak" and that eager minting would
 * "arm a live capability URL for every post in the table". That reasoning is
 * preserved here rather than deleted, because it is the cost side of a trade
 * the owner has now made in the other direction:
 *
 *   "The link itself should be just on all posts, on all Ripple rows If a
 *    Creator has a video attached to the row"
 *
 * Links are now minted automatically the moment a video is attached — see
 * `lib/review-link/auto-mint.ts`, which is the primary caller — AND for the
 * rows that already had a video when that shipped, via
 * `lib/review-link/backfill.ts`. The ruling is about rows, not about attach
 * events: a creator whose video landed last week gets a link too, which is the
 * ~2,125 live URLs the owner was shown and accepted.
 *
 * So laziness bounds nothing here any more, and neither does "attach events
 * only". What bounds the blast radius is what it always should have been: the
 * token is a 128-bit CSPRNG value scoped to exactly one post, the 7-day expiry
 * starts at the mint rather than at a share, revocation is checked before
 * expiry, and two kill switches are re-evaluated on EVERY public request so a
 * minted token can be killed in bulk without hunting it down.
 *
 * THE EXPIRY BOUNDS THE URL, NOT THE FEATURE — do not read `REVIEW_LINK_TTL_MS`
 * as an expiry date on the owner's ruling. Because the mint now fires on
 * ATTACH, the 7-day clock started measuring the wrong event: a row whose video
 * landed a fortnight ago would otherwise read "Review link expired" with no
 * actor in the product able to mint another. `POST /api/posts/[id]/review-link`
 * is that actor — the creator's own copy click re-mints a lapsed link, so each
 * URL stays short-lived while the row keeps its link forever. See that route's
 * header for why a sliding expiry and a TTL-free link were both rejected.
 *
 * The functions below are unchanged in contract and remain the ONLY writers of
 * `reviewPublicId` besides the CAS in `auto-mint.ts`. `mintReviewLink` is still
 * used by the authenticated brand endpoint for an explicit re-share/rotate.
 * ────────────────────────────────────────────────────────────────────────────
 */
import { randomBytes } from "crypto";
import { prisma } from "@/lib/prisma";
import { REVIEW_LINK_TTL_MS, REVIEW_TOKEN_BYTES } from "./constants";

/**
 * Generate a fresh token: 32 lowercase hex chars from `crypto.randomBytes(16)`.
 *
 * CSPRNG, 128 bits. NOT `Math.random()` (predictable from observed output),
 * NOT a sequential id, NOT a cuid — a cuid embeds a timestamp and a
 * monotonic counter, so possessing a few would let an attacker narrow the
 * search space for others. This is a capability: the ONLY thing standing
 * between a stranger and approving a video is the difficulty of guessing it,
 * so it gets full CSPRNG entropy and nothing cheaper.
 *
 * Matches `Portfolio.publicId` byte for byte — same generator, same length,
 * same alphabet, same `@unique` column — so the two public capability tokens
 * in this codebase are one pattern rather than two.
 */
export function generateReviewToken(): string {
  return randomBytes(REVIEW_TOKEN_BYTES).toString("hex");
}

export interface MintedReviewLink {
  readonly token: string;
  readonly expiresAt: Date;
  readonly createdAt: Date;
}

/**
 * Mint a link for a post, or return the existing live one.
 *
 * Idempotent by default: calling this twice on a post with a healthy link
 * returns the SAME token rather than churning it, so a brand that clicks
 * "share" twice does not invalidate the URL they just pasted into an email.
 *
 * @param rotate force a NEW token, killing the previous URL. This is the
 *   "rotate" half of revocation — used when a link may have leaked, and also
 *   the way to extend an expired link (a fresh token with a fresh 7 days,
 *   never a quiet extension of the old one).
 */
export async function mintReviewLink(
  postId: string,
  { rotate = false }: { rotate?: boolean } = {},
  now: Date = new Date(),
): Promise<MintedReviewLink> {
  const existing = await prisma.scheduledPost.findUnique({
    where: { id: postId },
    select: {
      videoId: true,
      reviewPublicId: true,
      reviewLinkExpiresAt: true,
      reviewLinkRevokedAt: true,
      reviewLinkCreatedAt: true,
    },
  });

  const hasLiveLink =
    existing?.reviewPublicId != null &&
    existing.reviewLinkRevokedAt == null &&
    existing.reviewLinkExpiresAt != null &&
    existing.reviewLinkExpiresAt > now;

  if (!rotate && hasLiveLink) {
    return {
      token: existing!.reviewPublicId!,
      expiresAt: existing!.reviewLinkExpiresAt!,
      createdAt: existing!.reviewLinkCreatedAt ?? now,
    };
  }

  const token = generateReviewToken();
  const expiresAt = new Date(now.getTime() + REVIEW_LINK_TTL_MS);

  await prisma.scheduledPost.update({
    where: { id: postId },
    data: {
      reviewPublicId: token,
      // Record WHICH video this token belongs to, exactly as the auto-mint path
      // does. Without this an explicit brand re-share would leave the identity
      // null, and the very next attach hook would read that as "provenance
      // unknown" and rotate the URL the brand had just copied.
      reviewLinkVideoId: existing?.videoId ?? null,
      reviewLinkCreatedAt: now,
      reviewLinkExpiresAt: expiresAt,
      // Minting or rotating always clears a previous revocation — the new
      // token is a NEW capability and must not inherit the old one's tombstone.
      reviewLinkRevokedAt: null,
    },
  });

  return { token, expiresAt, createdAt: now };
}

/**
 * Revoke a post's link — the off-switch. A share link with no off-switch is a
 * permanent hole.
 *
 * Sets the tombstone rather than nulling the token, deliberately: keeping the
 * dead token in the column means a later request carrying it resolves to THIS
 * row and can be answered "revoked" instead of a bare 404, and it preserves
 * the audit trail of what was shared. `resolveReviewLink` checks revocation
 * FIRST, so the kill is effective immediately regardless of expiry.
 *
 * Idempotent: revoking an already-revoked or never-minted link is a no-op.
 */
export async function revokeReviewLink(
  postId: string,
  now: Date = new Date(),
): Promise<{ revoked: boolean }> {
  const result = await prisma.scheduledPost.updateMany({
    where: {
      id: postId,
      reviewPublicId: { not: null },
      reviewLinkRevokedAt: null,
    },
    data: { reviewLinkRevokedAt: now },
  });
  return { revoked: result.count > 0 };
}

/**
 * Revoke EVERY live link pointing at a given video — the deletion off-switch.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * OWNER-REPORTED 2026-07-30: "if I delete a video from a row it should delete
 * the link right now it still shows the page and the vid attached".
 *
 * `ScheduledPost.video` is `onDelete: Cascade`, so deleting a `Video` normally
 * deletes the posts referencing it and their tokens along with them. Measured
 * read-only in production the same day: 0 of 180 live links pointed at a
 * missing or null video, so that cascade plus the resolve-time `videoId` gate
 * genuinely do hold today. This function is NOT redundant with them, for one
 * specific reason:
 *
 *   `DELETE /api/videos` deletes the STORAGE OBJECT FIRST and the row second
 *   (deliberately — see that route). If the DB delete then fails, the bytes are
 *   gone but the post row SURVIVES, still carrying a live token and a non-null
 *   `videoId`. The resolve-time gate checks that `videoId` is non-null, which it
 *   still is, so the link keeps resolving and the page keeps rendering with a
 *   dead player. That is exactly the reported symptom, and no cascade fires
 *   because no row was ever deleted.
 *
 * Calling this BEFORE the destructive work inverts the failure mode: a partial
 * delete leaves a DEAD LINK to a video that still exists, rather than a LIVE
 * LINK to a video that does not. A dead link is recoverable (the brand rotates)
 * and leaks nothing; a live link to deleted content is precisely the exposure
 * the owner objected to. Order over atomicity, because the storage delete
 * cannot join a database transaction.
 *
 * Revoking is also strictly safer than nulling the token: `resolveReviewLink`
 * checks revocation FIRST, so the kill is immediate, and keeping the dead token
 * lets a later request be answered "revoked" instead of a bare 404.
 *
 * IDEMPOTENT: scoped to rows that still have a token and are not already
 * revoked, so re-running it is a no-op that reports 0.
 * ────────────────────────────────────────────────────────────────────────────
 *
 * @returns how many links were killed (0 is a normal, non-error outcome).
 */
export async function revokeReviewLinksForVideo(
  videoId: string,
  now: Date = new Date(),
): Promise<{ revoked: number }> {
  const result = await prisma.scheduledPost.updateMany({
    where: {
      // The videoId filter IS the safety property. Without it this revokes
      // every link in the table.
      videoId,
      reviewPublicId: { not: null },
      reviewLinkRevokedAt: null,
    },
    data: { reviewLinkRevokedAt: now },
  });
  return { revoked: result.count };
}

/** Absolute URL for a token, for the share affordance and emails. */
export function buildReviewLinkUrl(token: string): string {
  const base = (
    process.env.NEXT_PUBLIC_APP_URL ??
    process.env.NEXTAUTH_URL ??
    "https://app.rippleugc.com"
  )
    .trim()
    .replace(/\/+$/, "");
  return `${base}/review/${encodeURIComponent(token)}`;
}
