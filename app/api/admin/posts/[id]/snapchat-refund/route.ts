/**
 * ADMIN: "Refund Snapchat credits" on one Boosted post's Snapchat target.
 *
 * Owner 2026-10-19: "if the post doesnt land on snaphcat refund the credits to
 * the person". Swello can report a Snapchat post as posted while Snapchat
 * hides it ("limited reach"), and nothing on either side detects that, so an
 * admin returns that target's share by hand. Once only: the refund uses the
 * `swello:share:<op>` key the automatic not-landed and failed settlements use,
 * so admin + automatic can never pay twice. The post and target statuses stay
 * as they are; the activity log names the admin. No creator self-refund: this
 * is the only door, and it is admin-only (the credits grant).
 *
 * Like every non-GET /api route, it is refused (403 read_only_session) while a
 * View-as or preview cookie is set (lib/community/mutation-guard.ts); the
 * control says so. Use "Log in as" instead.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAdmin } from "@/lib/admin-auth";
import { routeHandler, parseJsonBody } from "@/lib/api/json-boundary";
import { refundSnapchatShareByAdmin } from "@/lib/swello/snapchat-not-landed";

type Params = { params: Promise<{ id: string }> };
const body = z.object({ targetId: z.string().min(1).max(64) }).strict();

const REFUSED: Record<string, { status: number; error: string }> = {
  NOT_FOUND: { status: 404, error: "This post or account was not found." },
  NOT_SNAPCHAT: { status: 400, error: "Only a Snapchat account's credits can be refunded here." },
  NOT_AT_PARTNER: { status: 409, error: "This Snapchat account was never scheduled with the posting partner, so nothing was charged for it." },
  NOT_POSTED: { status: 409, error: "This Snapchat post has not gone out yet. If it never does, its credits come back on their own." },
  FUNDING_CHANGED: { status: 409, error: "This post's credits changed since it was scheduled, so this refund cannot be worked out automatically. Use the credits adjustment instead." },
  NOTHING_OWED: { status: 409, error: "Nothing was charged for this Snapchat account." },
};

async function postHandler(req: NextRequest, { params }: Params) {
  const { userId: adminUserId, error } = await requireAdmin("manage.credits");
  if (error) return error;
  const { id } = await params;
  const parsed = body.safeParse(await parseJsonBody(req));
  if (!parsed.success) return NextResponse.json({ error: "Pick the Snapchat account to refund." }, { status: 400 });
  const result = await refundSnapchatShareByAdmin({ adminUserId: adminUserId!, scheduledPostId: id, targetId: parsed.data.targetId });
  if (result.status === "REFUNDED") return NextResponse.json({ status: result.status, credits: result.credits });
  if (result.status === "ALREADY_REFUNDED") return NextResponse.json({ status: result.status, credits: 0 });
  const refused = REFUSED[result.status];
  return NextResponse.json({ code: result.status, error: refused.error }, { status: refused.status });
}

export const POST = routeHandler("admin/posts/[id]/snapchat-refund POST", postHandler);
