/**
 * ⛔ NO UI CALLS THIS ANY MORE (2026-08-27), AND THAT IS DELIBERATE — DO NOT
 * "FIX" IT BY RESTORING THE BROWSE LIST. Owner: *"get rid of this on the join
 * team page, there is no such thing as an open org"*. Nothing in the repo
 * writes `User.openToEditorApplications`, production has zero orgs with it
 * true and zero EditorOrgApplication rows, so this endpoint could only ever
 * answer an empty list. The route is left on disk (it enforces its own auth
 * and is harmless) rather than deleted, because the org-side ACCEPT half in
 * lib/editor/org-applications.ts is still referenced. See
 * components/editor/EditorOrgsView.tsx for the full argument.
 */
/**
 * GET  /api/editor/orgs — the orgs this editor may ask to join, plus the state
 *      of any application they have already made.
 * POST /api/editor/orgs — apply to one, with an optional short pitch.
 *
 * The PULL direction of team building. `TeamInvite` already covers push (an org
 * mints a link); this is the editor knocking. All of it lives in
 * lib/editor/org-applications.ts — this file is transport only.
 *
 * ⚠️ THE `/api/editor` PREFIX IS LOAD-BEARING AND CORRECT HERE, unlike
 * /api/become-editor. middleware.ts 403s this prefix for anyone without an
 * editor seat, and that is exactly the population this route excludes: applying
 * to an ORG is something an APPROVED editor does. Every approved editor holds at
 * least the Ripple platform seat (lib/editor/provisioning.ts), so the gate
 * admits all of them and nobody else.
 *
 * ⛔ GRANTS NOTHING. A POST writes one PENDING row. The seat is minted only when
 * a manager accepts, on the org side.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireEditor } from "@/lib/editor/auth";
import { routeHandler } from "@/lib/api/json-boundary";
import {
  EDITOR_ORG_APPLICATION_NOTE_MAX,
  applyToOrg,
  listOrgsForEditor,
} from "@/lib/editor/org-applications";

const applySchema = z.object({
  brandId: z.string().min(1).max(64),
  note: z.string().trim().max(EDITOR_ORG_APPLICATION_NOTE_MAX).optional(),
});

async function getHandler() {
  const editor = await requireEditor();
  if (editor.error) return editor.error;

  return NextResponse.json({ orgs: await listOrgsForEditor(editor.userId) });
}

async function postHandler(req: Request) {
  const editor = await requireEditor();
  if (editor.error) return editor.error;

  const parsed = applySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Check your application and try again." },
      { status: 400 },
    );
  }

  const result = await applyToOrg({
    editorUserId: editor.userId,
    brandId: parsed.data.brandId,
    note: parsed.data.note ?? null,
  });
  if (!result.ok) {
    return NextResponse.json({ error: result.message }, { status: result.status });
  }

  return NextResponse.json({ ok: true, applicationId: result.applicationId });
}

export const GET = routeHandler("editor/orgs GET", getHandler);
export const POST = routeHandler("editor/orgs POST", postHandler);
