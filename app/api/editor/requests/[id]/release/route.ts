/**
 * POST /api/editor/requests/[id]/release — the editor hands a CLAIMED job back
 * to the pool, with a REQUIRED reason.
 *
 * ⚠️ BEFORE THIS ROUTE THERE WAS NO EDITOR-SIDE EXIT AT ALL. An editor who
 * claimed a job they could not do had one option: ghost it and wait out the
 * delivery window for the
 * abandoned-claim sweep. So the stat the owner asked for ("editors that are
 * cancelling a lot of jobs") measured an action nobody could take. This is the
 * action; `releaseEditRequestByEditor` (lib/editor/requests.ts) is the whole
 * decision, including the refusal on a job that has already been paid for.
 *
 * Guarded exactly like the sibling claim route:
 *   1. AUTH  — requireEditor (401 anon / 403 non-editor), DB-asserted role.
 *   2. SCOPE — the read is bounded by `editRequestScopeWhere`, so another org's
 *      request is an indistinguishable 404.
 *   3. RACE  — a compare-and-set on (status=CLAIMED, editorUserId=me): the sweep
 *      or a delivery winning first matches 0 rows and gets a 409.
 *   4. ABUSE — a rate limit, matching the creator withdraw path's 30/60s.
 *
 * The refusal body carries a MACHINE-READABLE `reason` for the same purpose the
 * claim route's does: the board must render "you've already been paid for this,
 * flag it instead" completely differently from "somebody else has it", and
 * parsing an English sentence to tell them apart is how a UI silently stops
 * matching its server.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { routeHandler, parseJsonBody } from "@/lib/api/json-boundary";
import { checkRateLimit } from "@/lib/rate-limit";
import { requireEditor } from "@/lib/editor/auth";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { releaseEditRequestByEditor } from "@/lib/editor/requests";
import { EDIT_REQUEST_ISSUE_NOTE_MAX } from "@/lib/editor/issue-reasons";

const releaseSchema = z.object({
  /** REQUIRED. The domain layer re-checks it against the bounded set — this is
   *  the friendlier of the two checks, never the only one. */
  reasonCode: z.string().trim().min(1).max(64),
  reasonNote: z.string().trim().max(EDIT_REQUEST_ISSUE_NOTE_MAX).optional(),
});

async function postHandler(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { userId, brandId, error } = await requireEditor();
  if (error) return error;

  // ⛔ NOT WHILE LOGGED IN AS SOMEBODY ELSE (admin "Log in as").
  //
  // `releaseEditRequestByEditor` writes the editor's NAME onto three things
  // that judge them: `EditRequestIssue.actorUserId`, the FORFEIT
  // (`EditorEarning.forfeitedByUserId`, real pay), and the notification the
  // editor then reads — "You handed this job back… You forfeit $3.50". It also
  // feeds the "editors that are cancelling a lot" stat. Under act-as every one
  // of those blames the editor for something an admin did, and only the
  // `AdminImpersonationSession` row knows otherwise.
  //
  // REFUSED rather than re-attributed, deliberately: there is no actor column
  // on the earning or the issue to hold the real admin, and inventing one on a
  // money model to legitimise a write nobody asked for is the wrong trade. The
  // recovery is the editor pressing their own button, as it is for the
  // batch-plan confirm door (app/api/posts/batch-plan/route.ts) — or the
  // CREATOR re-pooling a late job (`repoolLateEditRequest`, PATCH
  // /api/editing/requests/[id]), which is a different actor writing a
  // different reason and is unaffected by this guard.
  const impersonating = await guardAdminImpersonation();
  if (impersonating) return impersonating;

  const { id } = await ctx.params;

  const rl = await checkRateLimit(`edit-request-release:${userId}`, {
    maxRequests: 30,
    windowSec: 60,
  });
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many requests. Please slow down." },
      { status: 429 },
    );
  }

  const parsed = releaseSchema.safeParse(await parseJsonBody(req));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Pick a reason before handing this job back.", reason: "BAD_REASON" },
      { status: 400 },
    );
  }

  const result = await releaseEditRequestByEditor(id, userId, brandId, {
    reasonCode: parsed.data.reasonCode,
    reasonNote: parsed.data.reasonNote ?? null,
  });

  if (!result.ok) {
    return NextResponse.json(
      { error: result.message, reason: result.reason },
      { status: result.status },
    );
  }

  return NextResponse.json({
    ok: true,
    editRequestId: result.editRequestId,
    // Lets the board redraw the capacity strip immediately — the freed slot is
    // the whole point of releasing, and waiting for a refetch to show it is what
    // makes a limit feel arbitrary.
    activeClaims: result.activeClaims,
    maxActiveClaims: result.maxActiveClaims,
  });
}

export const POST = routeHandler(
  "editor/requests/[id]/release POST",
  postHandler,
);
