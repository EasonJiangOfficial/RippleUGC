/**
 * GET /api/posts/[id]/deliveries — every file the editor sent back on this
 * post, the creator's side of the multi-file round trip.
 *
 * Before this, a round delivered exactly one `Video` on
 * `ScheduledPost.editedVideoId` and the next round overwrote it. The primary
 * cut still lands there (the acceptance PATCH and `lib/posts/editor-hold.ts`
 * are unchanged by this route); this lists THE WHOLE ROUND, and every earlier
 * round with it, so a thumbnail, an alternate cut or a captions file has
 * somewhere to be seen and round 1 stays reachable after round 2 lands.
 *
 * ── uploadedAt: THE PHANTOM-FILE FILTER ───────────────────────────────────
 * Only CONFIRMED rows are listed, through the shared
 * `confirmedDeliveriesQuery` — NULL means the object never arrived in storage
 * and the download would 404. `PostEditAsset` documents the same trap on the
 * inbound side. The filter lives in `lib/editing/edit-deliveries.ts` so this
 * route and the editor's cannot drift on it.
 *
 * ── AUTHORIZATION ─────────────────────────────────────────────────────────
 * The post must belong to the CALLER. There is no editor branch here at all:
 * an editor reads their own deliveries through
 * `GET /api/editor/posts/[id]/deliveries`, fenced on
 * `requireEditor().creatorUserIds`. Two routes, two audiences.
 *
 * ⛔ NOT A PUBLISH GATE, and READ-ONLY. It writes nothing: not `videoId`, not
 * `editedVideoId`, not a phase, not a metric. Downloading a delivered file is
 * not accepting it — that is still the creator's single "Use this video" press.
 *
 * MONEY-FREE and METRIC-FREE.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { createSignedDownloadUrl } from "@/lib/storage";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";
import { confirmedDeliveriesQuery } from "@/lib/editing/edit-deliveries";

type Params = { params: Promise<{ id: string }> };

/** Ten minutes, the same figure the editor's asset listing uses. */
const DOWNLOAD_URL_TTL_SEC = 600;

export interface PostDeliveryView {
  id: string;
  /** The editing round this file came back on. 0 is the first cut. */
  revisionNumber: number;
  /** Set when the file is also a `Video` row, i.e. it can become the post's cut. */
  videoId: string | null;
  kind: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
  deliveredAt: string;
  /** Presigned GET, expires in DOWNLOAD_URL_TTL_SEC. */
  downloadUrl: string | null;
}

async function getHandler(_req: NextRequest, { params }: Params) {
  const { userId, error } = await requireSession();
  if (error) return error;
  const { id } = await params;

  // `null` for both "no such post" and "not yours" — a creator must not be
  // able to probe for other creators' post ids.
  const post = await prisma.scheduledPost.findFirst({
    where: { id, userId: userId! },
    select: { id: true },
  });
  if (!post) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const rows = await prisma.postEditDelivery.findMany({
    ...confirmedDeliveriesQuery(id),
    select: {
      id: true,
      revisionNumber: true,
      videoId: true,
      kind: true,
      filename: true,
      contentType: true,
      sizeBytes: true,
      storagePath: true,
      uploadedAt: true,
      createdAt: true,
    },
  });

  const deliveries: PostDeliveryView[] = await Promise.all(
    rows.map(async ({ storagePath, uploadedAt, createdAt, ...rest }) => ({
      ...rest,
      deliveredAt: (uploadedAt ?? createdAt).toISOString(),
      // One bad key must not blank the whole list — the creator should still
      // see the other files and know which one is broken.
      downloadUrl: await createSignedDownloadUrl(
        storagePath,
        DOWNLOAD_URL_TTL_SEC,
      ).catch(() => null),
    })),
  );

  return NextResponse.json({ deliveries });
}

export const GET = withJsonErrorBoundary(
  "posts/[id]/deliveries GET",
  getHandler,
);
