import { postEditorContacts } from "@/lib/editor/post-editor-contact";
import type { AssignedEditorContact } from "@/lib/editor/editor-contact-types";
/**
 * GET /api/creator/editing-queue — everything this creator has out at an editor,
 * and everything the editor has sent back that still needs a decision.
 *
 * ⚠️ READ-ONLY, AND IT OWNS NO STATE. There is no second editing data model
 * behind this route. Every row is a `ScheduledPost` read once, and its state comes
 * from `resolveEditingState` — the SAME pure function the page renders from, so
 * a row cannot be filed here under one name and drawn under another. Its two
 * live branches are `isOutAtEditor`'s and `hasUnacceptedEdit`'s conditions
 * (lib/posts/editor-hold.ts); the test beside this file pins them against those
 * REAL predicates, so if the publish path's idea of "held" ever moves and this
 * one does not, the suite fails rather than the page quietly lying.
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
import { resolveEditingPageAccess } from "@/lib/editor/editing-page-access";
import {
  OUT_AT_EDITOR_WHERE,
  EDIT_REQUEST_OPEN_STATUSES,
  OPEN_PAID_EDIT_REQUEST_WHERE,
} from "@/lib/posts/editor-hold";
import {
  resolveEditingState,
  type CreatorEditingState,
} from "@/components/creator-editing/editing-queue-format";
import { getPublicUrlSafe } from "@/lib/media/safe-url";
import {
  VIEWER_POST_SELECT,
  projectViewerPost,
  type ProjectableScheduledPost,
} from "@/lib/planner/viewer-projection";
import type { ViewerPlannerPost } from "@/lib/planner/viewer-post";

/** A cap, not a page. A creator with 200 rows out at an editor has a different
 *  problem than pagination solves, and the queue stays one honest fetch. */
const MAX_ROWS = 200;

export interface EditingQueueRow {
  readonly editorContact?: AssignedEditorContact | null;
  readonly id: string;
  readonly description: string;
  readonly scheduledAt: string;
  readonly campaignName: string | null;
  readonly editorName: string | null;
  /** "IN_PROGRESS" once the editor started; the block reads it as "started". */
  readonly editorState: string;
  /** Server-authoritative capability: pool CLAIMED and named started work are false. */
  readonly withdrawable: boolean;
  /** How many times the creator has sent the cut back. 0 on a first pass. */
  readonly editRevisionCount: number;
  /** Clips/images/sounds attached for the editor (PostEditAsset rows). */
  readonly editAssetCount: number;
  /**
   * The ONE state vocabulary, derived by
   * `resolveEditingState` — the same pure function the page renders from, so a
   * row can never be filed here under one name and drawn under another.
   */
  readonly state: CreatorEditingState;
  readonly editStartedAt: string | null;
  readonly editorDeliveredAt: string | null;
  readonly videoId: string | null;
  readonly referenceVideoId: string | null;
  /**
   * `ScheduledPost.status`. The row block feeds it to
   * `SendClipsToEditorButton`, which refuses to offer a hand-off on a post
   * that can no longer publish anything new (lib/posts/editor-hold.ts). This
   * page can list such a row: the prefilter matches on staged edit assets, so
   * clips a creator dropped on a post that later published are still here.
   */
  readonly status: string;
  readonly editedVideo: { id: string; filename: string } | null;
  readonly editedVideoUrl: string | null;
  /**
   * ── THE JOBS-LIST FIELDS ────────────────────────────────────────────────
   * Everything `lib/editing/jobs-list.ts` needs and nothing more. All of it
   * comes off columns that already existed; this route grew no write path and
   * the schema grew no column.
   */
  /** Campaign logo, so the row can carry the brand avatar the mock shows. */
  readonly campaignLogo: string | null;
  /** PostEditAsset rows of kind VIDEO. */
  readonly clipCount: number;
  /** PostEditAsset rows of kind IMAGE or AUDIO. */
  readonly refCount: number;
  /** `editClaimDueAt` / `editDeliveryDueAt` (lib/editor/deadlines.ts). NULL on
   *  every row predating those clocks, which is why the list prints a neutral
   *  "waiting" line rather than a lateness nothing measured. */
  readonly editClaimDueAt: string | null;
  readonly editDeliveryDueAt: string | null;
  /** An OPEN `EditBreak` on this post. The mock's "clock paused". */
  readonly paused: boolean;
  /**
   * The post in the money-free read-only planner projection, so clicking the
   * card opens `ReadOnlyPostDetail` (caption, script, the video and the
   * REFERENCE VIDEO) without a second round trip for a row just read.
   *
   * The SAME projection the editor's board uses, so the two surfaces cannot
   * show one post two different ways, and money-safe by construction: it
   * selects no hashtag, no PostTarget and no pay column.
   */
  readonly detail: ViewerPlannerPost;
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

  // TWO access reads, because they answer two different questions and merging
  // them is the defect this route was corrected for.
  //
  //   `resolveEditingPageAccess` — MAY THEY OPEN THIS PAGE. An assigned
  //       editor, a pool-eligible plan, or a job in flight (owner, 2026-08-27).
  //       `visible` drives BOTH the page guard and the sidebar row, which reads
  //       this exact field, so the row and the page cannot disagree.
  //
  //   `resolveSendClipsAccess` — MAY THEY HAND A POST OFF. Unchanged, and
  //       still narrow: it is what the hand-off route enforces, so reporting it
  //       separately is what lets the page offer the ask to an unassigned
  //       creator instead of a button the server would refuse.
  const [pageAccess, access] = await Promise.all([
    resolveEditingPageAccess(userId!),
    resolveSendClipsAccess(userId!),
  ]);
  const visible = pageAccess.visible && user.autoEditingEnabled !== false;

  // Prefilter is a strict SUPERSET of the two hold predicates: reason 1 is
  // a named job clock (OUT_AT_EDITOR_WHERE), reason 2 always needs a non-null
  // `editedVideoId`, plus the hard editor stamps that outlive both. The
  // predicates below do the real deciding.
  //
  // It stays a superset on purpose. `resolveEditingState` is what decides
  // whether a row is, or ever was, an editing job — including the narrowing
  // that keeps a plain posted video off this page (owner, 2026-08-20). Copying
  // that decision into the `where` would be the second vocabulary this route
  // was built not to have; the cap below is what keeps the read honest.
  const posts = await prisma.scheduledPost.findMany({
    where: {
      userId: userId!,
      OR: [
        OUT_AT_EDITOR_WHERE,
        { editedVideoId: { not: null } },
        // Clips staged on a post that has not been sent yet. Without this arm
        // the material a creator drops in on this page is invisible until they
        // press send, and a withdrawn post disappears off the page.
        { editAssets: { some: {} } },
        // The HARD editor signals, so a FINISHED job survives the creator
        // moving the post on. FINISH itself leaves EDITING (-> FEEDBACK) and
        // publishing leaves it again (-> POSTED), so without these three arms
        // every completed job fell out of the read and the Done tab was empty
        // on real data. `editorTouched` in editing-queue-format.ts is what
        // actually decides; these only make sure the rows are fetched.
        { editorState: { not: "NOT_STARTED" } },
        { editorDeliveredAt: { not: null } },
        { editRevisionCount: { gt: 0 } },
        // ⛳ A LIVE EditRequest ON THIS ROW — editing-intake-09.
        //
        // The pool rail writes no job marker to `ScheduledPost`: its intake
        // only moves the card to Editing (a label), and `batch-plan` rows carry
        // their material on `EditRequestAsset` rather than `PostEditAsset`.
        // Every arm above reads a post job column, so the five
        // rows a batch planned with `autoEdit` (20 credits) were not on this
        // page at all. This arm is what fetches them; `resolveEditingState`
        // below is what names them.
        //
        // `OPEN_PAID_EDIT_REQUEST_WHERE` is the SAME frozen predicate the
        // publish hold uses (lib/posts/editor-hold.ts) — reused rather than
        // respelled, so "the job is still out" cannot mean one thing to the
        // publish gate and another to the creator's board.
        OPEN_PAID_EDIT_REQUEST_WHERE,
      ],
    },
    // NEWEST first. It was `asc` when the read could only return live rows;
    // now that finished jobs stay in it, oldest-first would spend the cap on
    // last year's published posts and starve the work in flight.
    orderBy: { scheduledAt: "desc" },
    take: MAX_ROWS,
    select: {
      // The read-only detail projection. Listed FIRST so the explicit keys
      // below stay the authority on anything both name.
      ...VIEWER_POST_SELECT,
      id: true,
      description: true,
      scheduledAt: true,
      status: true,
      creativePhase: true,
      videoId: true,
      referenceVideoId: true,
      editedVideoId: true,
      editorState: true,
      editRevisionCount: true,
      editStartedAt: true,
      editorDeliveredAt: true,
      editedByUserId: true,
      campaign: {
        select: {
          // `logo` is this page's; the rest is VIEWER_POST_SELECT's, restated
          // because a nested select does not merge - the last one wins.
          id: true,
          name: true,
          logo: true,
          color: true,
          brandId: true,
          brand: { select: { id: true, brandName: true } },
        },
      },
      _count: { select: { editAssets: true } },
      // The KINDS, for the "N clips · N refs" line. `_count` above stays the
      // authority on how many assets there are, because `resolveEditingState`
      // reads that number and a second way of counting the same thing is how
      // two callers end up disagreeing.
      editAssets: { select: { kind: true } },
      editClaimDueAt: true,
      editDeliveryDueAt: true,
      // editing-intake-09. `take: 1` because the question is boolean — is a
      // paid job still out on this row — not "how many".
      plannedEditRequests: {
        select: { id: true, status: true },
      },
      // At most one break is OPEN per post (partial unique index). Taking one
      // row is the whole question: is this post paused right now.
      editBreaks: { where: { endedAt: null }, select: { id: true }, take: 1 },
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

  const editorContacts = await postEditorContacts(userId!, posts.map((post) => post.id));

  const toRow = (
    p: (typeof posts)[number],
    state: CreatorEditingState,
  ): EditingQueueRow => ({
    id: p.id,
    editorContact: editorContacts.get(p.id) ?? null,
    state,
    status: p.status,
    description: p.description,
    scheduledAt: p.scheduledAt.toISOString(),
    campaignName: p.campaign?.name ?? null,
    editorName:
      (p.editedByUserId ? editorNames.get(p.editedByUserId) : null) ??
      access.editorName,
    editorState: p.editorState,
    withdrawable:
      state === "AWAITING_EDITOR" &&
      !p.plannedEditRequests.some((request) => request.status === "CLAIMED"),
    editRevisionCount: p.editRevisionCount,
    editAssetCount: p._count.editAssets,
    editStartedAt: p.editStartedAt?.toISOString() ?? null,
    editorDeliveredAt: p.editorDeliveredAt?.toISOString() ?? null,
    videoId: p.videoId,
    referenceVideoId: p.referenceVideoId ?? null,
    editedVideo: p.editedVideo
      ? { id: p.editedVideo.id, filename: p.editedVideo.filename }
      : null,
    editedVideoUrl: getPublicUrlSafe(p.editedVideo?.storagePath),
    campaignLogo: p.campaign?.logo ?? null,
    clipCount: p.editAssets.filter((a) => a.kind === "VIDEO").length,
    refCount: p.editAssets.filter((a) => a.kind !== "VIDEO").length,
    editClaimDueAt: p.editClaimDueAt?.toISOString() ?? null,
    editDeliveryDueAt: p.editDeliveryDueAt?.toISOString() ?? null,
    paused: p.editBreaks.length > 0,
    detail: projectViewerPost(
      p as unknown as ProjectableScheduledPost,
      // The creator owns this footage, so the raw URL is theirs to have.
      true,
      // ...and the hand-off note is the one they wrote.
      { creatorView: true },
    ),
  });

  // ONE list, each row carrying its own state. The split into sections is the
  // page's job, not a second server vocabulary: `deliveries`/`inFlight` used to
  // be two arrays derived from two predicates here AND two headings there, and
  // an ACCEPTED cut fell between them and was silently dropped, so the creator
  // never saw the finished job on the page named after it.
  //
  // `resolveEditingState` restates nothing from lib/posts/editor-hold.ts that
  // matters: its DELIVERED branch is `hasUnacceptedEdit`'s exact condition and
  // its EDITING branch is `isOutAtEditor`'s, which the test at
  // __tests__/route.test.ts pins against the real hold predicates.
  const rows: EditingQueueRow[] = [];
  for (const p of posts) {
    const state = resolveEditingState({
      ...p,
      editAssetCount: p._count.editAssets,
      // editing-intake-09 — the one editing fact that is not a post column.
      hasLivePoolRequest: p.plannedEditRequests.some((r) => EDIT_REQUEST_OPEN_STATUSES.some((status) => status === r.status)),
    });
    if (state) rows.push(toRow(p, state));
  }

  return NextResponse.json({
    visible,
    editorName: access.editorName,
    // What the page needs to know to offer the ASK instead of the hand-off.
    hasAssignedEditor: access.hasAssignedEditor,
    // ⚠️ AND WHETHER RIPPLE'S POOL IS A DESTINATION (owner, 2026-08-27).
    // Without it the page would show "ask your org for an editor" to a Pro
    // creator who can already send work to Ripple's editors today.
    poolEligible: access.poolEligible,
    orgs: pageAccess.orgs,
    rows,
  });
}
