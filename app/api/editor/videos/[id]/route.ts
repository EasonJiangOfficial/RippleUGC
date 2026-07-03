/**
 * PATCH /api/editor/videos/[id] — an editor moves ONE of their assigned
 * students' videos from the EDITING creative phase to FEEDBACK.
 *
 * This is the ONLY mutation an editor may perform, and it is triple-guarded:
 *   1. AUTH   — requireEditor (401 anon / 403 non-editor), DB-asserted role.
 *   2. IDOR   — the post's creator MUST be one of the editor's assigned
 *               students, else 403. An editor can never touch a post outside
 *               their assignments.
 *   3. TRANSITION — the target phase MUST be exactly "FEEDBACK" AND the current
 *               phase MUST be exactly "EDITING". Any other source/target is
 *               rejected. Editors cannot set NOT_STARTED / FILMING / POSTED,
 *               and cannot re-touch a post that already left EDITING.
 *
 * MONEY-SAFETY: the update writes `creativePhase` and nothing else.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireEditor } from "@/lib/editor/auth";
import { prisma } from "@/lib/prisma";

type Params = { params: Promise<{ id: string }> };

// The editor may only ever request FEEDBACK — the literal rejects every other
// target phase at the boundary.
const bodySchema = z.object({
  creativePhase: z.literal("FEEDBACK"),
});

export async function PATCH(req: NextRequest, { params }: Params) {
  const { creatorUserIds, error } = await requireEditor();
  if (error) return error;

  const { id } = await params;

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Editors can only move a video to FEEDBACK." },
      { status: 400 },
    );
  }

  const post = await prisma.scheduledPost.findUnique({
    where: { id },
    select: { id: true, userId: true, creativePhase: true },
  });

  if (!post) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  // IDOR guard — the post must belong to one of this editor's students.
  if (!creatorUserIds.includes(post.userId)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  // Source-phase guard — only an EDITING post can move to FEEDBACK.
  if ((post.creativePhase as string) !== "EDITING") {
    return NextResponse.json(
      { error: "Only a video in the Editing phase can be sent to Feedback." },
      { status: 409 },
    );
  }

  const updated = await prisma.scheduledPost.update({
    where: { id },
    data: { creativePhase: "FEEDBACK" },
    select: { id: true, creativePhase: true },
  });

  return NextResponse.json(updated);
}
