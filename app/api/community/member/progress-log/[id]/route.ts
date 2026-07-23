/**
 * PATCH  /api/community/member/progress-log/[id] — edit the member's OWN
 *   entry (same-day edit window only — 409 once it closes).
 * DELETE /api/community/member/progress-log/[id] — delete the member's OWN
 *   entry (same edit-window rule as PATCH).
 *
 * Self-scope mirrors self-todos/[id]: ownership + the MEMBER-only guard are
 * enforced inside lib/community/member-progress-log.ts's WHERE clauses
 * (authorUserId === caller AND authorRole === "MEMBER"), so a member can
 * never touch a leader's note or another member's entry — IDOR-proof by
 * construction, not by an extra check here.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import {
  updateMemberProgressLogEntry,
  deleteMemberProgressLogEntry,
} from "@/lib/community/member-progress-log";
import { parseLogBody } from "@/lib/org/progress-log";

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { userId, error } = await requireSession();
  if (error) return error;
  const { id } = await params;

  const raw = (await req.json().catch(() => null)) as { body?: unknown } | null;
  const bodyResult = parseLogBody(raw?.body);
  if (bodyResult.error !== null) {
    return NextResponse.json({ error: bodyResult.error }, { status: 400 });
  }

  const result = await updateMemberProgressLogEntry(id, userId!, bodyResult.body);
  if (result.error !== null) {
    return NextResponse.json({ error: result.error }, { status: result.status });
  }
  return NextResponse.json({ ok: true });
}

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { userId, error } = await requireSession();
  if (error) return error;
  const { id } = await params;

  const result = await deleteMemberProgressLogEntry(id, userId!);
  if (result.error !== null) {
    return NextResponse.json({ error: result.error }, { status: result.status });
  }
  return NextResponse.json({ ok: true });
}
