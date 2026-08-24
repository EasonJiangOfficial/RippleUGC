/**
 * GET /api/campaigns/[id]/feedback
 *
 * CREATOR-FACING campaign-wide brand feedback feed. Returns the most recent
 * rejection feedback the brand left across the WHOLE campaign program — every
 * creator copy of the brand campaign (all Campaign rows sharing this
 * campaign's brandId, the same program scope the program-leaderboard uses) —
 * so any creator on the campaign can learn from feedback given to their
 * peers, not just their own.
 *
 * SCOPE: posts with a non-null rejectionReason only (a reasonless reject
 * surfaces nothing here), newest first, capped at the latest 20.
 *
 * AUTHZ (security-critical — no IDOR, scoped to THIS brand campaign only):
 *  - caller identity comes from the SESSION (`requireSession().userId`), then
 *    the impersonation-aware acting user (read-only "View as"); never a
 *    client value.
 *  - the campaign must exist AND be a brand campaign (404 otherwise — same
 *    pattern as the program-leaderboard route).
 *  - the caller must be a member of the brand campaign: the campaign-row
 *    owner, the brand itself, or a BrandMembership holder for the campaign's
 *    brand. Anyone else gets 403 — a creator can never pull feedback for a
 *    campaign they are not on.
 *  - IMPERSONATION SCOPE: a leader "viewing as" a creator may only read
 *    campaigns THEIR OWN org controls (403 otherwise).
 *
 * PRIVACY (security-critical):
 *  - MONEY-FREE: no money column is read or returned for anyone.
 *  - No creator EMAIL — only the display name.
 *  - No approval-status internals beyond the feedback itself (no decidedBy,
 *    no record/channel state, no post status).
 */
import { NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { resolveActingUserId } from "@/lib/community/acting-user";
import { sessionControlsCampaign } from "@/lib/community/session-scope";
import { prisma } from "@/lib/prisma";
import { getPublicUrl } from "@/lib/storage";
import { isBrandSponsoredCampaign } from "@/lib/posts/warmup-gate";
import type {
  CampaignFeedbackItem,
  CampaignFeedbackResponse,
} from "@/lib/campaigns/feedback/types";

interface RouteContext {
  params: Promise<{ id: string }>;
}

/** Latest-N cap for the feed (spec: a sensible cap, latest ~20). */
const FEEDBACK_FEED_LIMIT = 20;

/** Caption snippet length for the feed cards. */
const CAPTION_SNIPPET_MAX = 200;

function captionSnippet(description: string | null): string {
  const trimmed = (description ?? "").trim();
  if (trimmed.length <= CAPTION_SNIPPET_MAX) return trimmed;
  return `${trimmed.slice(0, CAPTION_SNIPPET_MAX - 1)}…`;
}

export async function GET(
  _req: Request,
  { params }: RouteContext,
): Promise<NextResponse> {
  // 1. Authenticate — caller identity comes from the SESSION, never the client.
  const { userId: sessionUserId, error } = await requireSession();
  if (error || !sessionUserId) {
    return error ?? NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  // A brand/community leader "viewing as" a creator must see the feed THAT
  // creator sees — GET reads act as the validated impersonated creator
  // (mutations are blocked by middleware); otherwise the session user.
  const acting = await resolveActingUserId(sessionUserId);
  const userId = acting.actingUserId ?? sessionUserId;

  const { id: campaignId } = await params;

  // 2. The campaign must exist and be brand-sponsored (404 — same pattern as
  //    the program-leaderboard route; own campaigns have no shared feedback).
  const campaign = await prisma.campaign.findUnique({
    where: { id: campaignId },
    select: {
      id: true,
      userId: true,
      brandId: true,
      // masterCampaignId feeds the canonical session-scope guard (standalone-
      // master replica handling); brandId is required non-null just below anyway.
      masterCampaignId: true,
      // orgType feeds isBrandSponsoredCampaign so the feed heading distinguishes
      // a genuine brand-sponsored campaign from an Ultra community campaign.
      brand: { select: { orgType: true } },
    },
  });
  if (!campaign || !campaign.brandId) {
    return NextResponse.json(
      { error: "UGC Deal not found or not a brand UGC deal" },
      { status: 404 },
    );
  }
  const brandId = campaign.brandId;
  const isBrandSponsored = isBrandSponsoredCampaign(campaign);

  // Impersonation scope (TENANT-BOUND) — evaluated IMMEDIATELY after existence /
  // brand-campaign validation and BEFORE the membership check, so a foreign
  // existing campaign is indistinguishable from a missing one: BOTH 404,
  // regardless of whether the impersonated creator is a member. A leader "viewing
  // as" a creator may only read feeds for campaigns the org the "View as" session
  // is BOUND to (`scopeOrgId`) controls — never another brand's campaign the
  // shared creator happens to also be on, and never every org the impersonator
  // manages. The canonical session-scope guard (brand tenant, else
  // standalone-master owner) fails closed. If this ran AFTER the 403 membership
  // check, a non-member foreign campaign would 403 while a nonexistent id 404s —
  // an existence oracle (P1-GATE2 F6 / codex F1). No-op when not impersonating.
  if (
    acting.impersonating &&
    !(await sessionControlsCampaign(acting.scopeOrgId!, campaign))
  ) {
    return NextResponse.json(
      { error: "UGC Deal not found or not a brand UGC deal" },
      { status: 404 },
    );
  }

  // 3. AUTHZ — member of THIS brand campaign only: campaign-row owner, the
  //    brand itself, or a BrandMembership holder. Checked server-side from the
  //    (acting) userId — a non-member can never read this feed (no IDOR).
  const isOwner = campaign.userId === userId;
  const isBrand = brandId === userId;
  let isMember = isOwner || isBrand;
  if (!isMember) {
    const membership = await prisma.brandMembership.findUnique({
      where: { brandId_creatorId: { brandId, creatorId: userId } },
      select: { id: true },
    });
    isMember = membership != null;
  }
  if (!isMember) {
    return NextResponse.json(
      { error: "You are not a member of this UGC deal" },
      { status: 403 },
    );
  }

  // 4. The program's campaign rows — every creator copy of this brand
  //    campaign (same scope as the program-leaderboard).
  const programCampaigns = await prisma.campaign.findMany({
    where: { brandId },
    select: { id: true },
  });
  const programCampaignIds = programCampaigns.map((c) => c.id);
  if (programCampaignIds.length === 0) {
    const empty: CampaignFeedbackResponse = { items: [], isBrandSponsored };
    return NextResponse.json(empty);
  }

  // 5. The latest reasoned rejection feedback across the program. ONLY posts
  //    with a non-null rejectionReason (a reasonless reject never appears).
  //    Money-free select: no payment column, no email.
  const posts = await prisma.scheduledPost.findMany({
    where: {
      campaignId: { in: programCampaignIds },
      rejectionReason: { not: null },
    },
    // updatedAt is only a FETCH proxy (every decision write touches it and
    // decidedAt <= updatedAt always) — fetch a buffer, then sort and cap by
    // the SAME effective decided-time the cards display, so a later edit to
    // an old rejected row can never float stale feedback above newer ones.
    orderBy: { updatedAt: "desc" },
    take: FEEDBACK_FEED_LIMIT * 3,
    select: {
      id: true,
      description: true,
      rejectionReason: true,
      updatedAt: true,
      user: { select: { name: true } },
      video: { select: { thumbnailPath: true } },
      targets: {
        // REASSIGNMENT ESCAPE (codex FINAL sweep): a target's connectedAccount
        // can be reassigned to another org's campaign after publish, and this
        // feed serializes that account's CURRENT platform into the `platforms`
        // chip set. Constrain the target's account to one still assigned to this
        // program (`programCampaignIds`, already the validated brand-program
        // scope) so a reassigned account's platform never surfaces. Applied for
        // every viewer (the whole feed is program-scoped already).
        where: { connectedAccount: { campaignId: { in: programCampaignIds } } },
        select: { connectedAccount: { select: { platform: true } } },
      },
      // The decided-when of the rejection itself, where a record captured it
      // (a pure on-site reject with no messaging integration has none — those
      // fall back to the row's updatedAt). Status internals are NOT returned.
      approvalRecords: {
        where: { status: "REJECTED" },
        orderBy: { decidedAt: "desc" },
        take: 1,
        select: { decidedAt: true },
      },
    },
  });

  const items: CampaignFeedbackItem[] = posts.map((post) => {
    const platforms = [
      ...new Set(
        post.targets
          .map((t) => t.connectedAccount?.platform)
          .filter((p) => p != null)
          .map((p) => String(p)),
      ),
    ];
    let thumbnailUrl: string | null = null;
    if (post.video?.thumbnailPath) {
      try {
        thumbnailUrl = getPublicUrl(post.video.thumbnailPath);
      } catch {
        thumbnailUrl = null;
      }
    }
    const decidedAt =
      post.approvalRecords[0]?.decidedAt ?? post.updatedAt;
    return {
      postId: post.id,
      caption: captionSnippet(post.description),
      platforms,
      thumbnailUrl,
      reason: post.rejectionReason ?? "",
      creatorName: post.user?.name ?? null,
      decidedAt: decidedAt.toISOString(),
    };
  });

  // Sort + cap by the displayed timestamp (see fetch-proxy note above).
  items.sort((a, b) => b.decidedAt.localeCompare(a.decidedAt));
  const response: CampaignFeedbackResponse = {
    items: items.slice(0, FEEDBACK_FEED_LIMIT),
    isBrandSponsored,
  };
  return NextResponse.json(response);
}
