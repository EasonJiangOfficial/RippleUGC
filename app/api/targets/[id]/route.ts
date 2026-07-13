/**
 * PATCH /api/targets/[id] — update viewCount on a PostTarget
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { withJsonErrorBoundary, parseJsonBody } from "@/lib/api/json-boundary";

const patchSchema = z.object({
  viewCount: z.number().int().nonnegative(),
});

type Params = { params: Promise<{ id: string }> };

async function patchHandler(req: NextRequest, { params }: Params) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { id } = await params;

  // Verify ownership via the post
  const target = await prisma.postTarget.findFirst({
    where: { id },
    include: { scheduledPost: { select: { userId: true } } },
  });

  if (!target || target.scheduledPost.userId !== userId) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const body = await parseJsonBody(req);
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten().fieldErrors }, { status: 400 });
  }

  const updated = await prisma.postTarget.update({
    where: { id },
    data: { viewCount: parsed.data.viewCount },
  });

  return NextResponse.json(updated);
}

export const PATCH = withJsonErrorBoundary("targets/[id] PATCH", patchHandler);
