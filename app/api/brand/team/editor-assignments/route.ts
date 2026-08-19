/**
 * Org EDITOR↔student assignment routes (leader/owner only). Mirrors the VA
 * assignment route (app/api/brand/team/va-assignments/route.ts).
 *
 * An editor is org team staff (BrandTeamMember.role === "EDITOR"). Here the org
 * OWNER links an editor to specific STUDENTS who are members (BrandMembership)
 * of the SAME org, so the editor sees their EDITING videos on /editor.
 *
 * ORG-SCOPED (every read/write is bounded to the acting owner's org, resolved
 * server-side via requireBrandOwner — works for both brand and community orgs,
 * since a community is a BRAND-role org):
 *   - GET    → the org's editors, its assignable students, and current links.
 *   - POST   → assign a student to an editor (both must belong to this org;
 *              many↔many — unique on the pair, idempotent).
 *   - DELETE → unassign a student from an editor (scoped to this org).
 *
 * MONEY-FREE: only names/emails are read — never pay/payout fields.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireBrandSession } from "@/lib/brand-auth";
import { requireTeamInviteManager } from "@/lib/team/invite-link-http";
import {
  getOrgEditorData,
  assignEditorToStudent,
  unassignEditor,
} from "@/lib/editor/assignments";
import { refuseHiddenNavFeature } from "@/lib/org/nav-feature-guard";

/** GET — the org's editors, assignable students, and existing links. */
export async function GET() {
  const { userId, brandId, error } = await requireBrandSession();
  if (error) return error;
  const disabled = await refuseHiddenNavFeature(brandId!, userId!, "editors");
  if (disabled) return disabled;

  const data = await getOrgEditorData(brandId!);
  return NextResponse.json(data);
}

const assignSchema = z.object({
  editorUserId: z.string().min(1),
  creatorUserId: z.string().min(1),
});

/** POST — assign a student to an editor within this org. */
export async function POST(req: NextRequest) {
  const { userId, brandId, error } = await requireBrandSession();
  if (error) return error;
  const disabled = await refuseHiddenNavFeature(brandId!, userId!, "editors");
  if (disabled) return disabled;

  const denied = await requireTeamInviteManager(brandId!, userId!);
  if (denied) return denied;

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

  if (result.status === "exclusive-elsewhere") {
    return NextResponse.json({ error: result.message }, { status: 403 });
  }
  if (result.status === "invalid-editor") {
    return NextResponse.json(
      { error: "Editor not found in this org" },
      { status: 404 },
    );
  }
  if (result.status === "invalid-student") {
    return NextResponse.json(
      { error: "Student is not a member of this org" },
      { status: 404 },
    );
  }

  return NextResponse.json({ ok: true, id: result.id });
}

const unassignSchema = z.object({
  editorUserId: z.string().min(1),
  creatorUserId: z.string().min(1),
});

/** DELETE — unassign a student from an editor (scoped to this org). */
export async function DELETE(req: NextRequest) {
  const { userId, brandId, error } = await requireBrandSession();
  if (error) return error;
  const disabled = await refuseHiddenNavFeature(brandId!, userId!, "editors");
  if (disabled) return disabled;

  const denied = await requireTeamInviteManager(brandId!, userId!);
  if (denied) return denied;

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
