/**
 * ADMIN-ONLY marketplace editor provisioning (owner spec Q15, verbatim:
 * "Editors should only be added in admin").
 *
 *   GET    /api/admin/editors — list marketplace editors + their scope.
 *   POST   /api/admin/editors — grant editor status (optionally global).
 *   PATCH  /api/admin/editors — flip an existing editor's scope.
 *   DELETE /api/admin/editors — revoke (soft: active=false).
 *
 * ═══ TWO INDEPENDENT ADMIN CHECKS, ON PURPOSE ══════════════════════════════
 * `requireAdmin()` here (session `adminRole`), AND a second re-verification
 * against `User.adminRole` IN THE DATABASE inside
 * `lib/editor/provisioning.ts`. The second is not redundant: it is what makes the
 * rule hold for a FUTURE caller — a script, a worker job, another route — that
 * forgets this guard. `lib/editor/__tests__/admin-only-provisioning.test.ts`
 * closes the loop by statically asserting no other file writes `EditorProfile`.
 *
 * There is deliberately NO self-serve counterpart to this route. An editor signup
 * is a REQUEST; the grant happens here. (`source: "EDITOR_SIGNUP_APPROVAL"` only
 * changes the DEFAULT SCOPE an admin gets — Q15's "if they sign up through the
 * editor signup... they can edit for everyone" — it does not bypass the admin.)
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireAdmin } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import {
  provisionMarketplaceEditor,
  revokeMarketplaceEditor,
  setMarketplaceEditorScope,
} from "@/lib/editor/provisioning";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

const grantSchema = z.object({
  userId: z.string().min(1).max(255),
  /** Omit to take the default for `source`. */
  globalScope: z.boolean().optional(),
  source: z.enum(["ADMIN_DIRECT", "EDITOR_SIGNUP_APPROVAL"]).default("ADMIN_DIRECT"),
});

const scopeSchema = z.object({
  userId: z.string().min(1).max(255),
  globalScope: z.boolean(),
});

const revokeSchema = z.object({ userId: z.string().min(1).max(255) });

async function getHandler() {
  const { error } = await requireAdmin();
  if (error) return error;

  const editors = await prisma.editorProfile.findMany({
    select: {
      id: true,
      userId: true,
      globalScope: true,
      active: true,
      grantedByUserId: true,
      grantedAt: true,
      user: { select: { name: true, email: true } },
    },
    orderBy: [{ active: "desc" }, { grantedAt: "desc" }],
    take: 500,
  });
  return NextResponse.json({ editors });
}

async function postHandler(req: Request) {
  const { userId: actorUserId, error } = await requireAdmin();
  if (error) return error;

  const parsed = grantSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "userId is required" }, { status: 400 });
  }

  const result = await provisionMarketplaceEditor({
    actorUserId: actorUserId!,
    targetUserId: parsed.data.userId,
    source: parsed.data.source,
    globalScope: parsed.data.globalScope,
  });
  if (!result.ok) {
    return NextResponse.json({ error: result.message }, { status: result.status });
  }
  return NextResponse.json({
    ok: true,
    editorProfileId: result.editorProfileId,
    globalScope: result.globalScope,
    created: result.created,
    platformSeatId: result.platformSeatId,
  });
}

async function patchHandler(req: Request) {
  const { userId: actorUserId, error } = await requireAdmin();
  if (error) return error;

  const parsed = scopeSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "userId and globalScope are required" },
      { status: 400 },
    );
  }

  const result = await setMarketplaceEditorScope({
    actorUserId: actorUserId!,
    targetUserId: parsed.data.userId,
    globalScope: parsed.data.globalScope,
  });
  if (!result.ok) {
    return NextResponse.json({ error: result.message }, { status: result.status });
  }
  return NextResponse.json({ ok: true, globalScope: result.globalScope });
}

async function deleteHandler(req: Request) {
  const { userId: actorUserId, error } = await requireAdmin();
  if (error) return error;

  const parsed = revokeSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "userId is required" }, { status: 400 });
  }

  const result = await revokeMarketplaceEditor({
    actorUserId: actorUserId!,
    targetUserId: parsed.data.userId,
  });
  if (!result.ok) {
    return NextResponse.json({ error: result.message }, { status: result.status });
  }
  return NextResponse.json({ ok: true });
}

export const GET = withJsonErrorBoundary("admin/editors GET", getHandler);
export const POST = withJsonErrorBoundary("admin/editors POST", postHandler);
export const PATCH = withJsonErrorBoundary("admin/editors PATCH", patchHandler);
export const DELETE = withJsonErrorBoundary("admin/editors DELETE", deleteHandler);
