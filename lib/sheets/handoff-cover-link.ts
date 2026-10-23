/**
 * lib/sheets/handoff-cover-link.ts — the `cover_url` cell in the staff handoff
 * Sheet: a partner-openable COVER IMAGE that is not a bearer credential.
 *
 * ═══ WHY A LINK AND NOT THE NUMBERS ════════════════════════════════════════
 * A cover is stored as `Video.coverImagePath` (an uploaded image), or as
 * `Video.coverFrameMs` (+ optional `Video.coverCrop`) — an OFFSET INTO THE
 * VIDEO. On the API rail a frame offset is enough, because Post for Me decodes
 * it. A HUMAN partner cannot decode a millisecond offset, and "3420 ms, zoom
 * 1.8, x 0.31" in a spreadsheet cell is not a cover. So the partner gets an
 * actual JPEG.
 *
 * ═══ SAME SHAPE AS `video_url`, AND FOR THE SAME REASON ════════════════════
 * The sheet is world-readable (see `handoff-video-link.ts`'s docblock in full).
 * A raw presigned S3 URL in a cell IS a bearer credential anyone with the link
 * can pass on. So this cell holds a STABLE, HMAC-signed POINTER on our own
 * domain — unforgeable, scoped to one (post, video), useless against S3 by
 * itself — and `app/api/posts/handoff-cover/[token]` mints a fresh 300-second
 * signed URL per click and 302s to it.
 *
 * ⛔ The payload field is `coverVideoId`, NOT `videoId`. Deliberate domain
 * separation from `handoff-video-link.ts`: both modules sign with the same
 * NEXTAUTH_SECRET, so a shared payload SHAPE would let a token minted to hand
 * out the VIDEO verify successfully as a token for the COVER (and vice versa).
 * Distinct field names are a free, load-bearing separation — exactly the
 * argument `handoff-video-link.ts` makes for not reusing `retry-token.ts`.
 *
 * ⚠️ A POST WITH NO COVER GETS AN EMPTY CELL, never a link. Blank means "the
 * platform picks its own frame", which is the honest pre-cover behaviour; a
 * link that 404s would read as a broken cover instead of an absent one. The
 * caller decides (see `hasVideoCover` in `lib/posts/cover.ts`) — this module
 * only mints.
 *
 * PRISMA/FETCH-ONLY-SAFE: only `crypto`. No `next/*`, no `next-auth`.
 */
import { createHmac, timingSafeEqual } from "crypto";
import { appUrl } from "@/lib/email/app-url";

/** Same 180 days as the video link, for the same reason: the token alone
 *  fetches nothing, and a handed-off row can sit unopened for a long time. */
export const HANDOFF_COVER_TOKEN_TTL_MS = 180 * 24 * 60 * 60 * 1000;

interface HandoffCoverTokenPayload {
  postId: string;
  coverVideoId: string;
  exp: number;
}

export interface VerifiedHandoffCoverToken {
  postId: string;
  videoId: string;
}

function secret(): string {
  const s = process.env.NEXTAUTH_SECRET;
  if (!s) {
    throw new Error(
      "NEXTAUTH_SECRET is not set (needed to sign handoff cover links)",
    );
  }
  return s;
}

function sign(body: string): string {
  return createHmac("sha256", secret()).update(body).digest("base64url");
}

/** Mint a signed, stateless token scoped to one (postId, videoId). */
export function signHandoffCoverToken(
  params: { postId: string; videoId: string },
  ttlMs: number = HANDOFF_COVER_TOKEN_TTL_MS,
): string {
  const payload: HandoffCoverTokenPayload = {
    postId: params.postId,
    coverVideoId: params.videoId,
    exp: Date.now() + ttlMs,
  };
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url",
  );
  return `${body}.${sign(body)}`;
}

/**
 * Verify a handoff COVER token. Returns `{postId, videoId}` when the signature
 * is valid and the token has not expired; otherwise null — forged, malformed,
 * expired, or minted for a different purpose (a handoff VIDEO token parses to
 * a payload with no `coverVideoId` and is rejected here).
 */
export function verifyHandoffCoverToken(
  token: string | null | undefined,
): VerifiedHandoffCoverToken | null {
  if (!token || typeof token !== "string") return null;

  const dot = token.lastIndexOf(".");
  if (dot <= 0 || dot === token.length - 1) return null;
  const body = token.slice(0, dot);
  const sig = token.slice(dot + 1);

  let expected: string;
  try {
    expected = sign(body);
  } catch {
    return null;
  }

  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;

  let parsed: HandoffCoverTokenPayload;
  try {
    parsed = JSON.parse(
      Buffer.from(body, "base64url").toString("utf8"),
    ) as HandoffCoverTokenPayload;
  } catch {
    return null;
  }

  if (
    !parsed ||
    typeof parsed.postId !== "string" ||
    typeof parsed.coverVideoId !== "string" ||
    typeof parsed.exp !== "number"
  ) {
    return null;
  }

  if (Date.now() > parsed.exp) return null;

  return { postId: parsed.postId, videoId: parsed.coverVideoId };
}

/**
 * The stable, ABSOLUTE URL for the `cover_url` cell. Absolute for the same
 * reason `handoff-video-link.ts` documents: a spreadsheet cell has no origin
 * to resolve a relative path against.
 */
export function buildHandoffCoverUrl(params: {
  postId: string;
  videoId: string;
}): string {
  const token = signHandoffCoverToken(params);
  return `${appUrl()}/api/posts/handoff-cover/${token}`;
}
