/**
 * Minting, rotating, and revoking the public review token.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * LAZY MINTING — the decision, and why.
 *
 * The token is minted on FIRST SHARE, never eagerly for every post.
 *
 * The owner asked for "a public URL basically for all the posts", and lazy
 * minting delivers exactly that: every eligible post CAN have a link, one
 * click away. What it avoids is every post HAVING one. A token that exists is
 * a token that can leak — through a database dump, a log line, an over-broad
 * API response, a support screenshot, or a future endpoint that innocently
 * spreads a post row. Eager minting would arm a live capability URL for every
 * post in the table, including the overwhelming majority nobody will ever
 * share, and each of those URLs would approve a video and publish it to a real
 * social account.
 *
 * Lazy minting keeps the blast radius proportional to actual use: the set of
 * live tokens equals the set of posts a human deliberately shared. It also
 * makes expiry meaningful (the 7-day clock starts at the share, not at post
 * creation) and gives the audit trail a real signal — `reviewLinkCreatedAt`
 * answers "when was this exposed?", which an eagerly-minted column could not.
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
