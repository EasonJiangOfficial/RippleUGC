/**
 * POST /api/admin/trending-formats/[id]/videos/[videoId]/refetch
 *
 * Re-queues a single example video for metadata fetching. Resets the row to
 * PENDING and enqueues a fetch-example-video job on the Railway worker.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";
import { refetchExampleVideo } from "@/lib/inspiration/trending-formats";

type Params = { params: Promise<{ id: string; videoId: string }> };

export async function POST(_req: NextRequest, { params }: Params) {
  const { error } = await requireAdmin("page:inspiration-content");
  if (error) return error;

  const { id, videoId } = await params;

  try {
    await refetchExampleVideo(id, videoId);
    return NextResponse.json({ ok: true });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Failed to refetch example video";
    if (message === "Example video not found") {
      return NextResponse.json({ error: message }, { status: 404 });
    }
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
