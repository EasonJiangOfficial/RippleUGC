/**
 * COMMUNITY editor↔student assignment routes — the community-scoped twin of
 * `/api/brand/team/editor-assignments`.
 *
 * WHY THIS EXISTS (H7). The brand twin resolves its org via
 * `requireBrandSession()`, which is brand-PREFERRED (lib/brand-auth.ts
 * `requireOrgSession` with no `orgKind`). So a leader holding OWNER/MANAGER in
 * BOTH a brand org and a community org opened /community/team?tab=editors and
 * got the BRAND's editor roster in the assignment half of the page — and
 * "Assign" wrote against the BRAND. `requireCommunityLeader()` resolves ONLY a
 * COMMUNITY membership and re-asserts `orgType === "COMMUNITY"` from the DB, so
 * this route is scoped to the community org and nothing else.
 *
 * The guards are otherwise a PRECISE mirror of the brand route, and every
 * read/write shares one implementation in lib/editor/assignments.ts.
 *
 * MONEY-FREE: only names/emails are read — never pay/payout fields.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireCommunityLeader } from "@/lib/community/auth";
import { requireTeamInviteManager } from "@/lib/team/invite-link-http";
import {
  getOrgEditorData,
  assignEditorToStudent,
  unassignEditor,
} from "@/lib/editor/assignments";
import { refuseHiddenNavFeature } from "@/lib/org/nav-feature-guard";

/** GET — the community's editors, assignable students, and existing links. */
export async function GET() {
  const { userId, communityId, error } = await requireCommunityLeader();
  if (error) return error;
  const disabled = await refuseHiddenNavFeature(
    communityId!,
    userId!,
    "editors",
  );
  if (disabled) return disabled;

  return NextResponse.json(await getOrgEditorData(communityId!));
}

const assignSchema = z.object({
  editorUserId: z.string().min(1),
  creatorUserId: z.string().min(1),
});

/** POST — assign a student to an editor within this community. */
export async function POST(req: NextRequest) {
  const { userId, communityId, error } = await requireCommunityLeader();
  if (error) return error;
  const disabled = await refuseHiddenNavFeature(
    communityId!,
    userId!,
    "editors",
  );
  if (disabled) return disabled;

  const denied = await requireTeamInviteManager(communityId!, userId!);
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
    communityId!,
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

/** DELETE — unassign a student from an editor (scoped to this community). */
export async function DELETE(req: NextRequest) {
  const { userId, communityId, error } = await requireCommunityLeader();
  if (error) return error;
  const disabled = await refuseHiddenNavFeature(
    communityId!,
    userId!,
    "editors",
  );
  if (disabled) return disabled;

  const denied = await requireTeamInviteManager(communityId!, userId!);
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
    communityId!,
    parsed.data.editorUserId,
    parsed.data.creatorUserId,
  );
  return NextResponse.json({ ok: true });
}
