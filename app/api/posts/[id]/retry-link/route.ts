/**
 * GET /api/posts/[id]/retry-link?token=...
 *
 * PUBLIC, token-gated, one-click "Retry" from the post-failure email. A
 * logged-OUT creator clicks the link in their email and this re-publishes the
 * single FAILED target — no login, no visiting the site.
 *
 * Security: the only credential is the HMAC-signed token (lib/posts/retry-token.ts),
 * which is unforgeable, scoped to exactly one targetId, and time-limited. The
 * endpoint NEVER trusts the raw [id] in the URL — it always re-derives postId +
 * targetId from the verified token and requires the URL id to match. The actual
 * publish runs through the SAME guarded `retryPublishTarget` the session route
 * uses (FAILED-only, no-duplicate, cap-aware), so a GET-from-email is safe: it
 * is idempotent (replaying a link after success 409s on the FAILED guard).
 *
 * Outcome is conveyed by a 303 redirect to the public /retry-result page with a
 * friendly `status` query param.
 */
import { NextRequest, NextResponse } from "next/server";
import { verifyRetryToken } from "@/lib/posts/retry-token";
import { retryPublishTarget } from "@/lib/posts/retry-publish";
import {
  type RetryResultStatus,
  retryResultUrl,
} from "@/lib/posts/retry-result-status";

export const runtime = "nodejs";

/** 303 redirect to the public result page conveying `status`. */
function resultRedirect(req: NextRequest, status: RetryResultStatus): NextResponse {
  const base = process.env.NEXTAUTH_URL ?? new URL(req.url).origin;
  // 303 See Other → the follow-up is always a GET of the result page, even
  // though this handler was reached by a GET (belt-and-braces correctness).
  return NextResponse.redirect(retryResultUrl(base, status), 303);
}

/**
 * Map the typed retryPublishTarget result to a friendly result-page status.
 * Note: `retryPublishTarget` returns `{ ok: true }` for BOTH a fresh publish
 * AND adoption of an already-live PFM post, so "success" covers both. The
 * "already published" page status is reached when the FAILED guard rejects a
 * target that is now PUBLISHED (replay of a link after a prior success).
 */
function statusForResult(
  result: Awaited<ReturnType<typeof retryPublishTarget>>,
): RetryResultStatus {
  if (result.ok) return "success";
  if (result.code === "TIKTOK_RATE_CAP") return "cap";
  if (result.status === 429) return "cap";
  // 409 covers: already-published / cancelled / claim-lost, PFM still
  // processing, campaign deleted, or "this post has no video" — all of which
  // map to "no retry needed / can't retry right now". Distinguish the two most
  // useful cases for the creator:
  if (result.status === 409) {
    if (/still processing/i.test(result.error)) return "processing";
    if (/Only FAILED targets/i.test(result.error)) return "already";
    return "already";
  }
  return "failed";
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id: postIdFromUrl } = await params;
  const token = new URL(req.url).searchParams.get("token");

  const verified = verifyRetryToken(token);
  if (!verified) {
    return resultRedirect(req, "invalid");
  }

  // The token is the source of truth. Require the URL [id] to match the
  // signed postId so a tampered URL can never point a valid token at a
  // different post.
  if (verified.postId !== postIdFromUrl) {
    return resultRedirect(req, "invalid");
  }

  try {
    const result = await retryPublishTarget({
      postId: verified.postId,
      targetId: verified.targetId,
    });
    return resultRedirect(req, statusForResult(result));
  } catch (err) {
    console.error(
      "[retry-link] retryPublishTarget threw:",
      err instanceof Error ? err.message : String(err),
    );
    return resultRedirect(req, "failed");
  }
}
