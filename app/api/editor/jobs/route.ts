import { OUT_AT_EDITOR_WHERE } from "@/lib/posts/editor-hold";
/**
 * GET /api/editor/jobs — the EDITOR's half of the editing jobs list.
 *
 * It answers the same question `/api/creator/editing-queue` answers, from the
 * other side of the handshake, and it returns the SAME `EditingJobRow` shape so
 * `components/editing/EditingJobsList.tsx` can draw both surfaces without a
 * second copy of itself.
 *
 * ⚠️ IT WIDENS NOTHING. Every row is bounded by `requireEditor`'s
 * `creatorUserIds` — the caller's OWN assignment scope, the identical bound
 * `/api/editor/videos` and `lib/editor/videos.ts` already use. On top of that,
 * a post OUTSIDE the live EDITING phase is only returned when THIS editor is
 * the one who worked it (`editedByUserId`), so finishing a job does not turn
 * one editor's history into another editor's reading material. There is no
 * org-wide read here, no head-editor branch, and nothing that could show a job
 * belonging to somebody else's assignment.
 *
 * ⚠️ IT OWNS NO STATE. The state comes from `resolveEditingState`, the SAME
 * pure function the creator route and both pages read, so the editor and the
 * creator can never be looking at one job under two different names.
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireEditor } from "@/lib/editor/auth";
import { resolveEditingState } from "@/components/creator-editing/editing-queue-format";
import type { EditingJobRow } from "@/lib/editing/jobs-list";
import {
  VIEWER_POST_SELECT,
  projectViewerPost,
  type ProjectableScheduledPost,
} from "@/lib/planner/viewer-projection";

/** Same cap and same reasoning as the creator route: one honest fetch. */
const MAX_ROWS = 200;

export async function GET() {
  const { userId, creatorUserIds, error } = await requireEditor();
  if (error) return error;
  if (!creatorUserIds || creatorUserIds.length === 0) {
    return NextResponse.json({ rows: [] });
  }

  const posts = await prisma.scheduledPost.findMany({
    where: {
      userId: { in: creatorUserIds },
      OR: [
        // In their queue right now. Exactly `lib/editor/videos.ts`'s filter.
        OUT_AT_EDITOR_WHERE,
        // Rounds THIS editor personally did, so a delivered or approved job
        // stays visible to the person who cut it and to nobody else.
        { editedByUserId: userId },
      ],
    },
    orderBy: { scheduledAt: "desc" },
    take: MAX_ROWS,
    select: {
      // The money-free read-only detail projection, so a click on the card can
      // open `ReadOnlyPostDetail` without a second round trip for a row this
      // query already read. The SAME projection the editor's board uses.
      ...VIEWER_POST_SELECT,
      id: true,
      description: true,
      scheduledAt: true,
      status: true,
      creativePhase: true,
      videoId: true,
      editedVideoId: true,
      editorState: true,
      editRevisionCount: true,
      editStartedAt: true,
      editorDeliveredAt: true,
      editClaimDueAt: true,
      editDeliveryDueAt: true,
      user: { select: { id: true, name: true, email: true, image: true } },
      _count: { select: { editAssets: true } },
      editAssets: { select: { kind: true } },
      editBreaks: { where: { endedAt: null }, select: { id: true }, take: 1 },
    },
  });

  const rows: EditingJobRow[] = [];
  for (const p of posts) {
    const state = resolveEditingState({
      ...p,
      editAssetCount: p._count.editAssets,
    });
    if (!state) continue;
    const headline = p.description?.trim();
    rows.push({
      id: p.id,
      state,
      // The CREATOR is the counterpart an editor recognises. Their avatar and
      // display name only, never an address book: this route selects no field
      // the editor's existing client list does not already carry.
      counterpartName: p.user.name?.trim() || p.user.email,
      // `User.image` is already an absolute avatar URL, the same field the
      // editor's client list renders. It is NOT a storage path, so it must not
      // go through `getPublicUrl`.
      counterpartImage: p.user.image,
      // The deal (brand) the job is for, as the creator's planner names it.
      // `campaign` is already selected by VIEWER_POST_SELECT.
      brandName: p.campaign?.name?.trim() || null,
      brandColor: p.campaign?.color ?? null,
      headline: !headline
        ? "Untitled post"
        : headline.length > 90
          ? `${headline.slice(0, 89)}…`
          : headline,
      clipCount: p.editAssets.filter((a) => a.kind === "VIDEO").length,
      refCount: p.editAssets.filter((a) => a.kind !== "VIDEO").length,
      submittedAt: p.editStartedAt?.toISOString() ?? p.scheduledAt.toISOString(),
      editStartedAt: p.editStartedAt?.toISOString() ?? null,
      editorDeliveredAt: p.editorDeliveredAt?.toISOString() ?? null,
      editClaimDueAt: p.editClaimDueAt?.toISOString() ?? null,
      editDeliveryDueAt: p.editDeliveryDueAt?.toISOString() ?? null,
      paused: p.editBreaks.length > 0,
      // The chevron still goes to the client's whole board. The CARD opens the
      // job's own detail, which is the thing the board does not show.
      href: `/editor/${p.user.id}`,
      // Editors download the raw file to cut it, so the video URL is theirs.
      // The hand-off note only on rows naming THIS (or the previewed) editor.
      detail: projectViewerPost(p as unknown as ProjectableScheduledPost, true, {
        editorUserId: userId,
      }),
    });
  }

  if (rows.length === 0) return NextResponse.json({ rows });

  // Same latest-note attachment the editor planner does
  // (lib/editor/planner.ts). Without it, /editor/jobs opens the job
  // slideout with no "Changes requested" line, so a revision looks like a
  // blank re-send.
  const events = await prisma.postRevisionEvent.findMany({
    where: { scheduledPostId: { in: rows.map((r) => r.id) } },
    orderBy: { createdAt: "asc" },
    select: { scheduledPostId: true, note: true },
  });
  if (events.length === 0) return NextResponse.json({ rows });

  const latestNoteByPost = new Map<string, string | null>();
  for (const ev of events) {
    latestNoteByPost.set(ev.scheduledPostId, ev.note);
  }

  return NextResponse.json({
    rows: rows.map((row) => {
      const note = latestNoteByPost.get(row.id);
      if (!note || !row.detail) return row;
      return {
        ...row,
        detail: { ...row.detail, latestRevisionNote: note },
      };
    }),
  });
}
