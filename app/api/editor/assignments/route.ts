/**
 * HEAD_EDITOR assignment routes — assign org students to editors.
 * Mirrors /api/brand/team/editor-assignments but scoped to the head editor's org.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireHeadEditor } from "@/lib/editor/auth";
import {
  getOrgEditorData,
  assignEditorToStudent,
  unassignEditor,
} from "@/lib/editor/assignments";

export async function GET() {
  const { brandId, error } = await requireHeadEditor();
  if (error) return error;

  const data = await getOrgEditorData(brandId!);
  return NextResponse.json(data);
}

const assignSchema = z.object({
  editorUserId: z.string().min(1),
  creatorUserId: z.string().min(1),
});

export async function POST(req: NextRequest) {
  const { brandId, error } = await requireHeadEditor();
  if (error) return error;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const parsed = assignSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid input" }, { status: 400 });
  }

  const result = await assignEditorToStudent(
    brandId!,
    parsed.data.editorUserId,
    parsed.data.creatorUserId,
  );

  if (result.status === "invalid-editor") {
    return NextResponse.json({ error: "Editor not found in this org" }, { status: 404 });
  }
  if (result.status === "invalid-student") {
    return NextResponse.json({ error: "Student is not a member of this org" }, { status: 404 });
  }

  return NextResponse.json({ ok: true, id: result.id });
}

const unassignSchema = z.object({
  editorUserId: z.string().min(1),
  creatorUserId: z.string().min(1),
});

export async function DELETE(req: NextRequest) {
  const { brandId, error } = await requireHeadEditor();
  if (error) return error;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const parsed = unassignSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid input" }, { status: 400 });
  }

  await unassignEditor(
    brandId!,
    parsed.data.editorUserId,
    parsed.data.creatorUserId,
  );
  return NextResponse.json({ ok: true });
}
