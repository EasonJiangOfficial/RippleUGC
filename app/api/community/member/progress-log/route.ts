/**
 * GET  /api/community/member/progress-log
 *   The signed-in creator's own progress-log entries, aggregated ACROSS every
 *   community they belong to (mirrors /api/community/member/todos).
 * POST /api/community/member/progress-log
 *   The creator posts today's self-report. Body { orgId?: string, body: string }
 *   — no entryDate param (member entries are always "today," full stop; see
 *   lib/org/progress-log.ts's §1 edit-window rationale).
 *
 * Session-authed self-scope (NOT the leader-facing ?orgKind= pattern — a
 * member isn't disambiguating a dual seat, they're posting about themselves).
 * DB logic lives in lib/community/member-progress-log.ts, mirroring the
 * self-todos split.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import {
  getProgressLogEntriesForMember,
  getMemberCommunityOrgs,
  resolveMemberOrgId,
  createMemberProgressLogEntry,
} from "@/lib/community/member-progress-log";
import { parseLogBody } from "@/lib/org/progress-log";

export async function GET() {
  const { userId, error } = await requireSession();
  if (error) return error;
  const [entries, communities] = await Promise.all([
    getProgressLogEntriesForMember(userId!),
    getMemberCommunityOrgs(userId!),
  ]);
  return NextResponse.json({ entries, communities });
}

export async function POST(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const raw = (await req.json().catch(() => null)) as {
    body?: unknown;
    orgId?: unknown;
  } | null;
  if (!raw || typeof raw !== "object") {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }

  const bodyResult = parseLogBody(raw.body);
  if (bodyResult.error !== null) {
    return NextResponse.json({ error: bodyResult.error }, { status: 400 });
  }

  const orgIdInput = typeof raw.orgId === "string" ? raw.orgId : undefined;
  const orgResult = await resolveMemberOrgId(userId!, orgIdInput);
  if (orgResult.error !== null) {
    return NextResponse.json(
      { error: orgResult.error },
      { status: orgResult.status },
    );
  }

  // No entryDate param accepted here — member self-report entries are always
  // "today," stamped inside createMemberProgressLogEntry.
  const entry = await createMemberProgressLogEntry(
    userId!,
    orgResult.orgId,
    bodyResult.body,
  );
  return NextResponse.json({ entry }, { status: 201 });
}
