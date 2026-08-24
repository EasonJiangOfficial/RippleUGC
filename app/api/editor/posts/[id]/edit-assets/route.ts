/**
 * GET /api/editor/posts/[id]/edit-assets — EVERY file the creator handed over
 * for this post, each with a working download link.
 *
 * This is the other half of the multi-file hand-off. Without it the creator can
 * attach eight clips and the editor still only ever sees one video, which is
 * the gap this whole change exists to close.
 *
 * ── SCOPING, and the PR #777 lesson ───────────────────────────────────────
 * The fence is `requireEditor().creatorUserIds` — the per-seat double-scoped
 * set of creators actually assigned to THIS editor in an org they hold a seat
 * in AND are still a member of. It is NEVER a seat flag on its own: "is an
 * editor" is not "is THIS creator's editor", and treating the two as the same
 * thing is how an editor reaches another org's footage.
 *
 * A post whose creator is outside that set is a 403, and a post that does not
 * exist is a 404 — checked in that order so the two stay distinguishable to us
 * and opaque to a prober (both are refusals with no body detail).
 *
 * ── DOWNLOAD LINKS ────────────────────────────────────────────────────────
 * Short-lived presigned GET URLs (`createSignedDownloadUrl`), minted per
 * request, never stored and never public. An editor who loses their assignment
 * stops getting new links on their next load; the outstanding one expires on
 * its own.
 *
 * Only CONFIRMED assets (`uploadedAt` non-null) are listed. A half-finished
 * drag on the creator's side must never reach an editor as a download that
 * 404s.
 *
 * MONEY-FREE and METRIC-FREE: filenames, types, sizes and links. Nothing about
 * pay, earnings, or any view/like/comment counter is read or written here.
 */
import { NextResponse } from "next/server";
import { requireEditor } from "@/lib/editor/auth";
import { prisma } from "@/lib/prisma";
import { createSignedDownloadUrl } from "@/lib/storage";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

type Params = { params: Promise<{ id: string }> };

/** Ten minutes: long enough to start every download on the page, short enough
 *  that a copied link is not a lasting capability. */
const DOWNLOAD_URL_TTL_SEC = 600;

export interface EditorEditAssetView {
  id: string;
  kind: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
  /** Presigned GET, expires in DOWNLOAD_URL_TTL_SEC. */
  downloadUrl: string | null;
}

async function getHandler(_req: unknown, { params }: Params) {
  const { creatorUserIds, error } = await requireEditor();
  if (error) return error;

  const { id } = await params;

  const post = await prisma.scheduledPost.findUnique({
    where: { id },
    select: { id: true, userId: true },
  });
  if (!post) return NextResponse.json({ error: "Not found" }, { status: 404 });

  // ⚠️ The assignment set, not a role flag. See the docblock.
  if (!creatorUserIds.includes(post.userId)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const rows = await prisma.postEditAsset.findMany({
    where: { scheduledPostId: id, uploadedAt: { not: null } },
    select: {
      id: true,
      kind: true,
      filename: true,
      contentType: true,
      sizeBytes: true,
      storagePath: true,
    },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
  });

  const assets: EditorEditAssetView[] = await Promise.all(
    rows.map(async ({ storagePath, ...rest }) => ({
      ...rest,
      // One bad key must not blank the whole list — the editor should still see
      // the other seven clips and know which one is broken.
      downloadUrl: await createSignedDownloadUrl(
        storagePath,
        DOWNLOAD_URL_TTL_SEC,
      ).catch(() => null),
    })),
  );

  return NextResponse.json({ assets });
}

export const GET = withJsonErrorBoundary(
  "editor/posts/[id]/edit-assets GET",
  getHandler,
);
