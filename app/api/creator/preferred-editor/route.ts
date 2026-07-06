/**
 * PUT /api/creator/preferred-editor — set the creator's preferred editor for an org.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/session";
import { setCreatorPreferredEditor } from "@/lib/editor/creator-roster";

export async function PUT(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const user = await prisma.user.findUnique({
    where: { id: userId! },
    select: { role: true },
  });
  if (!user) {
    return NextResponse.json({ error: "User not found" }, { status: 404 });
  }
  if (user.role !== "CREATOR") {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const body = (await req.json().catch(() => null)) as {
    orgId?: string;
    editorUserId?: string | null;
  } | null;

  if (!body?.orgId || typeof body.orgId !== "string") {
    return NextResponse.json({ error: "orgId is required" }, { status: 400 });
  }

  const editorUserId =
    body.editorUserId === null || body.editorUserId === undefined
      ? null
      : String(body.editorUserId);

  const result = await setCreatorPreferredEditor(
    userId!,
    body.orgId,
    editorUserId,
  );

  if (result.status === "not-member") {
    return NextResponse.json({ error: "Not a member of this org" }, { status: 404 });
  }
  if (result.status === "invalid-editor") {
    return NextResponse.json({ error: "Editor not found" }, { status: 400 });
  }

  return NextResponse.json({ ok: true, preferredEditorUserId: editorUserId });
}
