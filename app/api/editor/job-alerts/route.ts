/**
 * /api/editor/job-alerts — the editor dashboard's "work is waiting" tile.
 *
 * GET   → the open-job count in THIS editor's marketplace scope, their active-job
 *         headroom, and whether the 4-hourly job-digest email is on.
 * PATCH → `{ emailOnNewJobs: boolean }`, the editor's own off switch for that
 *         digest. The preference lives on `EditorProfile` and /settings is
 *         unreachable for a confined editor (middleware.ts bounces them to
 *         /editor), so the editor surface is where the switch has to be.
 *
 * Scope, capacity and the preference all come from lib/editor/job-alerts.ts,
 * which composes the SAME `editRequestScopeWhere` predicate as the pool read and
 * the claim CAS — an editor is never shown a count of work they cannot take.
 * Self-scoped both ways: `requireEditor()` resolves the acting user, and neither
 * verb accepts a user id from the request.
 */
import { NextResponse } from "next/server";
import { requireEditor } from "@/lib/editor/auth";
import { getEditorJobAlert, setEditorJobEmails } from "@/lib/editor/job-alerts";
import { routeHandler } from "@/lib/api/json-boundary";

async function getHandler() {
  const { userId, brandId, error } = await requireEditor();
  if (error) return error;

  return NextResponse.json(await getEditorJobAlert(userId, brandId));
}

async function patchHandler(req: Request) {
  const { userId, error } = await requireEditor();
  if (error) return error;

  const body = (await req.json().catch(() => null)) as {
    emailOnNewJobs?: unknown;
  } | null;
  if (typeof body?.emailOnNewJobs !== "boolean") {
    return NextResponse.json(
      { error: "emailOnNewJobs must be a boolean" },
      { status: 400 },
    );
  }

  const ok = await setEditorJobEmails(userId, body.emailOnNewJobs);
  if (!ok) {
    // No EditorProfile ⇒ nothing to set. Deliberately NOT an upsert: the profile
    // is an admin grant, and a preference write must not mint one.
    return NextResponse.json({ error: "No editor profile" }, { status: 404 });
  }
  return NextResponse.json({ emailOnNewJobs: body.emailOnNewJobs });
}

export const GET = routeHandler("editor/job-alerts GET", getHandler);
export const PATCH = routeHandler("editor/job-alerts PATCH", patchHandler);
