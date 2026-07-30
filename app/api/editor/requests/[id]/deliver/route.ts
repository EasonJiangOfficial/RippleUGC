/**
 * POST /api/editor/requests/[id]/deliver — hand the finished cut back (Q12.4).
 *
 * Guarded on (id, status=CLAIMED, editorUserId=MINE, in-scope) as a
 * compare-and-set, so an editor can never deliver another editor's claim (403) or
 * a request that has moved on (409).
 *
 * Side effects, both inside the SAME transaction as the flip:
 *   - the editor's pay is RECORDED (spec Q13 — money is OFF; there is no payout
 *     call site anywhere in this feature), idempotently via a unique constraint;
 *   - and afterwards, best-effort, the CREATOR is notified. That creator-facing
 *     "your edit is done" notification did not previously exist anywhere in the
 *     repo — every EDITOR_* type was editor-directed and the ULTRA pool's submit
 *     path sent nothing at all.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireEditor } from "@/lib/editor/auth";
import { deliverEditRequest } from "@/lib/editor/requests";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

type Params = { params: Promise<{ id: string }> };

const bodySchema = z.object({
  /** Storage path of the finished cut — never a signed URL (those expire). */
  assetPath: z.string().min(1).max(1024),
  note: z.string().max(4000).nullish(),
});

async function postHandler(req: Request, { params }: Params) {
  const { userId, brandId, error } = await requireEditor();
  if (error) return error;

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Attach the finished video before marking this request delivered." },
      { status: 400 },
    );
  }

  const { id } = await params;
  const result = await deliverEditRequest(id, userId, brandId, {
    assetPath: parsed.data.assetPath,
    note: parsed.data.note ?? null,
  });
  if (!result.ok) {
    return NextResponse.json({ error: result.message }, { status: result.status });
  }
  return NextResponse.json({ ok: true, editRequestId: result.editRequestId });
}

export const POST = withJsonErrorBoundary(
  "editor/requests/[id]/deliver POST",
  postHandler,
);
