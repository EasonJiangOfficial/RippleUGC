/**
 * HEAD_EDITOR assignment routes — assign org students to editors.
 * Mirrors /api/brand/team/editor-assignments but scoped to a head editor org.
 *
 * MULTI-SEAT: a head editor may hold HEAD_EDITOR seats in several orgs. This is
 * the one editor surface that is genuinely PER-ORG (you assign a student of a
 * specific org to an editor of that same org), so unlike the merged dashboard
 * and queue it takes an explicit `?orgId=`. The id is allow-listed against
 * `headEditorBrandIds` by resolveHeadEditorOrg — never trusted from the client —
 * and defaults to the oldest head-editor seat, so single-org head editors send
 * no new parameter and see no change. GET also returns `orgs`, the seats the
 * caller may switch between, so the UI can offer the switch instead of silently
 * picking one.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireHeadEditor, resolveHeadEditorOrg } from "@/lib/editor/auth";
import {
  getOrgEditorData,
  assignEditorToStudent,
  unassignEditor,
} from "@/lib/editor/assignments";

/** 403 for an orgId the caller holds no HEAD_EDITOR seat in. */
function wrongOrg() {
  return NextResponse.json(
    { error: "Head editor access required for that organization" },
    { status: 403 },
  );
}

export async function GET(req: NextRequest) {
  const { headEditorBrandIds, error } = await requireHeadEditor();
  if (error) return error;

  const orgId = resolveHeadEditorOrg(
    headEditorBrandIds,
    req.nextUrl.searchParams.get("orgId"),
  );
  if (!orgId) return wrongOrg();

  const data = await getOrgEditorData(orgId);
  return NextResponse.json({ ...data, orgId, orgIds: headEditorBrandIds });
}

const assignSchema = z.object({
  editorUserId: z.string().min(1),
  creatorUserId: z.string().min(1),
  orgId: z.string().min(1).optional(),
});

export async function POST(req: NextRequest) {
  const { headEditorBrandIds, error } = await requireHeadEditor();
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

  const orgId = resolveHeadEditorOrg(headEditorBrandIds, parsed.data.orgId);
  if (!orgId) return wrongOrg();

  const result = await assignEditorToStudent(
    orgId,
    parsed.data.editorUserId,
    parsed.data.creatorUserId,
  );

  if (result.status === "exclusive-elsewhere") {
    return NextResponse.json({ error: result.message }, { status: 403 });
  }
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
  orgId: z.string().min(1).optional(),
});

export async function DELETE(req: NextRequest) {
  const { headEditorBrandIds, error } = await requireHeadEditor();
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

  const orgId = resolveHeadEditorOrg(headEditorBrandIds, parsed.data.orgId);
  if (!orgId) return wrongOrg();

  // DELIVERY-SIDE: unassigning is a release, never a new claim, so it is NOT
  // gated on exclusivity — an org that switches exclusivity on must still be
  // able to tidy up, and an editor must never be trapped in an assignment.
  await unassignEditor(
    orgId,
    parsed.data.editorUserId,
    parsed.data.creatorUserId,
  );
  return NextResponse.json({ ok: true });
}
