/**
 * POST /api/admin/edit-request-escalations/[id] — decide an escalation.
 *
 * Body: `{ decision: "keep" | "repool" }`
 *   keep   close the alert; the editor stays on the job
 *   repool take the job back to the pool and forfeit the editor's pay
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAdmin } from "@/lib/admin-auth";
import { parseJsonBody, routeHandler } from "@/lib/api/json-boundary";
import { decideAdminEditEscalation } from "@/lib/editor/admin-queue";

const decideSchema = z.object({
  decision: z.enum(["keep", "repool"]),
});

type Params = { params: Promise<{ id: string }> };

async function postHandler(req: NextRequest, { params }: Params) {
  const { userId, error } = await requireAdmin("page:editors");
  if (error) return error;

  const { id } = await params;
  const parsed = decideSchema.safeParse(await parseJsonBody(req));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Decision must be keep or repool." },
      { status: 400 },
    );
  }

  const result = await decideAdminEditEscalation({
    issueId: id,
    decision: parsed.data.decision,
    adminUserId: userId!,
  });
  if (!result.ok) {
    return NextResponse.json({ error: result.message }, { status: result.status });
  }
  return NextResponse.json({
    ok: true,
    decision: result.decision,
    editRequestId: result.editRequestId,
  });
}

export const POST = routeHandler(
  "admin/edit-request-escalations/[id] POST",
  postHandler,
);
