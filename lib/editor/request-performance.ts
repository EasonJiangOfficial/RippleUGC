/**
 * lib/editor/request-performance.ts — Q17: "for the posts delivered it
 * should allow the editor to click on it and see the performance if the
 * post was posted" (owner, verbatim).
 *
 * ═══ WHO MAY ASK ═══════════════════════════════════════════════════════════
 * The SAME predicate that already governs downloading a request's ingredients
 * — `decideEditRequestAssetAccess` (lib/editor/asset-access.ts) — reused
 * rather than a second access rule invented beside it: CREATOR, STAFF, or the
 * CLAIM HOLDER while their claim is CLAIMED-or-DELIVERED. Every denial is a
 * 404 for the same reason that module documents: a 403 would confirm the id
 * exists and turn this into an enumeration oracle.
 *
 * ═══ FINDING THE POST WITHOUT A SCHEMA CHANGE ═══════════════════════════════
 * `EditRequest.scheduledPostId` is non-null ONLY when the New-video composer's
 * Plan path raised the request — the link runs the OPPOSITE way for the far
 * more common /editing flow (Q12.5), which leaves that column NULL forever,
 * even after the creator later adds the delivery to their planner (see
 * `addDeliveredEditToPlanner`'s docblock in lib/editor/creator-requests.ts).
 *
 * So this does not trust that column alone. It mirrors the EXACT lookup
 * `addDeliveredEditToPlanner` uses for its own idempotency: the delivered
 * object became a `Video` row, exactly once, keyed on the `@unique`
 * `storagePath` (== `EditRequest.deliveredAssetPath`); the first
 * `ScheduledPost` built from that `Video`, if any, is the post this delivery
 * became part of. That is reachable data, not a guess — `scheduledPostId` is
 * tried FIRST (cheaper, and correct for the composer-raised case), and the
 * `Video.storagePath` join is the fallback that covers everyone else.
 *
 * ═══ THREE STATES — SEE `EditorRequestPerformanceDto` ══════════════════════
 * NO_POST (nothing to key on, or the resolved post no longer exists) vs.
 * NOT_POSTED (a post exists but has no live `PlatformPost` yet) vs. LIVE
 * (published — real view-history series, the same shape GET
 * /api/posts/[id]/view-history already returns and `ViewsOverTimeChart`
 * already renders). Never a zero-valued chart standing in for "not posted".
 *
 * ═══ MONEY-FREE ═════════════════════════════════════════════════════════════
 * The only fields read off `PlatformPost`/`PostViewSnapshot` are platform,
 * username, view counts and timestamps — the same whitelist the reused
 * view-history route already uses. No pay, earnings, credits or rate field is
 * selected, so there is nothing to strip and nothing to leak.
 */
import { prisma } from "@/lib/prisma";
import {
  decideEditRequestAssetAccess,
  type EditRequestAssetViewerRole,
} from "@/lib/editor/asset-access";
import type { ViewHistorySeriesInput } from "@/components/posts/ViewsOverTimeChart";

export type EditRequestPerformanceResult =
  | { ok: false; status: 404 }
  | { ok: true; as: EditRequestAssetViewerRole; state: "NO_POST" }
  | { ok: true; as: EditRequestAssetViewerRole; state: "NOT_POSTED" }
  | {
      ok: true;
      as: EditRequestAssetViewerRole;
      state: "LIVE";
      series: ViewHistorySeriesInput[];
    };

async function resolveScheduledPost(request: {
  creatorUserId: string | null;
  scheduledPostId: string | null;
  deliveredAssetPath: string | null;
}): Promise<{ id: string } | null> {
  // A detached request (creator deleted, `onDelete: SetNull`) owns no planner
  // row to resolve: both lookups below are scoped to `userId`, and the deleted
  // creator's ScheduledPosts cascaded away with them. The caller renders this
  // as NO_POST, which is exactly right — there is no performance to report.
  // Reachable: an editor or staff member can still open a DELIVERED job whose
  // creator has since left.
  if (!request.creatorUserId) return null;
  // Composer-raised: the request already names its planner row.
  if (request.scheduledPostId) {
    const post = await prisma.scheduledPost.findFirst({
      where: { id: request.scheduledPostId, userId: request.creatorUserId },
      select: { id: true },
    });
    if (post) return post;
  }
  // /editing-raised (the common case): join through the delivered Video —
  // the same lookup `addDeliveredEditToPlanner` uses for its own idempotency.
  if (!request.deliveredAssetPath) return null;
  const video = await prisma.video.findUnique({
    where: { storagePath: request.deliveredAssetPath },
    select: { id: true },
  });
  if (!video) return null;
  return prisma.scheduledPost.findFirst({
    where: { userId: request.creatorUserId, videoId: video.id },
    orderBy: { createdAt: "asc" },
    select: { id: true },
  });
}

export async function getEditRequestPerformance(args: {
  editRequestId: string;
  viewerUserId: string;
  isStaff: boolean;
}): Promise<EditRequestPerformanceResult> {
  const request = await prisma.editRequest.findUnique({
    where: { id: args.editRequestId },
    select: {
      creatorUserId: true,
      editorUserId: true,
      status: true,
      scheduledPostId: true,
      deliveredAssetPath: true,
    },
  });

  const decision = decideEditRequestAssetAccess({
    viewerUserId: args.viewerUserId,
    request: request
      ? {
          creatorUserId: request.creatorUserId,
          editorUserId: request.editorUserId,
          status: request.status,
        }
      : null,
    isStaff: args.isStaff,
  });
  if (!decision.allowed) return { ok: false, status: 404 };

  // Guaranteed non-null: `decision.allowed` only comes back true when
  // `request` above was non-null (see `decideEditRequestAssetAccess`'s
  // NOT_FOUND branch).
  const found = request!;

  if (!found.scheduledPostId && !found.deliveredAssetPath) {
    return { ok: true, as: decision.as, state: "NO_POST" };
  }

  const scheduledPost = await resolveScheduledPost(found);
  if (!scheduledPost) {
    return { ok: true, as: decision.as, state: "NO_POST" };
  }

  const targets = await prisma.postTarget.findMany({
    where: { scheduledPostId: scheduledPost.id, platformPostId: { not: null } },
    select: { connectedAccountId: true, platformPostId: true },
  });
  if (targets.length === 0) {
    return { ok: true, as: decision.as, state: "NOT_POSTED" };
  }

  const platformPosts = await prisma.platformPost.findMany({
    where: {
      OR: targets.map((t) => ({
        connectedAccountId: t.connectedAccountId,
        platformPostId: t.platformPostId as string,
      })),
    },
    select: {
      id: true,
      platform: true,
      connectedAccount: { select: { username: true } },
    },
  });
  if (platformPosts.length === 0) {
    return { ok: true, as: decision.as, state: "NOT_POSTED" };
  }

  const snapshots = await prisma.postViewSnapshot.findMany({
    where: { platformPostId: { in: platformPosts.map((p) => p.id) } },
    orderBy: { capturedAt: "asc" },
    select: { platformPostId: true, views: true, capturedAt: true },
  });
  const pointsByPost = new Map<
    string,
    { capturedAt: string; views: number }[]
  >();
  for (const s of snapshots) {
    const list = pointsByPost.get(s.platformPostId) ?? [];
    list.push({ capturedAt: s.capturedAt.toISOString(), views: s.views });
    pointsByPost.set(s.platformPostId, list);
  }

  const series: ViewHistorySeriesInput[] = platformPosts.map((p) => ({
    id: p.id,
    platform: p.platform,
    username: p.connectedAccount.username,
    points: pointsByPost.get(p.id) ?? [],
  }));

  return { ok: true, as: decision.as, state: "LIVE", series };
}
