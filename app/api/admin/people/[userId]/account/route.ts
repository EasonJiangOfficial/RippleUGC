/**
 * GET  /api/admin/people/[userId]/account — the editor's account details for
 *      the profile sheet (`page:editors`, like the rest of the editor profile).
 * POST /api/admin/people/[userId]/account — { action: "temporary" | "email" }.
 *      FULL ADMIN ONLY, the same bar as creating an editor account with a
 *      password (app/api/admin/editors/route.ts CREATE): it hands out a working
 *      credential, so a scoped `page:editors` partner is refused.
 *
 * ⛔ The temporary password appears in this response ONCE and nowhere else:
 * not stored, not logged. Current passwords are bcrypt hashes and cannot be shown.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAdmin } from "@/lib/admin-auth";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { routeHandler } from "@/lib/api/json-boundary";
import { checkRateLimit } from "@/lib/rate-limit";
import { emailEditorResetCode, readEditorAccount, resetEditorPassword } from "@/lib/admin/editor-account";

export const dynamic = "force-dynamic";
const noStore = { "Cache-Control": "private, no-store" };
type Context = { params: Promise<{ userId: string }> };

async function getHandler(_req: NextRequest, { params }: Context) {
  const { error } = await requireAdmin("page:editors");
  if (error) return error;
  const { userId } = await params;
  const account = await readEditorAccount(userId);
  if (!account) return NextResponse.json({ error: "User not found" }, { status: 404 });
  // Bare requireAdmin() is full-admin-only and never queries the DB for a scoped admin.
  const canResetPassword = (await requireAdmin()).error === null;
  return NextResponse.json({ account, canResetPassword }, { headers: noStore });
}

const bodySchema = z.object({ action: z.enum(["temporary", "email"]) });

async function postHandler(req: NextRequest, { params }: Context) {
  const { userId: actorId, error } = await requireAdmin();
  if (error) return error;
  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "action must be temporary or email" }, { status: 400 });
  const rl = await checkRateLimit(`admin-password-reset:${actorId}`, { maxRequests: 10, windowSec: 900, failClosed: true });
  if (!rl.allowed) {
    return NextResponse.json({ error: `Too many resets. Try again in ${rl.retryAfterSec} seconds.` }, { status: 429 });
  }
  const { userId } = await params;

  if (parsed.data.action === "email") {
    const sent = await emailEditorResetCode(userId);
    if (!sent.ok) return NextResponse.json({ error: sent.message }, { status: sent.status });
    console.info(`[admin-audit] password reset code emailed actor=${actorId} target=${userId}`);
    return NextResponse.json({ ok: true, emailedTo: sent.email }, { headers: noStore });
  }

  const reset = await resetEditorPassword(userId);
  if (!reset.ok) return NextResponse.json({ error: reset.message }, { status: reset.status });
  // Audit line carries ids only, never the password.
  console.info(`[admin-audit] temporary password set actor=${actorId} target=${userId}`);
  return NextResponse.json({ ok: true, temporaryPassword: reset.temporaryPassword }, { headers: noStore });
}

export const GET = routeHandler("admin/people/[userId]/account GET", getHandler);
export const POST = routeHandler("admin/people/[userId]/account POST", postHandler);
