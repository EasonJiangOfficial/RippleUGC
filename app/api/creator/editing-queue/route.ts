/**
 * GET /api/creator/editing-queue — everything this creator has out at an editor,
 * and everything the editor has sent back that still needs a decision.
 *
 * ⚠️ READ-ONLY, AND IT OWNS NO STATE. There is no second editing data model
 * behind this route. Every row is a `ScheduledPost` read once, split by the two
 * predicates in `lib/posts/editor-hold.ts` — the SAME functions the publish path
 * uses to decide whether a row is held. That is deliberate: if this page and the
 * publish worker could disagree about "is this held", the page would be lying.
 * `isOutAtEditor` / `hasUnacceptedEdit` are imported, never restated.
 *
 * The accept / reject actions do NOT live here. They are the ordinary
 * `PATCH /api/posts/[id]` (`{ videoId }` to accept, `{ editedVideoId: null }` to
 * keep the original) that `components/posts/EditorDeliveryCard.tsx` already
 * sends, so this page and the planner slideout drive the exact same code path.
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { resolveActingUserId } from "@/lib/community/acting-user";
import { isCreatorCapable } from "@/lib/creator/capability";
import { resolveSendClipsAccess } from "@/lib/editor/editing-access";
import { canSeeAutoEditingUi } from "@/lib/editor/send-clips-copy";
import {
  EDITOR_HOLD_PHASE,
  hasUnacceptedEdit,
  isOutAtEditor,
} from "@/lib/posts/editor-hold";
import { getPublicUrlSafe } from "@/lib/media/safe-url";

/** A cap, not a page. A creator with 200 rows out at an editor has a different
 *  problem than pagination solves, and the queue stays one honest fetch. */
const MAX_ROWS = 200;

export interface EditingQueueRow {
  readonly id: string;
  readonly description: string;
  readonly scheduledAt: string;
  readonly campaignName: string | null;
  readonly editorName: string | null;
  /** "IN_PROGRESS" once the editor started; the block reads it as "started". */
  readonly editorState: string;
  readonly editStartedAt: string | null;
  readonly editorDeliveredAt: string | null;
  readonly videoId: string | null;
  readonly editedVideo: { id: string; filename: string } | null;
  readonly editedVideoUrl: string | null;
}

export async function GET() {
  // The ACTING creator, not the session user — the SAME read-swap
  // `/api/creator/onboarding-roadmap` uses, and the same one the page guard
  // (app/editing/require-assigned-editor.ts) uses. Off-impersonation the two
  // are byte-identical. Under a live read-only "View as" a leader would
  // otherwise be shown their OWN (empty) queue on a creator's page, which is a
  // lie about whether that creator has anything waiting. Read-only by
  // construction: the middleware 403s every non-GET while view-as is live, and
  // the accept/reject controls hide themselves in that mode.
  // Classified `scoped-by-relation` in impersonation-route-classes.ts.
  const { actingUserId, error } = await resolveActingUserId();
  if (error) return error;
  const userId = actingUserId;

  const user = await prisma.user.findUnique({
    where: { id: userId! },
    select: { role: true, isCreatorEnabled: true, autoEditingEnabled: true },
  });
  if (!user) {
    return NextResponse.json({ error: "User not found" }, { status: 404 });
  }
  if (!isCreatorCapable(user)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const access = await resolveSendClipsAccess(userId!);
  // The SAME visibility rule the planner's hand-off control obeys. A creator
  // with no assigned editor gets `visible: false` and an empty queue rather
  // than a 403 — the nav row and the page both read this one flag, so they
  // can never disagree about whether this surface exists for them.
  const visible = canSeeAutoEditingUi(
    access.hasAssignedEditor,
    user.autoEditingEnabled !== false,
  );

  // Prefilter is a strict SUPERSET of the two hold predicates: reason 1 is
  // `creativePhase === EDITING`, reason 2 always needs a non-null
  // `editedVideoId`. The predicates below do the real deciding.
  const posts = await prisma.scheduledPost.findMany({
    where: {
      userId: userId!,
      OR: [
        { creativePhase: EDITOR_HOLD_PHASE },
        { editedVideoId: { not: null } },
      ],
    },
    orderBy: { scheduledAt: "asc" },
    take: MAX_ROWS,
    select: {
      id: true,
      description: true,
      scheduledAt: true,
      creativePhase: true,
      videoId: true,
      editedVideoId: true,
      editorState: true,
      editStartedAt: true,
      editorDeliveredAt: true,
      editedByUserId: true,
      campaign: { select: { name: true } },
      editedVideo: { select: { id: true, filename: true, storagePath: true } },
    },
  });

  // Who actually has it. `editedByUserId` is the editor who picked the row up;
  // when nobody has started it yet, the creator's assigned editor is the honest
  // answer. One batched lookup, never a query per row.
  const editorIds = [
    ...new Set(posts.map((p) => p.editedByUserId).filter((id): id is string => !!id)),
  ];
  const editorNames = new Map(
    editorIds.length === 0
      ? []
      : (
          await prisma.user.findMany({
            where: { id: { in: editorIds } },
            select: { id: true, name: true },
          })
        ).map((u) => [u.id, u.name?.trim() || null] as const),
  );

  const toRow = (p: (typeof posts)[number]): EditingQueueRow => ({
    id: p.id,
    description: p.description,
    scheduledAt: p.scheduledAt.toISOString(),
    campaignName: p.campaign?.name ?? null,
    editorName:
      (p.editedByUserId ? editorNames.get(p.editedByUserId) : null) ??
      access.editorName,
    editorState: p.editorState,
    editStartedAt: p.editStartedAt?.toISOString() ?? null,
    editorDeliveredAt: p.editorDeliveredAt?.toISOString() ?? null,
    videoId: p.videoId,
    editedVideo: p.editedVideo
      ? { id: p.editedVideo.id, filename: p.editedVideo.filename }
      : null,
    editedVideoUrl: getPublicUrlSafe(p.editedVideo?.storagePath),
  });

  // A delivered-but-unaccepted row is the URGENT one — it is HELD and will not
  // publish until the creator picks. It goes in `deliveries` even if the phase
  // still reads EDITING, so it can never be filed as "just waiting".
  const deliveries = posts.filter(hasUnacceptedEdit).map(toRow);
  const inFlight = posts
    .filter((p) => isOutAtEditor(p) && !hasUnacceptedEdit(p))
    .map(toRow);

  return NextResponse.json({
    visible,
    editorName: access.editorName,
    inFlight,
    deliveries,
  });
}
