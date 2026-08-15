/**
 * lib/sheets/handoff-video-link.ts — a STAFF-OPENABLE video link that is NOT a
 * bearer credential.
 *
 * ═══ THE PROBLEM ════════════════════════════════════════════════════════════
 * The owner's staff sheet has a `video_url` cell staff click to get the file to
 * post. What we hold is an S3 `storagePath` + `createSignedDownloadUrl`
 * (lib/storage.ts) — and a raw presigned S3 URL IS a bearer credential: anyone
 * who has it can fetch the object with no further check, for as long as the URL
 * is valid. The owner's sheet is currently WORLD-READABLE, so writing a
 * long-lived signed URL into it would hand that credential to everyone with the
 * link, forever (or until it expired, which only shrinks the window, not the
 * exposure class).
 *
 * ═══ THE FIX: A STABLE POINTER, A FRESH CREDENTIAL EVERY CLICK ═════════════
 * The sheet holds a STABLE link on OUR domain
 * (`{appUrl}/api/posts/handoff-video/<token>`). The token is a stateless,
 * HMAC-signed, unforgeable POINTER — it names which (post, video) to serve, and
 * proves it was minted by us, but it is not itself usable to fetch the file
 * from S3. Each click mints a FRESH, short-lived signed URL server-side (see
 * the route) and 302s to it. Nothing long-lived and fetchable ever sits in the
 * sheet.
 *
 * Mirrors `lib/posts/retry-token.ts`'s stateless HMAC pattern (sign the
 * base64url body, dot-join the signature, constant-time compare on verify) —
 * reused rather than re-invented. Deliberately NOT the same function: a retry
 * token's payload shape is `{postId, targetId, exp}` and this one is
 * `{postId, videoId, exp}`. Sharing the payload shape (even under a different
 * export) would let a token minted for one purpose verify successfully against
 * the other's parser by accident; the field names alone are cheap, load-bearing
 * domain separation.
 *
 * TTL is long (180 days, not the usual few-minutes-to-days a capability token
 * gets) because the token is NOT the sensitive part — it can't fetch anything
 * on its own, it only survives long enough to matter if a handed-off post sits
 * SHEET_PENDING/SHEET_WRITTEN for an unusually long time before staff open it.
 *
 * PRISMA/FETCH-ONLY-SAFE: only `crypto`. No `next/*`, no `next-auth`. Imported
 * by `handoff-writer.ts` (worker + Next) to MINT the link; the route that
 * VERIFIES it and talks to S3 lives under `app/api/`, which worker never
 * imports.
 */
import { createHmac, timingSafeEqual } from "crypto";
import { appUrl } from "@/lib/email/app-url";

/** Default token lifetime — see the module docblock for why this is long. */
export const HANDOFF_VIDEO_TOKEN_TTL_MS = 180 * 24 * 60 * 60 * 1000;

interface HandoffVideoTokenPayload {
  postId: string;
  videoId: string;
  exp: number;
}

export interface VerifiedHandoffVideoToken {
  postId: string;
  videoId: string;
}

function secret(): string {
  const s = process.env.NEXTAUTH_SECRET;
  if (!s) {
    throw new Error(
      "NEXTAUTH_SECRET is not set (needed to sign handoff video links)",
    );
  }
  return s;
}

function sign(body: string): string {
  return createHmac("sha256", secret()).update(body).digest("base64url");
}

/** Mint a signed, stateless token scoped to one (postId, videoId). */
export function signHandoffVideoToken(
  params: { postId: string; videoId: string },
  ttlMs: number = HANDOFF_VIDEO_TOKEN_TTL_MS,
): string {
  const payload: HandoffVideoTokenPayload = {
    postId: params.postId,
    videoId: params.videoId,
    exp: Date.now() + ttlMs,
  };
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url",
  );
  return `${body}.${sign(body)}`;
}

/**
 * Verify a handoff video token. Returns `{postId, videoId}` when the signature
 * is valid AND the token has not expired; otherwise null (forged, malformed,
 * expired, or — because the payload shape is checked — a token minted for a
 * DIFFERENT purpose, such as a retry-link token).
 */
export function verifyHandoffVideoToken(
  token: string | null | undefined,
): VerifiedHandoffVideoToken | null {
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

  let parsed: HandoffVideoTokenPayload;
  try {
    parsed = JSON.parse(
      Buffer.from(body, "base64url").toString("utf8"),
    ) as HandoffVideoTokenPayload;
  } catch {
    return null;
  }

  if (
    !parsed ||
    typeof parsed.postId !== "string" ||
    typeof parsed.videoId !== "string" ||
    typeof parsed.exp !== "number"
  ) {
    return null;
  }

  if (Date.now() > parsed.exp) return null;

  return { postId: parsed.postId, videoId: parsed.videoId };
}

/**
 * The stable, ABSOLUTE URL to put in the `video_url` cell. Absolute (not a
 * relative path) for the same reason `lib/email/app-url.ts` documents: this is
 * rendered by the worker, which runs on multiple Railway replicas that don't
 * all carry the same URL env vars, and a scheme-less link is unusable outside
 * an app context (a spreadsheet cell has no origin to resolve it against).
 */
export function buildHandoffVideoUrl(params: {
  postId: string;
  videoId: string;
}): string {
  const token = signHandoffVideoToken(params);
  return `${appUrl()}/api/posts/handoff-video/${token}`;
}
