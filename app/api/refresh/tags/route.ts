/**
 * GET  /api/refresh/tags — list the acting user's refresh tags
 * POST /api/refresh/tags — create a tag (name, optional color)
 *
 * ADMIN-ONLY (inspiration-fix / FIX 5): the user-side tag UI (the campaign
 * InspirationSection's tag manager/picker) was removed — this route family
 * existed solely for it. Tags remain a server-side + admin capability (the
 * worker refresh logic that consumes them is untouched), so the family is
 * gated behind requireAdmin rather than deleted.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";
import {
  resolveActingUserId,
  impersonationCookiePresent,
} from "@/lib/community";
import { prisma } from "@/lib/prisma";
import { createTagSchema } from "@/lib/refresh/tag-schemas";
import { listUserRefreshTags } from "@/lib/refresh/tag-queries";
import { routeHandler, parseJsonBody } from "@/lib/api/json-boundary";

export async function GET() {
  const { error: adminError } = await requireAdmin("page:refresh-tags");
  if (adminError) return adminError;

  const { actingUserId: userId, impersonating, error } = await resolveActingUserId();
  if (error) return error;

  // Impersonation scope (FAIL-CLOSED / auth seam): RefreshTag is a CREATOR-WIDE
  // private label set — keyed on userId only (@@unique([userId, name])), with NO
  // campaign or org linkage in the schema. There is therefore no way to narrow M's
  // tags to the claim org the "View as" session is bound to, so under impersonation
  // we deny by returning an EMPTY list rather than exposing M's cross-org private
  // taxonomy to the leader. `readOnly: true` tells the client to hide the tag
  // mutation controls (create / delete / refresh / assign) so the leader isn't
  // shown a live-looking UI that would only 403 at the middleware (P1-GATE2 F7).
  // Self-access omits the flag → controls render (impersonating === false), so the
  // normal creator response is byte-identical.
  //
  // COOKIE-PRESENCE PARITY (codex FINAL F4): the Edge middleware's mutation block
  // fires on cookie PRESENCE (assertNotImpersonatingMutation → req.cookies.has),
  // NOT on a valid claim. So an EXPIRED / invalid / ended-but-still-present
  // rc_impersonate cookie resolves here as NON-impersonating (impersonating ===
  // false) yet EVERY tag mutation still 403s at the middleware. Keying `readOnly`
  // only on `impersonating` therefore left the create/delete/refresh/assign
  // controls rendered "live" against a dead middleware — the exact dead-end this
  // signal exists to prevent. Match the middleware EXACTLY: read-only + no
  // cross-org tags whenever the cookie is PRESENT, valid claim or not. Only a
  // genuinely cookieless self-session falls through to the editable tag list.
  if (impersonating || (await impersonationCookiePresent())) {
    return NextResponse.json({ tags: [], readOnly: true });
  }

  const tags = await listUserRefreshTags(userId!);
  return NextResponse.json({ tags });
}

async function postHandler(req: NextRequest) {
  const { error: adminError } = await requireAdmin("page:refresh-tags");
  if (adminError) return adminError;

  const { actingUserId: userId, error } = await resolveActingUserId();
  if (error) return error;

  const body = await parseJsonBody(req);
  const parsed = createTagSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.flatten().fieldErrors },
      { status: 400 },
    );
  }

  const existing = await prisma.refreshTag.findUnique({
    where: { userId_name: { userId: userId!, name: parsed.data.name } },
    select: { id: true },
  });
  if (existing) {
    return NextResponse.json({ error: "A tag with this name already exists" }, { status: 409 });
  }

  const tag = await prisma.refreshTag.create({
    data: {
      userId: userId!,
      name: parsed.data.name,
      color: parsed.data.color ?? null,
    },
    select: { id: true, name: true, color: true, sortOrder: true },
  });

  return NextResponse.json({ tag }, { status: 201 });
}

export const POST = routeHandler("refresh/tags POST", postHandler);
