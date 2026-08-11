/**
 * SELF-SERVE EDITOR SIGNUP — owner, 2026-08-11: *"they should be able to just
 * sign up to Ripple and then start editing… Right now just make them the editor
 * accounts so they can sign up and then I manually approve them."*
 *
 *   GET  /api/become-editor — the session user's own application state.
 *   POST /api/become-editor — apply. Idempotent.
 *
 * ⚠️ THE PATH DELIBERATELY AVOIDS THE `/api/editor` PREFIX. middleware.ts gates
 * `pathname.startsWith("/api/editor")` as the editor workspace and 403s anyone
 * without an editor seat — which is EVERY applicant, by definition, since the
 * seat is only minted at approval. Anything under `/api/editor…` (including
 * `/api/editor-signup`, which matches that prefix as a string) would have been
 * unreachable by the exact population it exists for.
 *
 * ═══ THIS ROUTE GRANTS NOTHING ═════════════════════════════════════════════
 * It records an application. `lib/editor/provisioning.ts` — still the only
 * writer of `EditorProfile` — creates it with `approvedAt: null`, which
 * `editRequestScopeWhere` and `editorsInScopeForRequest` both refuse. The admin
 * gate did not disappear; it moved from creation to approval.
 *
 * ⛔ NOT BUILT, deferred by the owner in the same ruling: example-video
 * submission and portfolio review ("I'll build that out later").
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/session";
import { registerSelfServeEditor } from "@/lib/editor/provisioning";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

/** What the page renders. `none` = has not applied. */
export type EditorApplicationState = "none" | "pending" | "approved" | "revoked";

async function getHandler() {
  const { userId, error } = await requireSession();
  if (error) return error;

  const profile = await prisma.editorProfile.findUnique({
    where: { userId: userId! },
    select: { approvedAt: true, active: true, createdAt: true },
  });

  const state: EditorApplicationState = !profile
    ? "none"
    : !profile.active
      ? "revoked"
      : profile.approvedAt
        ? "approved"
        : "pending";

  return NextResponse.json({
    state,
    appliedAt: profile?.createdAt ?? null,
  });
}

async function postHandler() {
  const { userId, error } = await requireSession();
  if (error) return error;

  const result = await registerSelfServeEditor({ userId: userId! });
  if (!result.ok) {
    return NextResponse.json({ error: result.message }, { status: result.status });
  }

  return NextResponse.json({
    ok: true,
    state: result.state,
    created: result.created,
  });
}

export const GET = withJsonErrorBoundary("become-editor GET", getHandler);
export const POST = withJsonErrorBoundary("become-editor POST", postHandler);
