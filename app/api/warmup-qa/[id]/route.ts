/**
 * POST /api/warmup-qa/[id] — the leader reviews a finished warmup task.
 * Body: { verdict: "QA_PASSED" | "QA_FAILED" }  (DONE → QA_PASSED | QA_FAILED,
 * or a correction between the two verdicts).
 *
 * AUTHZ: org OWNER/MANAGER ONLY (requireOrgManager → TRUE BrandTeamMember.role,
 * so a VA/EDITOR collapsed to "MANAGER" is 403'd). NOT under /api/va
 * (VA-confined). ORG-SCOPED + atomic in lib/va/warmup-qa.ts — the task's creator
 * must be a member of the leader's org (IDOR guard) and the task must be
 * completed by a VA. MONEY-FREE.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireOrgManager } from "@/lib/community/auth";
import { reviewWarmupTask } from "@/lib/va/warmup-qa";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

const schema = z.object({
  verdict: z.enum(["QA_PASSED", "QA_FAILED"]),
});

async function postHandler(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  // Raw-role gate — a VA/EDITOR must not record a QA verdict (session teamRole
  // collapses them to MANAGER; requireOrgManager re-checks the real role).
  const { orgId, error } = await requireOrgManager();
  if (error) return error;

  const body = await req.json().catch(() => null);
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid verdict" }, { status: 400 });
  }

  const result = await reviewWarmupTask(id, orgId, parsed.data.verdict);
  if (!result.ok) {
    return NextResponse.json(
      { error: result.message },
      { status: result.status },
    );
  }
  return NextResponse.json({ ok: true });
}

export const POST = withJsonErrorBoundary("warmup-qa/[id] POST", postHandler);
