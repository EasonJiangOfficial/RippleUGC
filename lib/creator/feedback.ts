/**
 * Creator "Feedback Received" read model (redesign Phase 1).
 *
 * Aggregates the two existing server-side feedback signals that a creator
 * previously had NO in-app aggregate view of — the data already renders
 * per-post (components/posts/BrandFeedbackCard.tsx on app/posts/[id]) but
 * there was no list surface across every post (gap report §1 P0 line 3):
 *
 *   - REJECTIONS: `ScheduledPost.rejectionReason` — the single source of
 *     truth written atomically by every reject surface (Discord modal, Slack
 *     modal, on-site approval queue — "Auto Feedback"), plus the latest
 *     decided `ApprovalRecord` for who/when (mirrors the GET
 *     /api/posts/[id] projection at app/api/posts/[id]/route.ts:655-661).
 *   - REVISION REQUESTS: `PostRevisionEvent` rows with `source: "VA_BRAND"`
 *     (a VA recording the brand's NEEDS_CHANGES decision, see
 *     lib/va/brand-decision.ts:267) that carry a non-null `note`. The
 *     creator's OWN self-revision (`source: "CREATOR"`) never carries a note
 *     (app/api/posts/[id]/route.ts:1695) and is not "feedback" — excluded.
 *
 * IDOR: every query is scoped to `creatorUserId` at the database —
 * `where: { userId: creatorUserId }` for rejections, and the RELATIONAL
 * filter `where: { scheduledPost: { userId: creatorUserId } }` for revision
 * events (mirrors the IDOR-safe pattern in lib/editor/planner.ts). A post
 * owned by another creator can never appear in either query.
 *
 * MONEY-SAFETY: no pay/earnings/payout field is selected anywhere in this
 * module (mirrors lib/planner/viewer-post.ts's money-free projection).
 */
import { prisma } from "@/lib/prisma";
import {
  isBrandSponsoredCampaign,
  type BrandSponsoredCampaignInput,
} from "@/lib/posts/warmup-gate";

export type CreatorFeedbackType = "REJECTION" | "REVISION_REQUEST";

export interface CreatorFeedbackItem {
  /** Stable per-item key (`rejection:<postId>` | `revision:<eventId>`) — a
   *  post can appear at most once per type, but a rejected-then-resubmitted-
   *  then-rejected-again post only ever shows its LATEST rejection (the
   *  query has no history), so the postId-keyed id is safe/unique. */
  readonly id: string;
  readonly postId: string;
  readonly type: CreatorFeedbackType;
  readonly postDescription: string | null;
  readonly campaignId: string | null;
  readonly campaignName: string | null;
  /** Drives "Brand feedback" vs "Ripple team feedback" copy client-side,
   *  mirroring BrandFeedbackCard's `isBrandSponsored` prop exactly. */
  readonly isBrandSponsored: boolean;
  readonly message: string | null;
  readonly authorName: string | null;
  readonly createdAt: string;
}

type CampaignForSponsorCheck = BrandSponsoredCampaignInput | null;

const campaignSelect = {
  id: true,
  name: true,
  brandId: true,
  brand: { select: { orgType: true } },
} as const;

/**
 * Resolve every feedback item addressed to `creatorUserId`, newest first.
 * No feedback ⇒ empty array (the caller renders the empty state, never a
 * crash — Phase 1 TEST PLAN).
 */
export async function getCreatorFeedback(
  creatorUserId: string,
): Promise<CreatorFeedbackItem[]> {
  const [rejections, revisionEvents] = await Promise.all([
    prisma.scheduledPost.findMany({
      // IDOR boundary: scoped to the caller's OWN userId. Breaking this
      // predicate is the mutation-smoke target for the cross-tenant test.
      where: { userId: creatorUserId, status: "REJECTED" },
      select: {
        id: true,
        description: true,
        rejectionReason: true,
        updatedAt: true,
        campaign: { select: campaignSelect },
        // Latest decided record — feeds who/when, matching the post-detail
        // page's own projection (app/api/posts/[id]/route.ts:655-661).
        approvalRecords: {
          where: { status: { in: ["APPROVED", "REJECTED"] } },
          orderBy: { decidedAt: "desc" },
          take: 1,
          select: { status: true, decidedByName: true, decidedAt: true },
        },
      },
      orderBy: { updatedAt: "desc" },
    }),
    prisma.postRevisionEvent.findMany({
      where: {
        source: "VA_BRAND",
        note: { not: null },
        // IDOR boundary via the relation — a revision event on a post NOT
        // owned by this creator can never match.
        scheduledPost: { userId: creatorUserId },
      },
      select: {
        id: true,
        note: true,
        createdAt: true,
        scheduledPost: {
          select: {
            id: true,
            description: true,
            campaign: { select: campaignSelect },
          },
        },
      },
      orderBy: { createdAt: "desc" },
    }),
  ]);

  const rejectionItems: CreatorFeedbackItem[] = rejections.map((post) => {
    const latest = post.approvalRecords[0];
    // A stale APPROVED record from an earlier review cycle must not be
    // attributed to THIS rejection (mirrors BrandFeedbackCard's own guard).
    const rejectedDecision = latest && latest.status === "REJECTED" ? latest : null;
    return {
      id: `rejection:${post.id}`,
      postId: post.id,
      type: "REJECTION" as const,
      postDescription: post.description,
      campaignId: post.campaign?.id ?? null,
      campaignName: post.campaign?.name ?? null,
      isBrandSponsored: isBrandSponsoredCampaign(
        post.campaign as CampaignForSponsorCheck,
      ),
      message: post.rejectionReason,
      authorName: rejectedDecision?.decidedByName ?? null,
      createdAt: (rejectedDecision?.decidedAt ?? post.updatedAt).toISOString(),
    };
  });

  const revisionItems: CreatorFeedbackItem[] = revisionEvents.map((ev) => ({
    id: `revision:${ev.id}`,
    postId: ev.scheduledPost.id,
    type: "REVISION_REQUEST" as const,
    postDescription: ev.scheduledPost.description,
    campaignId: ev.scheduledPost.campaign?.id ?? null,
    campaignName: ev.scheduledPost.campaign?.name ?? null,
    isBrandSponsored: isBrandSponsoredCampaign(
      ev.scheduledPost.campaign as CampaignForSponsorCheck,
    ),
    message: ev.note,
    authorName: null,
    createdAt: ev.createdAt.toISOString(),
  }));

  return [...rejectionItems, ...revisionItems].sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
  );
}
