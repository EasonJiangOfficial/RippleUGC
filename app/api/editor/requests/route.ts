/**
 * GET /api/editor/requests — the editing-marketplace pool read (spec Q12.2).
 *
 * Returns the AVAILABLE requests THIS editor may claim + their own CLAIMED ones.
 *
 * Scope (spec Q15) comes from `EditorProfile`, NOT from org membership:
 *   - a GLOBAL editor sees every Ripple creator's requests;
 *   - a BRAND-scoped editor sees only their org's;
 *   - an unprovisioned or inactive editor sees NOTHING (fail-closed).
 * The read and the claim share ONE scope predicate, so an editor can never see
 * work they cannot take, nor be offered work invisibly.
 */
import { NextResponse } from "next/server";
import { requireEditor } from "@/lib/editor/auth";
import { getEditorRequestQueue } from "@/lib/editor/request-queue";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

async function getHandler() {
  const { userId, brandId, error } = await requireEditor();
  if (error) return error;

  const queue = await getEditorRequestQueue(userId, brandId);
  return NextResponse.json(queue);
}

export const GET = withJsonErrorBoundary("editor/requests GET", getHandler);
