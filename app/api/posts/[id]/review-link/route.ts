/**
 * POST /api/posts/[id]/review-link — the CREATOR's "give me a working link".
 *
 * ────────────────────────────────────────────────────────────────────────────
 * WHY THIS EXISTS: A 7-DAY TOKEN AND A PERMANENT FEATURE ARE DIFFERENT THINGS.
 *
 * The owner's ruling is that every Ripple row with a video carries a review
 * link, with a copy button. Links are minted eagerly — on video attach
 * (`lib/review-link/auto-mint.ts`) and, for rows whose video predates that, by
 * `lib/review-link/backfill.ts`. But `REVIEW_LINK_TTL_MS` is 7 days, so without
 * this endpoint the ruling held only for rows whose video landed in the last
 * week: on day 8 every backfilled row rendered "Review link expired" and NO
 * ACTOR IN THE PRODUCT COULD MINT ANOTHER. The brand endpoint next door needs a
 * brand session AND a brand-linked campaign, which 1,935 of those rows do not
 * have. The feature died on a timer.
 *
 * Three fixes were possible and this is the one taken:
 *
 *   (a) RE-MINT ON DEMAND — this endpoint. Each URL stays short-lived; the
 *       AFFORDANCE is permanent.
 *   (b) drop the expiry for this class of link and rely on revocation. REJECTED:
 *       `lib/review-link/constants.ts` already records why expiry exists — the
 *       surface is anonymous, so a forwarded link is a leak NOBODY will ever
 *       report. Revocation only fires when a human notices, so it cannot be the
 *       primary control for an undetectable failure. Dropping the TTL would
 *       leave ~2,125 permanently live approve-capable URLs plus ~41/day.
 *   (c) sliding expiry refreshed on access. REJECTED, and it is the worst of the
 *       three: refreshing on the ANONYMOUS viewer's access renews a leaked URL
 *       forever precisely while an unauthorised party is using it. It turns the
 *       TTL from a bound into a keep-alive for whoever holds the token.
 *
 * What eager minting actually broke is subtler than "7 days is too short": the
 * TTL clock starts at the MINT, and the mint now happens when a video is
 * attached rather than when anyone shares anything. The clock was measuring the
 * wrong event. Re-minting when the creator reaches for the link restores the
 * intended semantics — the 7 days run from the DISCLOSURE.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * IT MINTS THROUGH `syncReviewLinkForPost`, NEVER ITS OWN WRITE — the same rule
 * `lib/review-link/backfill.ts` follows, for the same reason: the mint rules
 * (gate, same-video KEEP, different-video ROTATE, revocation survives, the
 * optimistic CAS) live in exactly one place. That function already IS the
 * behaviour this endpoint needs:
 *
 *   ACTIVE  -> KEPT. The SAME token and the SAME expiry come back. Copying is
 *              not a rotation: a brand mid-review must not have the URL it was
 *              emailed die because the creator pressed copy again. Deliberately
 *              NOT a quiet extension of a live token either — `token.ts` rules
 *              that out, and a capability whose window silently slides every
 *              time the owner looks at it has no window at all.
 *   EXPIRED -> ROTATED. The old URL was already dead, so nothing that worked
 *              stops working, and the replacement is a NEW token rather than a
 *              revival of the old one (anyone turned away at hour 169 stays
 *              turned away).
 *   NONE    -> MINTED. Also makes the backfill non-load-bearing: a row it never
 *              reached still produces a link the first time the creator asks.
 *   REVOKED -> refused (409). An off-switch a copy button can undo is not an
 *              off-switch. Reviving a revoked link stays where it was: the
 *              brand's explicit `POST /api/brand/posts/[id]/review-link?rotate=1`.
 *
 * ACCEPTED TRADEOFF: a link shared on day 6 of its window reaches the brand
 * with one day left, because an ACTIVE link is returned untouched. The remedy
 * is the same single click once it lapses.
 *
 * AUTHORIZATION. Creator-owned, not brand-owned: `where: { id, userId }`, so a
 * post under another account is indistinguishable from a missing one (404) —
 * the same shape as `DELETE /api/posts/[id]`. Under "View as" this is
 * unreachable at all: `middleware.ts` hard-blocks every mutation while the
 * impersonation cookie is present, which is the same posture `GET /api/posts`
 * takes when it refuses to derive a `reviewLink` for an impersonating leader.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/session";
import { checkRateLimit } from "@/lib/rate-limit";
import { routeHandler } from "@/lib/api/json-boundary";
import { syncReviewLinkForPost } from "@/lib/review-link/auto-mint";
import { buildReviewLinkUrl } from "@/lib/review-link/token";
import type { ReviewLinkSurface } from "@/lib/review-link/types";

type Params = { params: Promise<{ id: string }> };

/**
 * Why each refusal reads the way it does: a creator who cannot get a link needs
 * to know whether to attach a video, flip a switch back on, or stop trying.
 */
const REFUSALS: Record<string, { status: number; error: string }> = {
  SKIPPED_NO_VIDEO: {
    status: 409,
    error: "Attach a video before sharing a review link.",
  },
  // Owner 2026-10-23 ("do A"): a review link exists only while approval is on.
  SKIPPED_APPROVAL_OFF: {
    status: 409,
    error: "Turn on Require approval to get a review link for this post.",
  },
  SKIPPED_SWITCHED_OFF: {
    status: 409,
    error:
      "Review links are switched off for this post. Turn them back on to share it.",
  },
  // Copy note: this route serves the CREATOR, and most of its callers are on
  // their OWN campaigns, where there is no brand to ask — the old "Ask the
  // brand to generate a new one" was a dead end for them. Only a rotate
  // (POST /api/brand/posts/[id]/review-link?rotate=1, brand-only) revives a
  // revoked token, so say what is true for everyone: this link is dead, and on
  // a brand campaign the brand is who can mint another.
  SKIPPED_REVOKED: {
    status: 409,
    error:
      "This review link was switched off and can't be reused. On a brand UGC deal the brand can generate a new one.",
  },
  // Another attach hook wrote the row between our read and our write. Nothing
  // is broken and nothing was lost — the next click reads the winner's token
  // and KEEPs it, so "try again" is the honest instruction, not a placeholder.
  SKIPPED_RACE: {
    status: 409,
    error: "Something else updated this video just now — try again.",
  },
};

async function postHandler(_req: NextRequest, { params }: Params) {
  const { userId, error } = await requireSession();
  if (error) return error;

  // Matches the brand mint endpoint's budget. Minting is a write that produces
  // a live capability URL, so it is bounded even for the row's own owner.
  const rl = await checkRateLimit(`review-link:refresh:${userId}`, {
    maxRequests: 30,
    windowSec: 60,
  });
  if (!rl.allowed) {
    return NextResponse.json({ error: "Too many requests" }, { status: 429 });
  }

  const { id } = await params;
  const owned = await prisma.scheduledPost.findFirst({
    where: { id, userId: userId! },
    select: { id: true },
  });
  if (!owned) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const result = await syncReviewLinkForPost(owned.id);

  // MINTED / ROTATED / KEPT — the only outcomes that carry a token.
  if (result.token && result.expiresAt) {
    const reviewLink: ReviewLinkSurface = {
      state: "ACTIVE",
      url: buildReviewLinkUrl(result.token),
      expiresAt: result.expiresAt.toISOString(),
    };
    // The response shape is the SAME `ReviewLinkSurface` the list endpoint
    // derives, so the share component can swap one for the other without a
    // second mapping that could drift.
    return NextResponse.json({ reviewLink, outcome: result.outcome });
  }

  if (result.outcome === "SKIPPED_GONE") {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const refusal = REFUSALS[result.outcome] ?? {
    status: 409,
    error: "Couldn't generate a review link for this video.",
  };
  return NextResponse.json(
    { error: refusal.error, outcome: result.outcome },
    { status: refusal.status },
  );
}

export const POST = routeHandler(
  "posts/[id]/review-link POST",
  postHandler,
);
