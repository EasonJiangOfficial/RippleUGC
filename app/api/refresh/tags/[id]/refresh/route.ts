/**
 * POST /api/refresh/tags/[id]/refresh — enqueue scrape for all targets with a tag
 */
import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";
import { requireSoftwareFeatureUser } from "@/lib/plan";
import { prisma } from "@/lib/prisma";
import { enqueueTagRefresh } from "@/lib/refresh/enqueue-tag-refresh";
import { routeHandler } from "@/lib/api/json-boundary";

type Params = { params: Promise<{ id: string }> };

async function postHandler(_req: NextRequest, { params }: Params) {
  // Admin-only — the user-side tag UI was removed; see tags/route.ts (FIX 5).
  const { error: adminError } = await requireAdmin("page:refresh-tags");
  if (adminError) return adminError;

  const { userId, error } = await requireSoftwareFeatureUser();
  if (error) return error;

  const { id: tagId } = await params;
  const tag = await prisma.refreshTag.findFirst({
    where: { id: tagId, userId: userId! },
    select: { id: true, name: true },
  });
  if (!tag) {
    return NextResponse.json({ error: "Tag not found" }, { status: 404 });
  }

  const result = await enqueueTagRefresh(tagId);

  if (result.queued === 0) {
    return NextResponse.json({
      message: "No creators tagged for refresh",
      queued: 0,
      totalTagged: 0,
      capped: false,
      creators: [],
    });
  }

  console.log(
    `[Refresh Tag] Tag ${tagId} (${tag.name}): queued ${result.queued}/${result.totalTagged} creators`,
  );

  return NextResponse.json({
    message: result.capped
      ? `Queued ${result.queued} of ${result.totalTagged} tagged creator(s). They'll process in the background.`
      : `Queued ${result.queued} creator(s) for refresh. They'll process in the background.`,
    ...result,
  });
}

export const POST = routeHandler("refresh/tags/[id]/refresh POST", postHandler);
