/**
 * POST /api/editor/requests/[id]/claim — first-to-claim an edit request (Q12.2).
 *
 * Triple-guarded, mirroring /api/editor/tasks/[id]/accept:
 *   1. AUTH — requireEditor (401 anon / 403 non-editor), DB-asserted role.
 *   2. SCOPE/IDOR — the atomic claim is scoped by `editRequestScopeWhere`, so an
 *      out-of-scope request matches 0 rows → 404 (no id enumeration). A
 *      brand-scoped editor cannot claim another org's or a global request; an
 *      unprovisioned/inactive editor gets 403 and reaches nothing.
 *   3. RACE — a compare-and-set on (status=AVAILABLE, editorUserId=null, scope):
 *      the loser of two concurrent claims gets 409. Copied verbatim from
 *      acceptEditTask, which is the correct in-repo precedent.
 *   4. CAP — the editor's active-job count, read under a per-editor advisory
 *      lock INSIDE the claim transaction (owner 2026-08-08: "editors cant have
 *      more than 6 jobs active in their queue"). Refused with 429, never 409:
 *      the board treats 409 as "you lost the race, try another row" and keeps
 *      the control live, which is the wrong answer to a hard limit.
 *
 * ⚠️ THE BODY CARRIES A MACHINE-READABLE `reason`, NOT JUST PROSE. The client
 * has to render a cap refusal and a lost race completely differently, and
 * parsing an English sentence to tell them apart is how a UI silently stops
 * matching its server. `activeClaims`/`maxActiveClaims` ride along on the cap
 * refusal so the board can say "6 of 6" without a second round trip — and
 * without inventing the number locally.
 */
import { NextResponse } from "next/server";
import { requireEditor } from "@/lib/editor/auth";
import { claimEditRequest } from "@/lib/editor/requests";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

type Params = { params: Promise<{ id: string }> };

async function postHandler(_req: Request, { params }: Params) {
  const { userId, brandId, error } = await requireEditor();
  if (error) return error;

  const { id } = await params;
  const result = await claimEditRequest(id, userId, brandId);
  if (!result.ok) {
    return NextResponse.json(
      {
        error: result.message,
        reason: result.reason,
        ...(result.activeClaims !== undefined
          ? {
              activeClaims: result.activeClaims,
              maxActiveClaims: result.maxActiveClaims,
            }
          : {}),
      },
      { status: result.status },
    );
  }
  return NextResponse.json({
    ok: true,
    editRequestId: result.editRequestId,
    // Lets the board update the capacity strip immediately, without waiting for
    // the queue refetch to come back.
    activeClaims: result.activeClaims,
  });
}

export const POST = withJsonErrorBoundary(
  "editor/requests/[id]/claim POST",
  postHandler,
);
